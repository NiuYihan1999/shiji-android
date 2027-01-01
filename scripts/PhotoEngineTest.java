package cn.shiji.journal;

import android.net.http.*;
import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.util.*;
import java.util.concurrent.*;
import static java.nio.charset.StandardCharsets.UTF_8;
import static java.util.concurrent.TimeUnit.*;

/** Drives the real adapter through an offline, demand-controlled platform double. */
public final class PhotoEngineTest {
    private static final String URL = "https://api.openai.com/v1/responses";
    private final HttpEngine engine = new HttpEngine();
    private final UrlRequest r = engine.request;
    private final EnginePhotoConnection c;
    private final FutureTask<Void> writer;
    private volatile boolean uploadReady;

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    private static <T> FutureTask<T> async(Callable<T> task) {
        FutureTask<T> result = new FutureTask<>(task);
        Thread.ofPlatform().daemon().start(result);
        return result;
    }

    private static void blocked(Future<?> task) throws Exception {
        try { task.get(100, MILLISECONDS); throw new AssertionError("expected blocked I/O"); }
        catch (TimeoutException expected) {}
    }

    private static IOException failed(Future<?> task) throws Exception {
        try { task.get(3, SECONDS); throw new AssertionError("expected I/O failure"); }
        catch (ExecutionException e) {
            if (e.getCause() instanceof IOException failure) return failure;
            throw e;
        }
    }

    private PhotoEngineTest(byte[] data) throws Exception {
        this(data, false, 45_000, 0);
    }

    private PhotoEngineTest(byte[] data, boolean excess, int firstTimeout, int readTimeout) throws Exception {
        c = new EnginePhotoConnection(URI.create(URL).toURL(), data.length, engine);
        c.setInstanceFollowRedirects(false);
        c.setReadTimeout(readTimeout);
        c.setRequestProperty("Authorization", "Bearer test");
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json");
        c.setRequestProperty("Accept", "text/event-stream");
        c.setFixedLengthStreamingMode((long)data.length);
        OutputStream stream = c.getOutputStream();
        check(r.started.getCount() == 1, "started before demand wait");
        writer = async(() -> {
            try (stream) {
                c.awaitUpload(firstTimeout);
                uploadReady = true;
                for (int i = 0; i < data.length; i += 8192) stream.write(data, i, Math.min(8192, data.length-i));
                if (excess) stream.write(0);
            }
            return null;
        });
        check(r.started.await(3, SECONDS), "request did not start");
        check(URL.equals(r.url) && "POST".equals(r.method) && r.provider.getLength() == data.length, "request");
        check("Bearer test".equals(r.headers.get("Authorization"))
            && "application/json".equals(r.headers.get("Content-Type"))
            && "text/event-stream".equals(r.headers.get("Accept")), "request headers");
    }

    private static class Sink extends UploadDataSink {
        final CompletableFuture<Boolean> result = new CompletableFuture<>();
        public void onReadSucceeded(boolean last) { result.complete(last); }
        public void onReadError(Exception e) { result.completeExceptionally(e); }
        public void onRewindSucceeded() { result.complete(true); }
        public void onRewindError(Exception e) { result.complete(false); }
    }

    private byte[] pull(int size) throws Exception {
        ByteBuffer b = ByteBuffer.allocateDirect(size);
        Sink sink = new Sink();
        r.uploadExecutor.execute(() -> {
            try { r.provider.read(sink, b); }
            catch (IOException e) { sink.onReadError(e); }
        });
        check(!sink.result.get(3, SECONDS) && b.position() > 0, "invalid fixed-length chunk");
        byte[] chunk = new byte[b.position()];
        b.flip().get(chunk);
        return chunk;
    }

    private void callback(Callable<Void> event) throws Exception {
        FutureTask<Void> task = new FutureTask<>(event);
        r.executor.execute(task);
        task.get(3, SECONDS);
    }

    private void response(int status, boolean interrupt) throws Exception {
        UrlResponseInfo info = new UrlResponseInfo(status);
        callback(() -> { r.callback.onResponseStarted(r, info); return null; });
        if (status == 413) failed(writer);
        check(c.knownStatus() == status && c.getResponseCode() == status, "missing status");
        check("h2".equals(c.protocol()) && "test-id".equals(c.getHeaderField("x-request-id")), "metadata");
        InputStream stream = status == 413 ? c.getErrorStream() : c.getInputStream();
        FutureTask<byte[]> reader = async(() -> stream.readNBytes(3));
        String body = status == 413 ? "{\"error\":\"too large\"}" : "data: 米饭\n\ndata: [DONE]\n\n";
        byte[] bytes = body.getBytes(UTF_8);
        int offset = 0;
        while (true) {
            ByteBuffer b = r.reads.poll(3, SECONDS);
            check(b != null && b.isDirect() && b.hasRemaining(), "missing direct read buffer");
            if (interrupt) {
                blocked(reader);
                c.disconnect();
                failed(reader);
                check(r.canceled.await(3, SECONDS), "download not canceled");
                return;
            }
            if (offset == bytes.length) break;
            int n = Math.min(3, Math.min(b.remaining(), bytes.length - offset));
            b.put(bytes, offset, n);
            offset += n;
            callback(() -> { r.callback.onReadCompleted(r, info, b); return null; });
            if (offset == 3) {
                check(Arrays.equals(Arrays.copyOf(bytes, 3), reader.get(3, SECONDS)), "first chunk delayed");
                reader = async(stream::readAllBytes);
            }
        }
        callback(() -> { r.callback.onSucceeded(r, info); return null; });
        check(Arrays.equals(Arrays.copyOfRange(bytes, 3, bytes.length), reader.get(3, SECONDS)), "corrupt response");
        c.disconnect();
    }

    private static void upload(boolean interrupt) throws Exception {
        byte[] data = new byte[interrupt ? 131079 : 9*1024*1024+7];
        new Random(42).nextBytes(data);
        PhotoEngineTest t = new PhotoEngineTest(data);
        ByteArrayOutputStream sent = new ByteArrayOutputStream();
        while (sent.size() < data.length) sent.write(t.pull(4093));
        check(Arrays.equals(data, sent.toByteArray()), "corrupt upload");
        t.writer.get(3, SECONDS);
        t.response(200, interrupt);
    }

    private static void stalled(String event) throws Exception {
        boolean large = event.equals("reject") || event.equals("disconnect");
        PhotoEngineTest t = new PhotoEngineTest(new byte[(large ? 9 : 2)*1024*1024]);
        UrlRequest r = t.r;
        if (large) {
            // Stop consuming at 7.25 MiB, with part of the same request still pending.
            int consumed = 0;
            while (consumed < 29*256*1024) consumed += t.pull(8192).length;
            check(consumed == 29*256*1024, "wrong stall point");
        } else if (!event.startsWith("early-")) t.pull(7);
        blocked(t.writer);
        switch (event) {
            case "reject", "early-reject" -> { t.response(413, false); return; }
            case "disconnect", "early-disconnect" -> t.c.disconnect();
            case "redirect" -> t.callback(() -> {
                r.callback.onRedirectReceived(r, new UrlResponseInfo(307), URL);
                return null;
            });
            case "rewind" -> {
                Sink sink = new Sink();
                r.uploadExecutor.execute(() -> {
                    try { r.provider.rewind(sink); }
                    catch (IOException e) { sink.onRewindError(e); }
                });
                check(!sink.result.get(3, SECONDS), "upload replay allowed");
                t.callback(() -> { r.callback.onFailed(r, new MissingResponse(), new CallbackException() {}); return null; });
            }
        }
        IOException failure = failed(t.writer);
        if (event.equals("rewind")) {
            diagnostic(failure, "REWIND");
            t.c.disconnect();
        }
        check(r.canceled.await(3, SECONDS), "upload not canceled on " + event);
        t.c.disconnect();
    }

    // Some Android builds wrap a null Chromium delegate in non-null UrlResponseInfo.
    private static final class MissingResponse extends UrlResponseInfo {
        volatile boolean accessed;
        MissingResponse() { super(200); }
        private NullPointerException missing() {
            accessed = true;
            return new NullPointerException("Attempt to invoke virtual method 'int android.net.connectivity.org.chromium.net.UrlResponseInfo.getHttpStatusCode()' on a null object reference");
        }
        @Override public int getHttpStatusCode() { throw missing(); }
        @Override public String getNegotiatedProtocol() { throw missing(); }
        @Override public HeaderBlock getHeaders() { throw missing(); }
    }

    private enum Phase { BEFORE_DEMAND, WRITING, WAITING, READING }

    private static void missingResponse(Phase phase, boolean canceled) throws Exception {
        PhotoEngineTest t = new PhotoEngineTest(new byte[32]);
        UrlRequest r = t.r;
        MissingResponse info = new MissingResponse();
        Future<?> waiter = t.writer;
        if (phase == Phase.WRITING) {
            check(t.pull(7).length == 7, "incomplete first buffer");
        } else if (phase == Phase.WAITING || phase == Phase.READING) {
            check(t.pull(64).length == 32, "incomplete upload");
            t.writer.get(3, SECONDS);
            if (phase == Phase.READING) {
                t.callback(() -> { r.callback.onResponseStarted(r, new UrlResponseInfo(200)); return null; });
                waiter = async(() -> t.c.getInputStream().read());
                check(r.reads.poll(3, SECONDS) != null, "no response read requested");
            } else waiter = async(t.c::getResponseCode);
        }
        blocked(waiter);
        t.callback(() -> {
            if (canceled) r.callback.onCanceled(r, info);
            else r.callback.onFailed(r, info, new NetworkException() {
                public int getErrorCode() { return ERROR_CONNECTION_RESET; }
                public String getMessage() { return "Bearer secret-token"; }
            });
            return null;
        });
        IOException failure = failed(waiter);
        if (phase == Phase.READING) {
            check(t.c.knownStatus() == 200 && "h2".equals(t.c.protocol())
                && "test-id".equals(t.c.getHeaderField("x-request-id")), "lost valid response");
        } else {
            check(t.c.knownStatus() == -1 && t.c.protocol().isEmpty()
                && t.c.getHeaderField("x-request-id") == null, "phantom response");
            failed(async(t.c::getResponseCode));
        }
        check(!info.accessed, "read missing response");
        check(t.uploadReady == (phase != Phase.BEFORE_DEMAND), "incorrect upload readiness");
        diagnostic(failure, canceled ? "ENGINE_CANCELLED" : "RESET");
        t.c.disconnect();
    }

    private static void diagnostic(IOException failure, String code) {
        String message = String.valueOf(failure.getMessage());
        check(failure instanceof MealEstimator.TransferFailure && message.contains(code)
            && !message.contains("secret-token"), "unsafe or missing diagnosis for " + code);
    }

    private static void engineFailure(HttpException failure, String code) throws Exception {
        PhotoEngineTest t = new PhotoEngineTest(new byte[32]);
        MissingResponse info = new MissingResponse();
        t.callback(() -> { t.r.callback.onFailed(t.r, info, failure); return null; });
        diagnostic(failed(t.writer), code);
        check(!info.accessed && t.c.knownStatus() == -1, "unexpected response on " + code);
        t.c.disconnect();
    }

    private static void demandTimeout(boolean first) throws Exception {
        PhotoEngineTest t = new PhotoEngineTest(new byte[32], false, first ? 250 : 45_000, first ? 0 : 250);
        if (!first) t.pull(7);
        IOException failure = failed(t.writer);
        if (first) diagnostic(failure, "CONNECT_TIMEOUT");
        else check(failure instanceof SocketTimeoutException, "missing upload timeout");
        check(t.uploadReady != first && t.c.knownStatus() == -1, "wrong upload timeout phase");
        t.c.disconnect();
        check(t.r.canceled.await(3, SECONDS), "request not canceled after timeout");
    }

    private static void coalesce() throws Exception {
        byte[] data = new byte[3 * 8192 + 7];
        new Random(42).nextBytes(data);
        PhotoEngineTest t = new PhotoEngineTest(data);
        int size = 2 * 8192 + 3;
        check(Arrays.equals(t.pull(size), Arrays.copyOf(data, size)), "submitted partially filled buffer");
        check(Arrays.equals(t.pull(size), Arrays.copyOfRange(data, size, data.length)), "missing last partial buffer");
        t.writer.get(3, SECONDS);
        t.c.disconnect();
    }

    public static void main(String[] args) {
        try {
            async(() -> {
                for (Phase phase : Phase.values()) {
                    missingResponse(phase, false);
                    missingResponse(phase, true);
                }
                engineFailure(new CallbackException() {
                    public String getMessage() { return "Bearer secret-token"; }
                }, "ENGINE_CALLBACK");
                engineFailure(new NetworkException() {
                    public int getErrorCode() { return ERROR_OTHER; }
                    public String getMessage() { return "ERR_HTTP2_PROTOCOL_ERROR Bearer secret-token"; }
                }, "HTTP2");
                demandTimeout(true);
                demandTimeout(false);
                coalesce();
                upload(false);
                upload(true);
                PhotoEngineTest excess = new PhotoEngineTest(new byte[]{42}, true, 45_000, 0);
                check(excess.pull(8)[0] == 42, "missing declared byte");
                failed(excess.writer); // No more upload buffers will be requested.
                excess.c.disconnect();
                for (String event : List.of("early-reject", "early-disconnect", "reject", "disconnect", "redirect", "rewind")) stalled(event);
                return null;
            }).get(20, SECONDS);
            System.out.println("Photo engine offline tests passed");
            System.exit(0);
        } catch (Throwable failure) {
            failure.printStackTrace();
            System.exit(1);
        }
    }
}

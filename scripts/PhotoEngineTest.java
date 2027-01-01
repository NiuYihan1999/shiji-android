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

    private static void failed(Future<?> task) throws Exception {
        try { task.get(3, SECONDS); throw new AssertionError("expected I/O failure"); }
        catch (ExecutionException e) { if (!(e.getCause() instanceof IOException)) throw e; }
    }

    private PhotoEngineTest(byte[] data) throws Exception {
        this(data, false);
    }

    private PhotoEngineTest(byte[] data, boolean excess) throws Exception {
        c = new EnginePhotoConnection(URI.create(URL).toURL(), data.length, engine);
        c.setInstanceFollowRedirects(false);
        c.setRequestProperty("Authorization", "Bearer test");
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json");
        c.setRequestProperty("Accept", "text/event-stream");
        c.setFixedLengthStreamingMode((long)data.length);
        OutputStream stream = c.getOutputStream();
        check(r.started.getCount() == 1, "started before first write");
        writer = async(() -> {
            try (stream) {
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
        } else t.pull(7);
        blocked(t.writer);
        switch (event) {
            case "reject" -> { t.response(413, false); return; }
            case "disconnect" -> t.c.disconnect();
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
                t.c.disconnect();
            }
        }
        failed(t.writer);
        check(r.canceled.await(3, SECONDS), "upload not canceled on " + event);
        t.c.disconnect();
    }

    public static void main(String[] args) {
        try {
            async(() -> {
                upload(false);
                upload(true);
                PhotoEngineTest excess = new PhotoEngineTest(new byte[]{42}, true);
                check(excess.pull(8)[0] == 42, "missing declared byte");
                failed(excess.writer); // No more upload buffers will be requested.
                excess.c.disconnect();
                for (String event : List.of("reject", "disconnect", "redirect", "rewind")) stalled(event);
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

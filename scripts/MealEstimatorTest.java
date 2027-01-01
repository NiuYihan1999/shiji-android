package cn.shiji.journal;

import java.io.*;
import java.net.*;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;
import static java.nio.charset.StandardCharsets.UTF_8;
import static java.util.concurrent.TimeUnit.SECONDS;

/** JVM-only fixtures. No Android storage, account, DNS or real HTTP connection. */
final class ChatAuth {
    String token = "first";
    int renewals;
    String accessToken() { return token; }
    String renewAfter401(String rejected) {
        if (!token.equals(rejected) || ++renewals > 1) throw new AssertionError("invalid token refresh");
        return token = "renewed";
    }
}

final class OriginalPhotos {
    final Map<String,byte[]> images = new LinkedHashMap<>();
    JSONObject describe(String id) throws Exception {
        return new JSONObject().put("id", id).put("size", images.get(id).length).put("mime", "image/png");
    }
    InputStream open(String id) throws IOException {
        return new ByteArrayInputStream(images.get(id)) {
            @Override public int read(byte[] b, int off, int len) {
                return super.read(b, off, Math.min(len, 997)); // regularly split Base64 triples
            }
        };
    }
}

public final class MealEstimatorTest {
    private static final String REQUEST = "{\"description\":\"一杯牛奶\"}";
    private static final String ANSWER = "{\"kind\":\"clarify\",\"question\":\"多少毫升？\"}";
    private static final String DELTA = "data: {\"type\":\"response.output_text.delta\",\"delta\":"
        + JSONObject.quote(ANSWER) + "}\r\n\r\n";
    private static final String COMPLETE = "data: {\"type\":\"response.completed\","
        + "\"response\":{\"status\":\"completed\",\"model\":\"served\"}}";
    private static final String OK = DELTA + COMPLETE + "\n\n";
    private static final Queue<Exchange> pending = new ArrayDeque<>();
    private final ChatAuth auth = new ChatAuth();
    private final OriginalPhotos photos = new OriginalPhotos();
    private final MealEstimator estimator = new MealEstimator(auth, photos);

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }
    interface Action { void run() throws Exception; }
    private static IOException fails(Action action) throws Exception {
        try { action.run(); } catch (IOException expected) {
            check(pending.isEmpty(), "failure before expected attempts: " + expected);
            return expected;
        }
        throw new AssertionError("expected an I/O failure");
    }

    // Every attempt consumes one planned exchange. An unplanned replay fails immediately.
    private static final class Exchange extends HttpURLConnection {
        final String path;
        final ByteArrayOutputStream body = new ByteArrayOutputStream();
        final CountDownLatch closed = new CountDownLatch(1);
        InputStream input;
        boolean offline, breakUpload;
        Exchange(String path, int status, String response) {
            super(null);
            this.path = "/v1/" + path;
            responseCode = status;
            input = new ByteArrayInputStream(response.getBytes(UTF_8));
            pending.add(this);
        }
        @Override public void connect() throws IOException {
            check(method.equals(path.endsWith("/models") ? "GET" : "POST"), "wrong method for " + path);
            if (offline) throw new ConnectException("offline");
        }
        @Override public void disconnect() { closed.countDown(); }
        @Override public boolean usingProxy() { return false; }
        @Override public int getResponseCode() throws IOException { connect(); return responseCode; }
        @Override public String getHeaderField(String name) { return null; }
        @Override public InputStream getInputStream() { return input; }
        @Override public InputStream getErrorStream() { return input; }
        @Override public OutputStream getOutputStream() throws IOException {
            connect();
            if (!breakUpload) return body;
            return new OutputStream() {
                @Override public void write(int b) throws IOException {
                    body.write(b);
                    throw new SocketException("upload interrupted");
                }
            };
        }
        JSONObject uploaded() throws Exception {
            long expected = fixedContentLengthLong >= 0 ? fixedContentLengthLong : fixedContentLength;
            check(expected == body.size(), "wrong fixed content length");
            return new JSONObject(body.toString(UTF_8));
        }
    }
    private static Exchange get(String slug) {
        return new Exchange("models", 200, "{\"models\":[{\"visibility\":\"list\",\"slug\":\""
            + slug + "\",\"supports_vision\":true}]}");
    }
    private static Exchange post(String stream) { return new Exchange("responses", 200, stream); }
    private static void verifyAnswer(String result) throws Exception {
        JSONObject data = new JSONObject(result);
        check("多少毫升？".equals(data.getString("question")), "wrong SSE output");
        check("served".equals(data.getJSONObject("metadata").getString("actualModel")), "missing receipt model");
    }

    private String cachedModel() throws Exception {
        return estimator.models(new MealEstimator.Operation(), false).getString("autoText");
    }

    private void catalog() throws Exception {
        get("alpha");
        check("alpha".equals(cachedModel()) && "alpha".equals(cachedModel()), "cache missed");
        auth.token = "second";
        get("beta");
        check("beta".equals(cachedModel()), "catalog leaked across logins");
        get("gamma");
        check("gamma".equals(estimator.models().getString("autoText")), "manual refresh ignored");
        Exchange request = post(OK);
        verifyAnswer(estimator.estimate(REQUEST));
        check("gamma".equals(request.uploaded().getString("model")), "estimate used stale model");
        android.os.SystemClock.offset += 301_000;
        get("delta");
        check("delta".equals(cachedModel()), "catalog survived beyond five minutes");
    }

    private void retries() throws Exception {
        get("unused").offline = true;
        get("online");
        check("online".equals(estimator.models().getString("autoText")), "GET retry failed");
        get("unused").offline = true;
        get("unused").offline = true;
        fails(estimator::models);
        new Exchange("models", 503, "{}");
        get("recovered");
        check("recovered".equals(estimator.models().getString("autoText")), "GET 503 retry failed");
        new Exchange("models", 503, "{}");
        new Exchange("models", 503, "{}");
        fails(estimator::models);
        new Exchange("models", 429, "{}");
        fails(estimator::models);

        get("alpha");
        estimator.models();
        Exchange before = post(OK);
        before.offline = true;
        Exchange after = post(OK);
        int[] checkpoints = {0};
        verifyAnswer(estimator.estimate(REQUEST, new MealEstimator.Progress() {
            @Override public void sending(String model, String effort) {
                checkpoints[0]++;
                check(before.closed.getCount() == 0 && after.body.size() == 0, "wrong dispatch checkpoint");
            }
        }, new MealEstimator.Operation()));
        check(before.body.size() == 0, "failed connection sent bytes");
        check(checkpoints[0] == 1, "incorrect number of dispatch checkpoints");
        post(OK).offline = true;
        post(OK).offline = true;
        fails(() -> estimator.estimate(REQUEST));
        Exchange broken = post(OK);
        broken.breakUpload = true;
        fails(() -> estimator.estimate(REQUEST));
        check(broken.body.size() > 0, "upload fault never triggered");
        for (int code : new int[]{429, 503}) {
            new Exchange("responses", code, "{}");
            fails(() -> estimator.estimate(REQUEST));
        }
        check(auth.renewals == 0, "unexpected credential refresh");
    }

    private void unauthorized() throws Exception {
        get("alpha");
        new Exchange("responses", 401, "{}");
        Exchange renewed = get("beta");
        Exchange second = new Exchange("responses", 401, "{}");
        fails(() -> estimator.estimate(REQUEST));
        check(auth.renewals == 1, "missing reauthorization");
        for (Exchange c : List.of(renewed, second))
            check("Bearer renewed".equals(c.getRequestProperty("Authorization")), "reused rejected token");
        check("beta".equals(second.uploaded().getString("model")), "stale catalog after 401");
    }

    private void originals() throws Exception {
        JSONArray images = new JSONArray();
        Random random = new Random(12345);
        for (int size : new int[]{1, 2, 3, 49151, 49152, 49153, 196613}) {
            String id = "image-" + size;
            byte[] bytes = new byte[size];
            random.nextBytes(bytes);
            photos.images.put(id, bytes);
            images.put(new JSONObject().put("id", id));
        }
        get("vision");
        Exchange request = post(OK);
        MealEstimator.Operation op = new MealEstimator.Operation();
        verifyAnswer(estimator.estimate(new JSONObject(REQUEST).put("images", images).toString(),
            new MealEstimator.Progress() {}, op));
        check(op.sentBytes == request.body.size() && op.totalBytes == op.sentBytes, "incorrect upload progress");
        JSONArray content = request.uploaded().getJSONArray("input").getJSONObject(0).getJSONArray("content");
        check(content.length() == images.length() + 1, "image count");
        int i = 1;
        for (byte[] bytes : photos.images.values()) {
            String url = content.getJSONObject(i++).getString("image_url");
            String expected = "data:image/png;base64," + Base64.getEncoder().encodeToString(bytes);
            check(expected.equals(url), "changed original, length " + bytes.length);
        }
    }

    private void streaming() throws Exception {
        get("alpha");
        MealEstimator.Progress unfinished = new MealEstimator.Progress() {
            @Override public void received(String output, JSONObject metadata) {
                throw new AssertionError("persisted unfinished stream");
            }
        };
        String incomplete = COMPLETE.replace("\"completed\"", "\"incomplete\"") + "\n\n";
        for (String stream : List.of(DELTA, DELTA + "data: [DONE]\n\n", DELTA + incomplete)) {
            post(stream);
            fails(() -> estimator.estimate(REQUEST, unfinished, new MealEstimator.Operation()));
        }
        Exchange broken = post(DELTA);
        broken.input = new SequenceInputStream(broken.input, new InputStream() {
            @Override public int read() throws IOException { throw new SocketException("stream interrupted"); }
        });
        fails(() -> estimator.estimate(REQUEST, unfinished, new MealEstimator.Operation()));
        post(DELTA + COMPLETE);
        verifyAnswer(estimator.estimate(REQUEST));
    }

    private void cancellation() throws Exception {
        MealEstimator.Operation cancelled = new MealEstimator.Operation();
        cancelled.cancel();
        IOException error = fails(() -> estimator.estimate(REQUEST, new MealEstimator.Progress() {}, cancelled));
        check(error instanceof InterruptedIOException, "cancelled request ran");
        get("alpha");
        Exchange slow = post("");
        CountDownLatch reading = new CountDownLatch(1);
        slow.input = new InputStream() {
            @Override public int read() throws IOException {
                reading.countDown();
                try { check(slow.closed.await(5, SECONDS), "connection never aborted"); }
                catch (InterruptedException ex) { throw new InterruptedIOException(); }
                throw new SocketException("disconnected");
            }
        };
        FutureTask<IOException> worker = new FutureTask<>(() -> fails(() -> estimator.estimate(REQUEST)));
        Thread thread = new Thread(worker);
        thread.setDaemon(true);
        thread.start();
        check(reading.await(3, SECONDS), "stream not opened");
        estimator.cancel();
        check(worker.get(2, SECONDS) instanceof InterruptedIOException, "cancellation was lost");
    }

    public static void main(String[] args) throws Exception {
        URL.setURLStreamHandlerFactory(protocol -> switch (protocol) {
            case "http", "https" -> new URLStreamHandler() {
                @Override protected URLConnection openConnection(URL url) {
                    Exchange next = pending.poll();
                    check(next != null && next.path.equals(url.getPath()), "unexpected request " + url.getPath());
                    return next;
                }
            };
            default -> null;
        });
        new MealEstimatorTest().originals();
        new MealEstimatorTest().cancellation();
        new MealEstimatorTest().unauthorized();
        new MealEstimatorTest().catalog();
        new MealEstimatorTest().retries();
        new MealEstimatorTest().streaming();
        check(pending.isEmpty(), "expected requests never made");
        System.out.println("MealEstimator offline regressions passed");
    }
}

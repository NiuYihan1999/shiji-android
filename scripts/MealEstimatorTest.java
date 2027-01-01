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
    final List<File> copies = new ArrayList<>();
    int fastCalls;
    File fastCopy(String id) throws IOException {
        fastCalls++;
        if ("broken".equals(id)) throw new IOException("fixture");
        if ("small".equals(id)) return null;
        File copy = File.createTempFile("test-shiji-photo-", ".jpg");
        copies.add(copy);
        try (FileOutputStream file = new FileOutputStream(copy)) { file.write(new byte[]{1,2,3}); }
        return copy;
    }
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
    private static String delta(String text) {
        return "data: {\"type\":\"response.output_text.delta\",\"delta\":" + JSONObject.quote(text) + "}\r\n\r\n";
    }
    private static final String DELTA = delta(ANSWER);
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
    private static class Exchange extends HttpURLConnection {
        final String path;
        final ByteArrayOutputStream body = new ByteArrayOutputStream();
        final CountDownLatch closed = new CountDownLatch(1);
        InputStream input;
        boolean offline, breakUpload;
        IOException headerFailure;
        Runnable beforeHeaders;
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
        @Override public int getResponseCode() throws IOException {
            connect();
            if (beforeHeaders != null) beforeHeaders.run();
            if (headerFailure != null) throw headerFailure;
            return responseCode;
        }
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
        check(photos.fastCalls == 0, "default request touched fast path");
        JSONArray content = request.uploaded().getJSONArray("input").getJSONObject(0).getJSONArray("content");
        check(content.length() == images.length() + 1, "image count");
        int i = 1;
        for (byte[] bytes : photos.images.values()) {
            String url = content.getJSONObject(i++).getString("image_url");
            String expected = "data:image/png;base64," + Base64.getEncoder().encodeToString(bytes);
            check(expected.equals(url), "changed original, length " + bytes.length);
        }
    }

    private static final class OriginalExchange extends Exchange implements MealEstimator.EarlyResponse {
        Runnable beforeFirstRead;
        IOException startFailure;
        OriginalExchange(int status) { super("responses",status,status==200 ? OK : "{}"); }
        public void awaitUpload(int timeoutMs) throws IOException {
            check(timeoutMs==45000 && body.size()==0,"premature body or wrong startup limit");
            if (beforeFirstRead!=null) beforeFirstRead.run();
            if (startFailure!=null) throw startFailure;
        }
        public int knownStatus() { return responseCode == 413 ? 413 : -1; }
        public String protocol() { return "h2"; }
    }

    private void photoTransport() throws Exception {
        String input = "{\"images\":[{\"id\":\"camera\"}]}";
        byte[] bytes = new byte[6_300_001];
        new Random(176).nextBytes(bytes);
        photos.images.put("camera",bytes);
        get("vision");
        MealEstimator.PhotoConnector engine = (endpoint,length) -> {
            check("https://api.openai.com/v1/responses".equals(endpoint.toString()),"unexpected destination");
            check(length > 8_000_000 && pending.peek() instanceof OriginalExchange,"wrong photo request");
            return pending.remove();
        };
        MealEstimator.Progress progress = new MealEstimator.Progress(){};
        MealEstimator.Operation direct = new MealEstimator.Operation();
        direct.photoConnector = engine;
        OriginalExchange sent = new OriginalExchange(200);
        int[] dispatches = {0};
        sent.beforeFirstRead = () -> {
            check("connecting".equals(direct.stage) && dispatches[0]==1,"engine started before checkpoint");
            android.os.SystemClock.offset += 8500;
        };
        verifyAnswer(estimator.estimate(input,new MealEstimator.Progress(){
            public void sending(String model,String effort) { dispatches[0]++; }
        },direct));
        JSONObject t = direct.timing();
        check(t.getLong("prepareMs")>=8500 && t.getLong("uploadMs")<8500,"connection counted as upload");
        check("engine".equals(t.getString("transport")) && "h2".equals(t.getString("protocol")) &&
            t.getInt("httpStatus")==200 && t.getBoolean("uploadDone"),"system photo receipt");
        check(sent.body.size()==direct.totalBytes && photos.fastCalls==0,"original was shortened");
        // Unsupported platform, explicit compatibility mode, quick and text.
        for (String key : List.of("unavailable","legacyUpload","fastUpload","text")) {
            MealEstimator.Operation legacy = new MealEstimator.Operation();
            int[] opened = {0};
            legacy.photoConnector = (endpoint,length) -> { opened[0]++; return null; };
            Exchange fallback = post(OK);
            String data = "text".equals(key) ? REQUEST : new JSONObject(input).put(key,true).toString();
            verifyAnswer(estimator.estimate(data,progress,legacy));
            check(opened[0]==("unavailable".equals(key)?1:0),"wrong transport selection " + key);
            check(("text".equals(key)?"":"legacy").equals(legacy.timing().getString("transport")),"wrong mode " + key);
            if ("legacyUpload".equals(key) || "unavailable".equals(key))
                check(Arrays.equals(sent.body.toByteArray(),fallback.body.toByteArray()),"original body changed " + key);
        }
        for (boolean rejected : new boolean[]{false,true}) {
            MealEstimator.Operation startup = new MealEstimator.Operation();
            startup.photoConnector = engine;
            OriginalExchange early = new OriginalExchange(rejected ? 413 : 200);
            early.startFailure = new MealEstimator.TransferFailure("连接被重置（RESET）。");
            early.beforeHeaders = () -> { throw new AssertionError("waited again on startup failure"); };
            IOException problem = fails(() -> estimator.estimate(input,progress,startup));
            JSONObject summary = startup.timing();
            check(early.body.size()==0 && summary.getLong("sentBytes")==0 && summary.getLong("uploadMs")==0,
                "startup failure should not count as transferred data");
            check(summary.getBoolean("headersReceived")==rejected && summary.getInt("httpStatus")== (rejected ? 413 : 0)
                && !summary.getBoolean("uploadDone"),"unknown failure interpreted as a server response");
            check(problem.getMessage().contains(rejected ? "HTTP 413" : "RESET") &&
                (rejected || problem.getMessage().contains("连接估算服务时")),"startup error lost");
            MealEstimator.Operation interrupted = new MealEstimator.Operation();
            interrupted.photoConnector = engine;
            OriginalExchange stopped = new OriginalExchange(rejected ? 413 : 200);
            stopped.breakUpload = true;
            stopped.beforeHeaders = () -> { throw new AssertionError("second blocking wait after broken upload"); };
            int[] checkpoints = {0,0};
            IOException failure = fails(() -> estimator.estimate(input,new MealEstimator.Progress(){
                public void sending(String model,String effort) { checkpoints[0]++; }
                public void headers(int status,String id) { check(status==413,"wrong early status"); checkpoints[1]++; }
            },interrupted));
            check(checkpoints[0]==1 && checkpoints[1]==(rejected?1:0),"unexpected repeat or missing rejection");
            t = interrupted.timing();
            check(!t.getBoolean("uploadDone") && t.getBoolean("headersReceived")==rejected &&
                t.getInt("httpStatus")== (rejected?413:0) && t.getLong("waitMs")==0,"partial upload reported complete");
            check(MealEstimator.terminalFailure(failure)==rejected,"wrong error classification");
            if (rejected) check(failure.getMessage().contains("过大") && failure.getMessage().contains("HTTP 413")
                && "h2".equals(t.getString("protocol")),"early status hidden");
        }
    }

    private void fastUpload() throws Exception {
        String input = "{\"fastUpload\":true,\"images\":[{\"id\":\"large\"},{\"id\":\"small\"}]}";
        photos.images.put("large",new byte[10_000]);
        photos.images.put("small",new byte[4]);
        photos.images.put("broken",new byte[4]);
        get("vision");
        Exchange request = post(OK);
        MealEstimator.Operation op = new MealEstimator.Operation();
        verifyAnswer(estimator.estimate(input,new MealEstimator.Progress(){},op));
        JSONArray content = request.uploaded().getJSONArray("input").getJSONObject(0).getJSONArray("content");
        check("data:image/jpeg;base64,AQID".equals(content.getJSONObject(1).getString("image_url")), "wrong fast copy");
        check("data:image/png;base64,AAAAAA==".equals(content.getJSONObject(2).getString("image_url")), "changed small photo");
        JSONObject t = op.timing();
        check(t.getLong("originalBytes")==10004 && t.getLong("photoBytes")==7 && t.getBoolean("fastUpload")
            && t.getLong("totalBytes")==request.body.size() && t.getBoolean("uploadDone"),"bad upload statistics");
        post(OK).breakUpload = true;
        fails(()->estimator.estimate(input));
        fails(()->estimator.estimate(input.replace("small","broken")));
        check(photos.copies.size()==3 && photos.copies.stream().noneMatch(File::exists),"temporary copy leaked");
    }

    private void slowPhotoHeaders() throws Exception {
        photos.images.put("camera", new byte[4_500_001]);
        String input = "{\"images\":[{\"id\":\"camera\"}]}";
        get("vision");
        MealEstimator.Operation photo = new MealEstimator.Operation();
        Exchange delayed = post(OK);
        delayed.beforeHeaders = () -> {
            check(delayed.body.size()==photo.totalBytes && "waiting".equals(photo.stage),
                "waiting before body finished");
            android.os.SystemClock.offset += 200_000;
            check(!photo.timedOut(android.os.SystemClock.elapsedRealtime()),"3-minute photo cutoff still active");
        };
        verifyAnswer(estimator.estimate(input,new MealEstimator.Progress(){},photo));
        check(delayed.getReadTimeout()==360000 && photo.timing().getLong("waitMs")>=200000,"wrong photo limit");
        Exchange text = post(OK);
        verifyAnswer(estimator.estimate(REQUEST));
        check(text.getReadTimeout()==180000,"changed text timeout");
        MealEstimator.Operation quiet = new MealEstimator.Operation();
        Exchange interrupted = post(OK);
        interrupted.beforeHeaders = () -> {
            long now=android.os.SystemClock.elapsedRealtime();
            check(quiet.timedOut(now+360001),"missing first-response deadline");
        };
        IOException timeout = fails(()->estimator.estimate(input,new MealEstimator.Progress(){},quiet));
        check(timeout.getMessage().contains("TIMEOUT"),"watchdog omitted timeout diagnosis");
        check(quiet.timing().getBoolean("uploadDone")&&!quiet.timing().getBoolean("headersReceived"),
            "first-response failure classified incorrectly");
        for (String fault : List.of("EOF","RESET","TIMEOUT")) {
            Exchange failed = post(OK);
            failed.headerFailure = new IOException("PRIVATE",
                new IOException(fault.equals("EOF") ? "unexpected end of stream" : fault));
            IOException e = fails(()->estimator.estimate(input));
            check(e.getMessage().contains("等待首次响应") && e.getMessage().contains(fault)
                && !e.getMessage().contains("PRIVATE"),"missing or unsafe header diagnostic");
        }
        post(OK).headerFailure = new SocketException("Unexpected end of file from server");
        check(fails(()->estimator.estimate(input)).getMessage().contains("EOF"),"socket EOF misclassified");
        Exchange broken = post(OK);
        broken.input = new InputStream() {
            @Override public int read() throws IOException {
                throw new IOException("PRIVATE", new IOException("unexpected end of stream"));
            }
        };
        IOException closed = fails(()->estimator.estimate(input));
        check(closed.getMessage().contains("EOF") && !closed.getMessage().contains("PRIVATE")
            && !closed.getMessage().contains("首次响应"),"unsafe or incorrect stream failure");
        MealEstimator.Operation rejected = new MealEstimator.Operation();
        new Exchange("responses",413,"{}");
        fails(()->estimator.estimate(input,new MealEstimator.Progress(){},rejected));
        check(rejected.timing().getBoolean("headersReceived"),"HTTP rejection is a response");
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

    private static void overviewEnvelope() throws Exception {
        String estimate = "{\"kind\":\"estimate\",\"payload\":{\"format\":\"shiji-estimate-v2\","
            + "\"meals\":[],\"foods\":[{\"name\":\"牛奶\"}]}}";
        for (String legacy : List.of(ANSWER, estimate)) {
            JSONObject old = MealEstimator.resultFromReceipt(legacy, new JSONObject());
            check(!old.has("overview"), "invented overview for legacy receipt");
            String current = "{\"overview\":\"一杯牛奶\"," + legacy.substring(1);
            JSONObject result = MealEstimator.resultFromReceipt(current, new JSONObject());
            check("一杯牛奶".equals(result.getString("overview")), "lost overview in receipt");
            if (result.has("payload")) {
                check(old.getJSONObject("payload").toString().equals(result.getJSONObject("payload").toString()),
                    "overview changed the food payload");
            }
            for (String invalid : List.of(current.replace("\"一杯牛奶\"", "42"),
                    current.replace("\"overview\"", "\"extra\""), "{\"extra\":true," + current.substring(1))) {
                fails(() -> MealEstimator.resultFromReceipt(invalid, new JSONObject()));
            }
        }
        fails(() -> MealEstimator.resultFromReceipt(
            estimate.replace("\"meals\":", "\"overview\":\"牛奶\",\"meals\":"), new JSONObject()));
    }

    private static Map<String,Long> milestones(JSONObject recap) throws Exception {
        String serialized = recap.toString();
        check(!serialized.contains("PRIVATE") && !serialized.contains("response."), "unsafe recap");
        JSONArray events = recap.getJSONArray("events");
        Map<String,Long> times = new LinkedHashMap<>();
        long previous = 0;
        for (int i = 0; i < events.length(); i++) {
            JSONObject event = events.getJSONObject(i);
            String type = event.getString("type");
            long ms = event.getLong("ms");
            check(event.length() == 2 && ms >= previous, "invalid progress event " + event);
            previous = ms;
            if (List.of("headers", "summary", "output", "completed").contains(type))
                check(times.put(type, ms) == null, "duplicate milestone " + type);
        }
        check(times.containsKey("headers") && times.containsKey("completed"), "missing request milestones");
        return times;
    }

    // No progress polls between waiting for HTTP headers and receiving the question.
    private void instantResponse() throws Exception {
        get("alpha");
        MealEstimator.Operation op = new MealEstimator.Operation();
        post(OK).beforeHeaders = () -> android.os.SystemClock.offset += 5400;
        verifyAnswer(estimator.estimate(REQUEST, new MealEstimator.Progress() {}, op));
        JSONObject recap = op.recap();
        Map<String,Long> times = milestones(recap);
        check(List.copyOf(times.keySet()).equals(List.of("headers", "output", "completed"))
            && recap.optString("summary", "").isEmpty(), "invented reasoning or missed burst output");
        check(times.get("headers") >= 5400 && times.get("completed") <= op.timing().getLong("elapsedMs"),
            "milestones not relative to request start");

        String terminal = "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\","
            + "\"model\":\"served\",\"output\":[{\"type\":\"reasoning\",\"encrypted_content\":\"PRIVATE_CIPHER\","
            + "\"content\":[{\"type\":\"reasoning_text\",\"text\":\"PRIVATE_RAW\"}],"
            + "\"summary\":[{\"type\":\"summary_text\",\"text\":\"需要确认容量\"}]},"
            + "{\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\","
            + "\"text\":" + JSONObject.quote(ANSWER) + "}]}]}}\n\n";
        post(terminal);
        MealEstimator.Operation onlyFinal = new MealEstimator.Operation();
        String result = estimator.estimate(REQUEST, new MealEstimator.Progress() {}, onlyFinal);
        verifyAnswer(result);
        check(!result.contains("PRIVATE") && !result.contains("需要确认容量"), "reasoning in final answer");
        JSONObject finalRecap = onlyFinal.recap();
        check(milestones(finalRecap).containsKey("summary")
            && "需要确认容量".equals(finalRecap.getString("summary")), "missed completed-only summary");
    }

    private void followUpWithoutPhotos() throws Exception {
        get("alpha");
        String note = "牛奶一瓶，标签每100毫升260千焦";
        String clarify = "{\"overview\":\"一瓶牛奶\",\"kind\":\"clarify\",\"question\":\"喝了多少？\","
            +"\"photo_notes\":["+JSONObject.quote(note)+"]}";
        JSONObject reply = MealEstimator.resultFromReceipt(clarify,new JSONObject());
        JSONObject next = new JSONObject().put("description","").put("images",new JSONArray())
            .put("photo_notes",reply.getJSONArray("photo_notes")).put("fastUpload",true)
            .put("history",new JSONArray().put(new JSONObject().put("question",reply.getString("question")).put("answer","250 毫升")));
        Exchange follow = post(OK);
        MealEstimator.Operation op = new MealEstimator.Operation();
        verifyAnswer(estimator.estimate(next.toString(),new MealEstimator.Progress(){},op));
        JSONArray content = follow.uploaded().getJSONArray("input").getJSONObject(0).getJSONArray("content");
        check(content.length()==1 && "input_text".equals(content.getJSONObject(0).getString("type")),"photo resent");
        JSONObject facts = new JSONObject(content.getJSONObject(0).getString("text"));
        check(note.equals(facts.getJSONArray("photo_notes").getString(0))
            && "250 毫升".equals(facts.getJSONArray("clarifications").getJSONObject(0).getString("answer")),
            "lost reusable label or user answer");
        check(op.timing().getBoolean("usedNotes") && op.timing().getInt("photoCount")==0 && photos.fastCalls==0
            && follow.getReadTimeout()==180000,"follow-up mistakenly used photo transport");
        next.put("images",new JSONArray().put(new JSONObject().put("id","not-allowed")));
        fails(()->estimator.estimate(next.toString()));
    }

    private static void slowUpload() throws Exception {
        MealEstimator.Operation op = new MealEstimator.Operation();
        op.enter("uploading");
        op.lastWrite = android.os.SystemClock.elapsedRealtime();
        byte[] photo = new byte[65536];
        OutputStream slow = new OutputStream() {
            @Override public void write(int b) { throw new AssertionError(); }
            @Override public void write(byte[] data,int off,int length) {
                check(length<=8192,"write slice too large");
                android.os.SystemClock.offset+=8500;
                check(!op.timedOut(android.os.SystemClock.elapsedRealtime()),"slow writes mistaken for stalled link");
            }
        };
        op.write(slow,photo,photo.length);
        check(op.sentBytes==photo.length,"wrong partial-write accounting");
        OutputStream blocked = new OutputStream() {
            @Override public void write(int b) { throw new AssertionError(); }
            @Override public void write(byte[] data,int off,int length) throws IOException {
                long now=android.os.SystemClock.elapsedRealtime();
                check(!op.timedOut(now+44000) && op.timedOut(now+45001),"wrong idle limit");
                op.check();
            }
        };
        IOException stalled = fails(()->op.write(blocked,photo,photo.length));
        check(stalled.getMessage().contains("UPLOAD_TIMEOUT") && op.timing().getBoolean("stalledDuringWrite")
            && !op.timing().getBoolean("uploadDone") && op.sentBytes==photo.length,"misclassified blocked write");
    }

    private void summaryRequest(String flag, Boolean supported, String effort, boolean expected) throws Exception {
        JSONObject model = new JSONObject().put("visibility", "list").put("slug", "alpha")
            .put("default_reasoning_level", effort).put(flag, supported);
        new Exchange("models", 200, "{\"models\":[" + model + "]}");
        estimator.models();
        Exchange request = post(OK);
        verifyAnswer(estimator.estimate(REQUEST));
        JSONObject reasoning = request.uploaded().getJSONObject("reasoning");
        check(effort.equals(reasoning.getString("effort")), "changed reasoning effort");
        check(expected ? "auto".equals(reasoning.optString("summary")) : !reasoning.has("summary"),
            "wrong summary request for " + flag + "=" + supported + ", effort=" + effort);
    }

    private void summarySupport() throws Exception {
        for (String flag : List.of("supports_reasoning_summary_parameter", "supports_reasoning_summaries")) {
            summaryRequest(flag, true, "medium", true);
            summaryRequest(flag, false, "medium", false);
            summaryRequest(flag, true, "none", false);
        }
        summaryRequest("supports_reasoning_summaries", null, "medium", false);
        summaryRequest("supports_reasoning_summary_parameter", true, "medium", true);
        new Exchange("responses",400,"{\"error\":{\"param\":\"reasoning.summary\"}}");
        fails(()->estimator.estimate(REQUEST));
        Exchange retry = post(OK);
        verifyAnswer(estimator.estimate(REQUEST));
        check(!retry.uploaded().getJSONObject("reasoning").has("summary"),"repeated rejected summary");
    }

    private static void stageTimes() throws Exception {
        MealEstimator.Operation op = new MealEstimator.Operation();
        android.os.SystemClock.offset += 1500;
        op.enter("uploading");
        android.os.SystemClock.offset += 18_000;
        op.enter("waiting");
        android.os.SystemClock.offset += 7400;
        op.enter("streaming");
        android.os.SystemClock.offset += 2900;
        StringBuilder out = new StringBuilder("{\"name\":\"米");
        op.output(out,out.toString());
        check(!op.progress().has("foodName"),"previewed incomplete name");
        op.output(out.append("饭\"}"),"饭\"}");
        check("米饭".equals(op.progress().optString("foodName")),"missed split name");
        op.enter("received");
        JSONObject t = op.timing();
        android.os.SystemClock.offset += 9000;
        check(t.getLong("prepareMs")>=1500 && t.getLong("uploadMs")>=18000 && t.getLong("waitMs")>=7400
            && t.getLong("receiveMs")>=2900 && t.getLong("elapsedMs")==op.timing().getLong("elapsedMs")
            && t.getLong("elapsedMs")==t.getLong("prepareMs")+t.getLong("uploadMs")+t.getLong("waitMs")+t.getLong("receiveMs"),
            "stage times overlap or include local review");
    }

    // Each read signals that the parser has consumed the previous chunk and needs more bytes.
    private static final class Stream extends PipedInputStream {
        final PipedOutputStream sender = new PipedOutputStream(this);
        final Semaphore reading = new Semaphore(0);
        final MealEstimator.Operation op = new MealEstimator.Operation();
        Stream() throws IOException { super(8192); }
        @Override public synchronized int read(byte[] b, int off, int len) throws IOException {
            reading.release();
            return super.read(b, off, len);
        }
        JSONObject pauseAfter(String chunk, String stage) throws Exception {
            sender.write(chunk.getBytes(UTF_8));
            sender.flush();
            check(reading.tryAcquire(3, SECONDS), "stream stopped before " + stage);
            JSONObject snapshot = op.progress();
            check(stage.equals(snapshot.getString("stage")), "expected " + stage + ", got " + snapshot);
            check(!snapshot.toString().contains("PRIVATE"), "private reasoning in progress");
            return snapshot;
        }
    }

    private FutureTask<String> startStream(Stream stream, MealEstimator.Progress receipt) {
        post("").input = stream;
        FutureTask<String> worker = new FutureTask<>(() -> estimator.estimate(REQUEST, receipt, stream.op));
        Thread thread = new Thread(worker);
        thread.setDaemon(true);
        thread.start();
        return worker;
    }

    private void splitQuestion() throws Exception {
        get("alpha");
        Stream stream = new Stream();
        FutureTask<String> worker = startStream(stream, new MealEstimator.Progress() {});
        try (PipedOutputStream sender = stream.sender) {
            stream.pauseAfter("", "streaming");
            android.os.SystemClock.offset += 2300;
            JSONObject first = stream.pauseAfter(delta("{\"overview\":\"一杯\\"), "generating");
            check("一杯".equals(first.getString("overview")), "displayed an unfinished escape");
            android.os.SystemClock.offset += 1600;
            JSONObject second = stream.pauseAfter(delta("\"牛奶\\\"\",\"kind\":\"clarify\",\"ques"), "generating");
            check("一杯\"牛奶\"".equals(second.getString("overview")), "lost split quote");
            JSONObject third = stream.pauseAfter(delta("tion\":\"这杯牛\\u59"), "generating");
            check("这杯牛".equals(third.getString("questionPreview")), "displayed a partial Unicode escape");
            JSONObject fourth = stream.pauseAfter(delta("76有多少"), "generating");
            check("这杯牛奶有多少".equals(fourth.getString("questionPreview")), "stale unfinished question");
            sender.write((delta("毫升？\"}") + COMPLETE + "\n\n").getBytes(UTF_8));
        }
        JSONObject result = new JSONObject(worker.get(3, SECONDS));
        check("一杯\"牛奶\"".equals(result.getString("overview"))
            && "这杯牛奶有多少毫升？".equals(result.getString("question")), "damaged split answer");
        Map<String,Long> times = milestones(stream.op.recap());
        check(times.get("output") - times.get("headers") >= 2300
            && times.get("completed") - times.get("output") >= 1600, "lost first output timestamp");
    }

    private void liveProgress() throws Exception {
        get("alpha");
        Stream stream = new Stream();
        MealEstimator.Progress receipt = new MealEstimator.Progress() {
            @Override public void received(String output, JSONObject metadata) {
                check(ANSWER.equals(output) && !metadata.has("summary") && !metadata.toString().contains("SUMMARY")
                    && !metadata.toString().contains("PRIVATE"), "reasoning in receipt");
            }
        };
        FutureTask<String> worker = startStream(stream, receipt);
        try (PipedOutputStream sender = stream.sender) {
            stream.pauseAfter("", "streaming");
            stream.pauseAfter("data: {\"type\":\"response.in_progress\",\"response\":{}}\n\n", "processing");
            android.os.SystemClock.offset += 12_000;
            check(stream.op.progress().getLong("idleMs") >= 12_000, "missed quiet connection");
            JSONObject beat = stream.pauseAfter(": keepalive\n\n", "processing");
            check(beat.getLong("idleMs") < 10_000 && beat.getLong("progressIdleMs") >= 12_000,
                "heartbeat must reset only the connection timer");
            JSONObject item = stream.pauseAfter("data: {\"type\":\"response.output_item.added\","
                + "\"item\":{\"type\":\"reasoning\",\"encrypted_content\":\"PRIVATE_CIPHER\"}}\n\n", "reasoning");
            check(item.getLong("progressIdleMs") < 10_000, "reasoning did not refresh progress");
            JSONObject raw = stream.pauseAfter("data: {\"type\":\"response.reasoning_text.delta\","
                + "\"delta\":\"PRIVATE_RAW\"}\n\n", "reasoning");
            check(raw.optString("summary", "").isEmpty(), "raw text used as summary");
            JSONObject part = stream.pauseAfter("data: {\"type\":\"response.reasoning_summary_part.done\","
                + "\"summary_index\":0,\"part\":{\"type\":\"summary_text\",\"text\":\"SUMMARY_ONE\"}}\n\n", "reasoning");
            check("SUMMARY_ONE".equals(part.getString("summary")), "missing standalone summary part");
            String summary = "摘要".repeat(320) + "SUMMARY";
            JSONObject shown = stream.pauseAfter("data: {\"type\":\"response.reasoning_summary_text.delta\","
                + "\"summary_index\":1,\"delta\":" + JSONObject.quote(summary) + "}\n\n", "reasoning");
            check(summary.substring(summary.length() - 600).equals(shown.getString("summary")), "summary tail");
            check(shown.getInt("outputChars") == 0, "summary counted as output");
            JSONObject answer = stream.pauseAfter(DELTA, "generating");
            check(answer.getInt("outputChars") == ANSWER.length(), "incorrect output character count");
            sender.write((COMPLETE + "\n\n").getBytes(UTF_8));
        }
        String result = worker.get(3, SECONDS);
        verifyAnswer(result);
        check(!result.contains("SUMMARY") && !result.contains("PRIVATE"), "reasoning leaked into result");
        check("received".equals(stream.op.progress().getString("stage")), "missing completion");
        JSONObject recap = stream.op.recap();
        check(List.copyOf(milestones(recap).keySet()).equals(List.of("headers", "summary", "output", "completed"))
            && recap.getString("summary").endsWith("SUMMARY"), "missed streamed summary");
        MealEstimator.Operation stalled = new MealEstimator.Operation();
        stalled.enter("streaming");
        long now = android.os.SystemClock.elapsedRealtime();
        check(!stalled.timedOut(now+175000) && stalled.timedOut(now+180001),"wrong stream timeout");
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
        new MealEstimatorTest().photoTransport();
        new MealEstimatorTest().fastUpload();
        new MealEstimatorTest().slowPhotoHeaders();
        stageTimes();
        new MealEstimatorTest().cancellation();
        new MealEstimatorTest().unauthorized();
        new MealEstimatorTest().catalog();
        new MealEstimatorTest().retries();
        new MealEstimatorTest().streaming();
        overviewEnvelope();
        new MealEstimatorTest().instantResponse();
        new MealEstimatorTest().followUpWithoutPhotos();
        slowUpload();
        new MealEstimatorTest().splitQuestion();
        new MealEstimatorTest().summarySupport();
        new MealEstimatorTest().liveProgress();
        check(pending.isEmpty(), "expected requests never made");
        System.out.println("MealEstimator offline regressions passed");
    }
}

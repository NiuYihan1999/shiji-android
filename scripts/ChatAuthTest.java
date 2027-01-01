package cn.shiji.journal;

import android.net.Uri;
import android.os.SystemClock;
import java.io.IOException;
import java.lang.reflect.Field;
import java.net.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONObject;
import static java.nio.charset.StandardCharsets.UTF_8;
import static java.util.concurrent.TimeUnit.SECONDS;

/** Real ChatAuth and IPv4 loopback, synthetic registration, no browser or outbound requests. */
public final class ChatAuthTest {
    private final ChatAuth auth = new ChatAuth(new android.content.Context());
    private final JSONObject account = new JSONObject();
    private final Field record;
    private final Set<String> seen = new HashSet<>();
    private static final AtomicInteger exchanges = new AtomicInteger();
    private FutureTask<String> result;
    private URI redirect;
    private String state, valid;

    private ChatAuthTest() throws Exception {
        record = ChatAuth.class.getDeclaredField("record");
        record.setAccessible(true);
        record.set(auth, account.put("ext_agent_host_id", "urn:uuid:test-host").put("client_id", "oaiapp_test"));
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    private void begin(boolean relink) throws Exception {
        BlockingQueue<Uri> launch = new ArrayBlockingQueue<>(1);
        result = new FutureTask<>(() -> {
            try { auth.login(launch::add, relink, relink); }
            catch (Exception expected) { return expected.getMessage(); }
            throw new AssertionError("login succeeded offline");
        });
        Thread.ofPlatform().daemon().start(result);
        Uri url = launch.poll(4, SECONDS);
        check(url != null && "waiting".equals(auth.loginStage()), "missing browser handoff");
        check("auth.openai.com".equals(url.getHost()) && "/api/accounts/authorize".equals(url.getPath()),
            "wrong authorization endpoint");
        check((relink ? "dynamic_agent_client" : "oaiapp_test").equals(url.getQueryParameter("client_id")),
            "wrong authorization client");
        for (String key : List.of("state", "nonce", "code_challenge")) {
            String value = url.getQueryParameter(key);
            check(value != null && !value.isEmpty() && seen.add(value), "missing or reused " + key);
        }
        redirect = URI.create(url.getQueryParameter("redirect_uri"));
        check(("http://127.0.0.1:" + redirect.getPort() + "/auth/callback").equals(redirect.toString())
            && redirect.getPort() > 0, "wrong redirect");
        state = url.getQueryParameter("state");
        valid = redirect + "?code=dummy&state=" + state;
    }

    private void reject(String input, String reason) {
        check(!auth.acceptLocalReturn(input), "accepted " + reason);
        check("waiting".equals(auth.loginStage()) && !result.isDone() && exchanges.get() == 0,
            "lost pending attempt after " + reason);
    }

    private void http(String query, int status) throws Exception {
        try (Socket s = new Socket("127.0.0.1", redirect.getPort())) {
            s.setSoTimeout(3000);
            String request = "GET /auth/callback?" + query + " HTTP/1.1\r\nHost: " + redirect.getAuthority() + "\r\n\r\n";
            s.getOutputStream().write(request.getBytes(UTF_8));
            String response = new String(s.getInputStream().readAllBytes(), UTF_8);
            check(response.startsWith("HTTP/1.1 " + status + " "), "expected HTTP " + status);
            check(!response.contains(state) && !response.contains("dummy"), "callback echoed private input");
        }
    }

    private void finish(String error, int expected) throws Exception {
        String message = result.get(5, SECONDS);
        check(message != null && message.contains(error), "unexpected login result");
        check(exchanges.getAndSet(0) == expected, "unexpected number of exchange attempts");
        check("idle".equals(auth.loginStage()) && !auth.connected() && record.get(auth) == account
            && auth.hasRegistration(), "offline failure changed registration or left login active");
        check(!auth.acceptLocalReturn(valid), "accepted after completion");
    }

    private void run() throws Exception {
        check(!auth.acceptLocalReturn("http://127.0.0.1:1234/auth/callback?code=dummy&state=none"), "idle callback");
        begin(false);
        auth.cancelLogin();
        check(!auth.acceptLocalReturn(valid), "accepted after cancel");
        finish("已取消", 0);
        String stale = valid, oldState = state;

        // No HTTP connection at all, as when the browser cannot reach the listener.
        begin(false);
        reject(stale, "previous attempt");
        reject(valid.replace(state, oldState), "previous state on current port");
        reject(null, "absent input");
        reject("", "empty input");
        reject(valid + "x".repeat(16384), "oversize input");
        reject(valid + "&orphan", "malformed parameter");
        reject("code=dummy&state=" + state, "bare query");
        reject(valid.replace("http:", "https:"), "wrong scheme");
        reject(valid.replace("127.0.0.1", "localhost"), "wrong host");
        reject(valid.replace("127.0.0.1", "user@127.0.0.1"), "userinfo");
        reject(valid.replace(":" + redirect.getPort() + "/", ":" + (redirect.getPort() % 65535 + 1) + "/"), "wrong port");
        reject(valid.replace("/callback", "/callback/"), "wrong path");
        reject(valid + "#extra", "fragment");
        reject(valid.replace("dummy", "%ZZ"), "malformed escape");
        reject(valid.replace("dummy", ""), "empty code");
        reject(valid.replace("dummy", "%0A"), "non-printable code");
        reject(redirect + "?code=dummy", "missing state");
        reject(redirect + "?error=access_denied&state=" + state, "error");
        reject(valid + "&error=access_denied", "mixed code and error");
        reject(valid + "&code=second", "duplicate code");
        reject(valid + "&%73tate=" + state, "duplicate decoded state");
        reject(valid + "&client_id=other", "wrong client");
        check(auth.acceptLocalReturn(valid), "manual recovery failed");
        check(!auth.acceptLocalReturn(valid), "manual replay");
        finish("已收到浏览器授权", 1);

        begin(true);
        reject(valid, "missing issued client");
        reject(valid + "&client_id=dynamic_agent_client", "placeholder client");
        valid += "&client_id=oaiapp_new";
        check(auth.acceptLocalReturn(valid), "relink failed");
        finish("已收到浏览器授权", 1);

        begin(false);
        http("code=dummy&state=wrong", 400);
        http("code=dummy&state=" + state + "&client_id=other", 400);
        http("code=dummy&state=" + state, 200);
        check(!auth.acceptLocalReturn(valid), "manual replay after HTTP");
        finish("已收到浏览器授权", 1);

        // The browser may have opened a socket without completing its request.
        // Pasting must wake both an idle accept() and an incomplete HTTP read.
        begin(false);
        try (Socket idle = new Socket("127.0.0.1", redirect.getPort())) {
            idle.getOutputStream().write("GET /auth/".getBytes(UTF_8));
            check(auth.acceptLocalReturn(valid + "&scope=openid+profile&client_id=oaiapp_test"),
                "manual recovery with incomplete browser request");
            result.get(2, SECONDS);
            finish("已收到浏览器授权", 1);
        }

        begin(false);
        http("error=access_denied&state=" + state, 200);
        finish("未获得", 0);

        begin(false);
        http("code=dummy&state=wrong", 400);
        SystemClock.offset += 11 * 60_000L;
        check(!auth.acceptLocalReturn(valid), "accepted after timeout");
        finish("超时", 0);
    }

    public static void main(String[] args) throws Exception {
        URL.setURLStreamHandlerFactory(protocol -> new URLStreamHandler() {
            @Override protected URLConnection openConnection(URL url) throws IOException {
                check("https://auth.openai.com/api/accounts/oauth/token".equals(url.toString()), "unexpected endpoint");
                exchanges.incrementAndGet();
                throw new ConnectException("offline fixture");
            }
        });
        new ChatAuthTest().run();
        System.out.println("ChatAuth offline callback tests passed");
    }
}

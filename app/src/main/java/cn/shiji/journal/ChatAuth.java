package cn.shiji.journal;

import android.content.Context;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.*;
import java.math.BigInteger;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.spec.RSAPublicKeySpec;
import java.util.*;
import java.util.function.Consumer;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;

/** One local, encrypted ChatGPT registration. All network methods run off the UI thread. */
public final class ChatAuth {
    private static final String ISSUER = "https://auth.openai.com";
    private static final String AUTHORIZE = ISSUER + "/api/accounts/authorize";
    private static final String TOKEN = ISSUER + "/api/accounts/oauth/token";
    private static final String DISCOVERY = ISSUER + "/.well-known/openid-configuration";
    private static final String JWKS = ISSUER + "/.well-known/jwks.json";
    private static final String RESOURCE = "https://api.openai.com/v1";
    private static final String INITIAL = "dynamic_agent_client";
    private static final String SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
    private static final String PATH = "/auth/callback";
    private static final String KEY = "cn.shiji.journal.chat-auth.v1";
    private static final String DIRECT = "chatgpt.tokens.use.direct";
    private static final String INVOKE = "resource.invoke";
    private static final long CLOCK_SKEW = 5;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final Object stateLock = new Object();
    private final Object networkLock = new Object();
    private final AtomicFile file;
    private JSONObject record;
    private boolean storageBroken;
    private Attempt pending;
    private boolean signingOut;
    private JSONObject cachedKeys;
    private long keysUntil;

    public ChatAuth(Context context) {
        file = new AtomicFile(new File(context.getApplicationContext().getNoBackupFilesDir(), "chatgpt-auth-v1.bin"));
        try {
            record = read();
        } catch (Exception e) {
            record = new JSONObject();
            storageBroken = true;
        }
    }

    public boolean connected() {
        synchronized (stateLock) {
            return !storageBroken && !signingOut && permitted(record.optString("scope", "")) &&
                (!record.optString("refresh_token", "").isEmpty() ||
                 (!record.optString("access_token", "").isEmpty() &&
                   record.optLong("expires_at", 0) > System.currentTimeMillis()));
        }
    }

    boolean hasRegistration() {
        synchronized (stateLock) {
            return !storageBroken && validClient(record.optString("client_id", ""));
        }
    }

    String loginStage() {
        synchronized (stateLock) { return pending == null ? "idle" : pending.stage; }
    }

    public String accessToken() throws Exception {
        return getAccess(null);
    }

    /** A caller may retry one rejected HTTP request once using this method. */
    public String renewAfter401(String rejectedToken) throws Exception {
        if (rejectedToken == null || rejectedToken.isEmpty()) throw failure("ChatGPT 授权不可用，请重新登录。");
        return getAccess(rejectedToken);
    }

    private String getAccess(String rejected) throws Exception {
        try {
            synchronized (networkLock) {
                JSONObject old;
                synchronized (stateLock) {
                    usable();
                    old = record;
                }
                if (!permitted(old.optString("scope", ""))) throw failure("尚未授权 ChatGPT 套餐用量，请在 AI 营养估算中点「使用 ChatGPT 登录」。");
                String access = old.optString("access_token", "");
                if (!access.isEmpty() && old.optLong("expires_at", 0) > System.currentTimeMillis() + 60_000L &&
                        (rejected == null || !equal(access, rejected))) {
                    synchronized (stateLock) { usable(); return access; }
                }
                String refresh = old.optString("refresh_token", "");
                if (refresh.isEmpty()) {
                    if (rejected == null && !access.isEmpty() && old.optLong("expires_at", 0) > System.currentTimeMillis()) {
                        synchronized (stateLock) { usable(); return access; }
                    }
                    throw failure("ChatGPT 登录已过期，请重新登录。");
                }
                JSONObject response;
                try {
                    response = request(TOKEN, form("grant_type", "refresh_token",
                        "client_id", required(old, "client_id"), "refresh_token", refresh, "resource", RESOURCE), false);
                } catch (OAuthError e) {
                    if (Arrays.asList("invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired",
                            "refresh_token_invalidated", "refresh_token_reused").contains(e.code)) {
                        synchronized (stateLock) { clearSession(old); }
                        throw failure("ChatGPT 登录已失效，请重新登录。");
                    }
                    if ("invalid_client".equals(e.code)) {
                        synchronized (stateLock) { resetRegistration(); }
                        throw failure("ChatGPT 客户端注册已失效，请再次登录重新注册食记。");
                    }
                    throw failure("ChatGPT 暂时无法更新登录，请稍后重试（HTTP " + e.status + "）。");
                }
                JSONObject next;
                try {
                    next = credentials(response, old, required(old, "client_id"), null, true);
                    synchronized (stateLock) { commit(next); }
                } catch (Exception e) {
                    // Once the server has returned a replacement, never reuse its
                    // predecessor, even when validation/local storage fails.
                    synchronized (stateLock) { clearSession(old); }
                    try { revoke(required(old, "client_id"), response.optString("refresh_token", "")); }
                    catch (Exception ignored) {}
                    throw failure("ChatGPT 更新后的登录凭证无法安全使用，请重新登录。");
                }
                if (!permitted(next.optString("scope", ""))) throw failure("ChatGPT 套餐用量权限已取消，请重新授权。");
                synchronized (stateLock) { usable(); return required(next, "access_token"); }
            }
        } catch (AuthFailure e) { throw e; }
          catch (Exception e) { throw failure("无法更新 ChatGPT 登录，请检查网络后重试。"); }
    }

    public void login(Consumer<Uri> openSystemBrowser, boolean skipHints, boolean relink) throws Exception {
        final Attempt attempt = new Attempt();
        final JSONObject selected;
        synchronized (stateLock) {
            if (signingOut) throw failure("正在退出 ChatGPT 登录，请稍后再试。");
            if (pending != null) throw failure("已有 ChatGPT 登录正在进行。");
            if (relink && (connected() || !hasRegistration()))
                throw failure("当前登录状态已变化，请返回估算面板重试。");
            try {
                // The user explicitly initiated sign-in. Repair only this app's
                // irrecoverable OAuth file/key, never the meal journal.
                if (storageBroken) resetEncryptedStorage();
                if (record.optString("ext_agent_host_id", "").isEmpty()) {
                    JSONObject next = copy(record);
                    next.put("ext_agent_host_id", "urn:uuid:" + UUID.randomUUID());
                    commit(next);
                }
            } catch (Exception e) { throw failure("无法安全保存 ChatGPT 登录信息。"); }
            // Repair only a registration the user identified as lost. Keep the
            // previous association intact until the new grant is fully validated.
            selected = relink ? new JSONObject().put("ext_agent_host_id", required(record, "ext_agent_host_id")) : record;
            pending = attempt;
        }
        try {
            String selectedClient = selected.optString("client_id", INITIAL);
            // One fresh authorization is allowed for an expired/used authorization code.
            for (int retry = 0; retry < 2; retry++) {
                String verifier = random(), state = random(), nonce = random();
                String challenge = b64(MessageDigest.getInstance("SHA-256").digest(bytes(verifier)));
                Map<String,String> callback;
                String redirect;
                try (ServerSocket listener = new ServerSocket()) {
                    listener.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0));
                    listener.setSoTimeout(1000);
                    int port = listener.getLocalPort();
                    redirect = "http://127.0.0.1:" + port + PATH;
                    synchronized (stateLock) {
                        ensure(attempt);
                        attempt.listener = listener;
                        attempt.redirect = redirect;
                        attempt.state = state;
                        attempt.client = selectedClient;
                        attempt.deadline = android.os.SystemClock.elapsedRealtime() + 10 * 60_000L;
                        attempt.returned = null;
                        attempt.stage = "waiting";
                    }
                    Uri.Builder url = Uri.parse(AUTHORIZE).buildUpon()
                        .appendQueryParameter("client_id", selectedClient)
                        .appendQueryParameter("ext_agent_host_id", required(selected, "ext_agent_host_id"))
                        .appendQueryParameter("response_type", "code")
                        .appendQueryParameter("redirect_uri", redirect)
                        .appendQueryParameter("scope", SCOPE)
                        .appendQueryParameter("resource", RESOURCE)
                        .appendQueryParameter("state", state)
                        .appendQueryParameter("nonce", nonce)
                        .appendQueryParameter("code_challenge_method", "S256")
                        .appendQueryParameter("code_challenge", challenge);
                    if (INITIAL.equals(selectedClient)) url.appendQueryParameter("agent_name_hint", "食记");
                    else {
                        String hint = selected.optString("id_token", "");
                        // After logout let the browser show its account selector.
                        // A recovery attempt also skips all optional account hints.
                        if (!skipHints && !hint.isEmpty()) {
                            url.appendQueryParameter("id_token_hint", hint);
                            String email = selected.optString("email", "");
                            if (!email.isEmpty()) url.appendQueryParameter("login_hint", email);
                        }
                        // A previous successful identity login without direct plan permission
                        // requires an explicit reconsent, not routine repeat consent.
                        if (!selected.optString("id_token", "").isEmpty() && !permitted(selected.optString("scope", "")))
                            url.appendQueryParameter("prompt", "consent");
                    }
                    synchronized (stateLock) { ensure(attempt); }
                    openSystemBrowser.accept(url.build());
                    callback = receive(listener, attempt, port);
                } finally {
                    synchronized (stateLock) {
                        attempt.listener = null;
                        attempt.returned = null;
                        attempt.state = null;
                    }
                }

                if (callback.containsKey("error")) {
                    if ("access_denied".equals(callback.get("error"))) throw failure("未获得 ChatGPT 授权，请返回应用重新授权。");
                    if ("invalid_client".equals(callback.get("error")) && !relink) {
                        synchronized (networkLock) {
                            synchronized (stateLock) { ensure(attempt); resetRegistration(); }
                        }
                        throw failure("ChatGPT 客户端注册已失效，请再次登录重新注册食记。");
                    }
                    String error = callback.get("error");
                    String code = error.matches("[A-Za-z0-9_-]{1,80}") ? "（" + error + "）" : "";
                    throw failure("授权页返回错误" + code + "。请在「登录遇到问题？」中选择浏览器重试。");
                }
                String code = callback.get("code");
                if (code == null || code.isEmpty()) throw failure("未收到有效的 ChatGPT 授权码。");
                String issued = callback.get("client_id");
                if (INITIAL.equals(selectedClient)) {
                    if (!validClient(issued)) throw failure("ChatGPT 客户端注册未完成，请重新登录。");
                    selectedClient = issued;
                } else if (issued != null && !selectedClient.equals(issued)) {
                    throw failure("ChatGPT 客户端与本地注册不匹配。");
                }
                synchronized (networkLock) {
                    synchronized (stateLock) { ensure(attempt); }
                    JSONObject response;
                    try {
                        response = request(TOKEN, form("grant_type", "authorization_code", "client_id", selectedClient,
                            "code", code, "code_verifier", verifier, "redirect_uri", redirect, "resource", RESOURCE), false);
                    } catch (OAuthError e) {
                        if (retry == 0 && "invalid_grant".equals(e.code)) continue;
                        if ("invalid_client".equals(e.code) && !relink) {
                            synchronized (stateLock) { ensure(attempt); resetRegistration(); }
                            throw failure("ChatGPT 客户端注册已失效，请再次登录重新注册食记。");
                        }
                        throw failure("ChatGPT 授权码交换失败，请重新登录（HTTP " + e.status + "）。");
                    }
                    JSONObject next = null;
                    try {
                        attempt.stage = "verifying";
                        next = credentials(response, selected, selectedClient, nonce, false);
                        if (relink && !permitted(next.optString("scope", "")))
                            throw failure("未授予套餐用量权限，已保留原来的食记关联。");
                        synchronized (stateLock) {
                            ensure(attempt);
                            commit(next);
                        }
                    } catch (Exception e) {
                        // A new but unusable session must not be left active remotely.
                        try { revoke(selectedClient, response.optString("refresh_token", "")); }
                        catch (Exception ignored) {}
                        throw e;
                    }
                    if (!permitted(next.optString("scope", ""))) throw failure("已登录 ChatGPT，但尚未授权套餐用量。请再次点「使用 ChatGPT 登录」完成授权。");
                    return;
                }
            }
            throw failure("ChatGPT 授权已过期，请重新登录。");
        } catch (AuthFailure e) { throw e; }
          catch (Exception e) {
            if (attempt.cancelled) throw failure("已取消 ChatGPT 登录。");
            if ("exchanging".equals(attempt.stage))
                throw failure("已收到浏览器授权，但未能连接登录服务换取凭证。请检查网络后重试。");
            throw failure("无法完成 ChatGPT 登录，请检查浏览器及网络连接后重试。");
        } finally {
            synchronized (stateLock) { if (pending == attempt) pending = null; }
        }
    }

    public void cancelLogin() {
        synchronized (stateLock) {
            if (pending == null) return;
            pending.cancelled = true;
            ServerSocket listener = pending.listener;
            if (listener != null) try { listener.close(); } catch (IOException ignored) {}
            if (pending.incoming != null) try { pending.incoming.close(); } catch (IOException ignored) {}
        }
    }

    public void logout() throws Exception {
        synchronized (stateLock) {
            if (signingOut) return;
            signingOut = true;
            cancelLogin();
        }
        boolean unconfirmed = false;
        try {
            synchronized (networkLock) {
                JSONObject old;
                synchronized (stateLock) { old = record; }
                String refresh = old.optString("refresh_token", "");
                String client = old.optString("client_id", "");
                if (!refresh.isEmpty() && validClient(client)) {
                    try { revoke(client, refresh); } catch (Exception ignored) { unconfirmed = true; }
                }
                synchronized (stateLock) {
                    if (storageBroken) resetEncryptedStorage();
                    else commit(withoutTokens(old));
                }
            }
        } catch (Exception e) {
            // Never continue using tokens if removal failed.
            synchronized (stateLock) {
                try { eraseFile(); } catch (Exception ignored) {}
                storageBroken = true;
                record = new JSONObject();
            }
            throw failure("无法安全清除本地 ChatGPT 登录，请清除应用登录数据。");
        } finally {
            synchronized (stateLock) { signingOut = false; }
        }
        if (unconfirmed) throw failure("已退出本地 ChatGPT 登录，但未确认远程撤销；可在 ChatGPT 设置中断开食记。");
    }

    private void revoke(String client, String refresh) throws Exception {
        if (refresh.isEmpty()) return;
        Exception last = null;
        for (int retry = 0; retry < 3; retry++) {
            if (retry > 0) Thread.sleep(500L * retry);
            try {
                JSONObject info = request(DISCOVERY, null, false);
                if (!ISSUER.equals(required(info, "issuer"))) throw failure("ChatGPT 授权配置不匹配。");
                String endpoint = required(info, "revocation_endpoint");
                URL parsed = new URL(endpoint);
                if (!"https".equals(parsed.getProtocol()) || !"auth.openai.com".equals(parsed.getHost()) ||
                    parsed.getUserInfo() != null || parsed.getPort() != -1 || parsed.getRef() != null)
                    throw failure("ChatGPT 授权配置不匹配。");
                request(endpoint, form("token", refresh, "token_type_hint", "refresh_token", "client_id", client), true);
                return;
            } catch (OAuthError e) {
                last = e;
                if (e.status < 500) break;
            } catch (Exception e) { last = e; }
        }
        throw last == null ? failure("无法撤销 ChatGPT 登录。") : last;
    }

    private JSONObject credentials(JSONObject response, JSONObject old, String client, String nonce, boolean refresh) throws Exception {
        String access = required(response, "access_token");
        if (!"Bearer".equalsIgnoreCase(required(response, "token_type"))) throw failure("ChatGPT 返回的授权类型无效。");
        long expires = response.getLong("expires_in");
        if (expires <= 0 || expires > 86400L) throw failure("ChatGPT 返回的有效期无效。");
        String scope = response.has("scope") ? required(response, "scope") : (refresh ? old.optString("scope", "") : "");
        String replacement = response.optString("refresh_token", "");
        if ((refresh || hasScope(scope, "offline_access")) && replacement.isEmpty())
            throw failure("ChatGPT 未返回更新登录所需的凭证，请重新登录。");
        String id = response.optString("id_token", "");
        if (!refresh && id.isEmpty()) throw failure("ChatGPT 未提供可验证的登录身份。");
        JSONObject next = copy(old);
        if (!id.isEmpty()) {
            String expectedNonce = refresh ? old.optString("nonce", "") : nonce;
            JSONObject identity = verifyIdentity(id, access, client, expectedNonce, !refresh);
            String subject = required(identity, "sub");
            String prior = old.optString("subject", "");
            if (!prior.isEmpty() && (!prior.equals(subject) || !client.equals(old.optString("client_id", ""))))
                throw failure("ChatGPT 账号和本地注册不匹配，未切换账号。");
            next.put("issuer", ISSUER);
            next.put("subject", subject);
            next.put("email", identity.optString("email", ""));
            next.put("id_token", id);
            if (refresh && identity.has("auth_time") && old.has("auth_time") &&
                numericDate(identity, "auth_time") != numericDate(old, "auth_time"))
                throw failure("ChatGPT 更新后的登录会话身份不匹配。");
            if (identity.has("auth_time")) next.put("auth_time", numericDate(identity, "auth_time"));
            else if (!refresh) next.remove("auth_time");
            if (!refresh) next.put("nonce", nonce);
        }
        if (replacement.isEmpty()) next.remove("refresh_token"); else next.put("refresh_token", replacement);
        next.put("client_id", client);
        next.put("access_token", access);
        next.put("scope", scope);
        next.put("token_type", "Bearer");
        next.put("expires_at", System.currentTimeMillis() + expires * 1000L);
        if (response.has("earliest_refresh_at")) next.put("earliest_refresh_at", response.get("earliest_refresh_at"));
        else next.remove("earliest_refresh_at");
        return next;
    }

    private JSONObject verifyIdentity(String token, String access, String client, String nonce, boolean requireNonce) throws Exception {
        try {
            String[] parts = token.split("\\.", -1);
            if (parts.length != 3) throw failure("ChatGPT 身份凭证格式无效。");
            JSONObject h = new JSONObject(new String(unb64(parts[0]), StandardCharsets.UTF_8));
            if (!"RS256".equals(required(h, "alg")) || h.has("crit")) throw failure("ChatGPT 身份签名算法无效。");
            String kid = required(h, "kid");
            PublicKey key = signingKey(kid, false);
            if (key == null) key = signingKey(kid, true);
            if (key == null) throw failure("无法验证 ChatGPT 身份签名。");
            Signature signer = Signature.getInstance("SHA256withRSA");
            signer.initVerify(key);
            signer.update(bytes(parts[0] + "." + parts[1]));
            if (!signer.verify(unb64(parts[2]))) throw failure("ChatGPT 身份签名验证失败。");

            JSONObject p = new JSONObject(new String(unb64(parts[1]), StandardCharsets.UTF_8));
            long now = System.currentTimeMillis() / 1000L;
            long issuedAt = numericDate(p, "iat");
            long expiration = numericDate(p, "exp");
            if (!ISSUER.equals(required(p, "iss")) || required(p, "sub").trim().isEmpty() ||
                expiration <= now - CLOCK_SKEW || issuedAt > now + CLOCK_SKEW ||
                expiration <= issuedAt ||
                (p.has("nbf") && numericDate(p, "nbf") > now + CLOCK_SKEW) ||
                (p.has("auth_time") && numericDate(p, "auth_time") > issuedAt + CLOCK_SKEW))
                throw failure("ChatGPT 身份凭证已失效或不匹配。");
            Object aud = p.get("aud");
            boolean audience = false;
            int count = 1;
            if (aud instanceof String) audience = client.equals(aud);
            else if (aud instanceof JSONArray) {
                JSONArray list = (JSONArray) aud;
                count = list.length();
                for (int i = 0; i < count; i++) {
                    if (!(list.get(i) instanceof String)) throw failure("ChatGPT 身份凭证受众格式无效。");
                    if (client.equals(list.get(i))) audience = true;
                }
            }
            if (!audience || (count > 1 && !client.equals(p.optString("azp", ""))) ||
                (p.has("azp") && !client.equals(p.optString("azp", ""))))
                throw failure("ChatGPT 身份凭证不是为本应用签发的。");
            if ((requireNonce || p.has("nonce")) && (nonce == null || nonce.isEmpty() || !equal(nonce, required(p, "nonce"))))
                throw failure("ChatGPT 身份凭证的登录校验未通过。");
            if (p.has("sid") && required(p, "sid").trim().isEmpty()) throw failure("ChatGPT 会话标识无效。");
            if (p.has("at_hash")) {
                byte[] hash = MessageDigest.getInstance("SHA-256").digest(bytes(access));
                if (!equal(b64(Arrays.copyOf(hash, hash.length / 2)), required(p, "at_hash")))
                    throw failure("ChatGPT 登录凭证不匹配。");
            }
            return p;
        } catch (AuthFailure e) { throw e; }
          catch (Exception e) { throw failure("无法安全验证 ChatGPT 登录身份，请重试。"); }
    }

    private PublicKey signingKey(String kid, boolean force) throws Exception {
        if (force || cachedKeys == null || System.currentTimeMillis() >= keysUntil) {
            cachedKeys = request(JWKS, null, false);
            keysUntil = System.currentTimeMillis() + 10 * 60_000L;
        }
        JSONArray keys = cachedKeys.getJSONArray("keys");
        for (int i = 0; i < keys.length(); i++) {
            JSONObject k = keys.getJSONObject(i);
            if (!kid.equals(k.optString("kid", "")) || !"RSA".equals(k.optString("kty", "")) ||
                !"sig".equals(k.optString("use", "sig")) || !"RS256".equals(k.optString("alg", "RS256"))) continue;
            BigInteger n = new BigInteger(1, unb64(required(k, "n")));
            BigInteger e = new BigInteger(1, unb64(required(k, "e")));
            if (n.bitLength() < 2048) throw failure("ChatGPT 身份签名密钥无效。");
            return KeyFactory.getInstance("RSA").generatePublic(new RSAPublicKeySpec(n, e));
        }
        return null;
    }

    // Called only after the user explicitly pastes in the foreground. Never
    // navigate to the supplied URL or send it to the journal's WebView.
    boolean acceptLocalReturn(String fullUrl) {
        if (fullUrl == null || fullUrl.length() > 16384) return false;
        final Attempt a;
        final String prefix;
        final ServerSocket listener;
        final Socket incoming;
        synchronized (stateLock) {
            a = pending;
            if (a == null || a.listener == null || a.cancelled || !"waiting".equals(a.stage)) return false;
            prefix = a.redirect + "?";
            listener = a.listener;
        }
        if (!fullUrl.startsWith(prefix) || fullUrl.indexOf('#') >= 0) return false;
        for (int i = prefix.length(); i < fullUrl.length(); i++) {
            char c = fullUrl.charAt(i);
            if (c <= ' ' || c > '~') return false;
        }
        try {
            Map<String,String> query = parseQuery(fullUrl.substring(prefix.length()));
            synchronized (stateLock) {
                if (a.listener != listener || query.containsKey("error")) return false;
                if (!claimReturn(a, query)) return false;
                incoming = a.incoming;
            }
        } catch (Exception invalid) { return false; }
        // Wake accept(). Only the original worker exchanges and validates the
        // grant, using the same redirect URI, PKCE verifier, nonce and client.
        try { listener.close(); } catch (IOException ignored) {}
        if (incoming != null) try { incoming.close(); } catch (IOException ignored) {}
        return true;
    }

    // Caller holds stateLock. Browser and manual delivery race for one result.
    private boolean claimReturn(Attempt a, Map<String,String> query) {
        if (pending != a || a.cancelled || !"waiting".equals(a.stage) ||
                android.os.SystemClock.elapsedRealtime() >= a.deadline ||
                !equal(a.state, query.get("state"))) return false;
        String code = query.get("code");
        if (query.containsKey("error")) {
            if (code != null || query.get("error").isEmpty()) return false;
        } else {
            if (code == null || code.isEmpty() || !code.matches("[!-~]+")) return false;
            String client = query.get("client_id");
            if (INITIAL.equals(a.client) ? !validClient(client) :
                    client != null && !a.client.equals(client)) return false;
        }
        a.returned = query;
        a.stage = "exchanging";
        return true;
    }

    // Only binds a temporary IPv4 loopback listener, never a public interface.
    private Map<String,String> receive(ServerSocket listener, Attempt a, int port) throws Exception {
        for (;;) {
            synchronized (stateLock) {
                ensure(a);
                if (a.returned != null) return a.returned;
                if (android.os.SystemClock.elapsedRealtime() >= a.deadline) break;
            }
            try (Socket socket = listener.accept()) {
                synchronized (stateLock) {
                    ensure(a);
                    if (a.returned != null) return a.returned;
                    a.incoming = socket;
                }
                socket.setSoTimeout(3000);
                BufferedInputStream in = new BufferedInputStream(socket.getInputStream());
                String line = httpLine(in, 16384);
                String[] first = line.split(" ", -1);
                String host = "";
                int remaining = 32768;
                for (;;) {
                    String header = httpLine(in, Math.min(8192, remaining));
                    remaining -= header.length() + 2;
                    if (header.isEmpty()) break;
                    if (header.regionMatches(true, 0, "Host:", 0, 5)) {
                        if (!host.isEmpty()) throw new IOException();
                        host = header.substring(5).trim();
                    }
                    if (remaining <= 0) throw new IOException();
                }
                if (first.length != 3 || !"GET".equals(first[0]) ||
                        !("127.0.0.1:" + port).equals(host)) {
                    reply(socket, 400, false); continue;
                }
                String target = first[1];
                int q = target.indexOf('?');
                String path = q < 0 ? target : target.substring(0, q);
                if (!PATH.equals(path)) { reply(socket, 404, false); continue; }
                Map<String,String> query;
                try { query = parseQuery(q < 0 ? "" : target.substring(q + 1)); }
                catch (Exception e) { reply(socket, 400, false); continue; }
                boolean accepted;
                synchronized (stateLock) { accepted = claimReturn(a, query); }
                if (!accepted) { reply(socket, 400, false); continue; }
                try { reply(socket, 200, !query.containsKey("error")); } catch (IOException ignored) {}
            } catch (SocketTimeoutException ignored) {
                // Poll cancellation and the monotonic deadline.
            } catch (IOException ignored) {
                synchronized (stateLock) { ensure(a); }
            } finally {
                synchronized (stateLock) { a.incoming = null; }
            }
        }
        throw failure("未收到浏览器返回的授权，本次登录已超时。请重新登录，旧地址已失效。");
    }

    private static String httpLine(InputStream in, int max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (;;) {
            int b = in.read();
            if (b < 0) throw new IOException();
            if (b == '\n') {
                byte[] line = out.toByteArray();
                int n = line.length;
                return new String(line, 0, n > 0 && line[n-1] == '\r' ? n-1 : n, StandardCharsets.US_ASCII);
            }
            if (out.size() >= max) throw new IOException();
            out.write(b);
        }
    }

    private static void reply(Socket socket, int status, boolean ok) throws IOException {
        byte[] page = bytes("<!doctype html><meta charset=utf-8><title>食记 · ChatGPT</title><h2>" +
            (ok ? "已收到授权回调，请返回食记完成登录验证。" : "授权未完成，请返回食记。") +
            "</h2><p><a href=\"shiji-journal://return\">返回食记</a></p>");
        String header = "HTTP/1.1 " + status + (status == 200 ? " OK" : " Error") +
            "\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\n" +
            "Referrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'\r\n" +
            "Connection: close\r\nContent-Length: " + page.length + "\r\n\r\n";
        OutputStream out = socket.getOutputStream();
        out.write(bytes(header));
        out.write(page);
        out.flush();
    }

    private static Map<String,String> parseQuery(String raw) throws Exception {
        Map<String,String> result = new HashMap<>();
        for (String item : raw.split("&", -1)) {
            int split = item.indexOf('=');
            if (split <= 0) throw new IOException();
            String k = URLDecoder.decode(item.substring(0, split), "UTF-8");
            String v = URLDecoder.decode(item.substring(split + 1), "UTF-8");
            if (result.put(k, v) != null) throw new IOException();
        }
        return result;
    }

    private static JSONObject request(String url, String body, boolean emptyOk) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(url).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(15000);
        connection.setUseCaches(false);
        connection.setRequestProperty("Accept", "application/json");
        try {
            if (body != null) {
                byte[] content = bytes(body);
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                connection.setFixedLengthStreamingMode(content.length);
                try (OutputStream out = connection.getOutputStream()) { out.write(content); }
            }
            int status = connection.getResponseCode();
            InputStream stream = status == 200 ? connection.getInputStream() : connection.getErrorStream();
            String data = "";
            if (stream != null) try (InputStream in = stream) { data = new String(readLimited(in), StandardCharsets.UTF_8); }
            if (status != 200) {
                String error = "";
                try {
                    JSONObject parsed = new JSONObject(data);
                    Object e = parsed.opt("error");
                    if (e instanceof String) error = (String) e;
                    else if (e instanceof JSONObject) error = ((JSONObject)e).optString("code", "");
                } catch (Exception ignored) {}
                throw new OAuthError(status, error);
            }
            if (emptyOk && data.trim().isEmpty()) return new JSONObject();
            return new JSONObject(data);
        } finally { connection.disconnect(); }
    }

    private static byte[] readLimited(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        for (int n; (n = in.read(buf)) != -1;) {
            if (out.size() + n > 1_048_576) throw new IOException();
            out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    /** AES-GCM in Android Keystore; AtomicFile prevents partial token rotation. */
    private SecretKey secret() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        java.security.Key existing = store.getKey(KEY, null);
        if (existing instanceof SecretKey) return (SecretKey)existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build());
        return generator.generateKey();
    }

    private JSONObject read() throws Exception {
        byte[] raw;
        try (FileInputStream in = file.openRead()) { raw = readLimited(in); }
        catch (FileNotFoundException e) { return new JSONObject(); }
        if (raw.length < 29 || raw[0] != 1) throw new IOException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, secret(), new GCMParameterSpec(128, Arrays.copyOfRange(raw, 1, 13)));
        cipher.updateAAD(bytes(KEY));
        return new JSONObject(new String(cipher.doFinal(raw, 13, raw.length - 13), StandardCharsets.UTF_8));
    }

    private void commit(JSONObject next) throws Exception {
        FileOutputStream out = null;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, secret());
            cipher.updateAAD(bytes(KEY));
            byte[] iv = cipher.getIV();
            if (iv.length != 12) throw new IOException();
            byte[] encrypted = cipher.doFinal(bytes(next.toString()));
            out = file.startWrite();
            out.write(1);
            out.write(iv);
            out.write(encrypted);
            file.finishWrite(out);
            out = null;
            // AtomicFile reports some underlying filesystem failures only via log.
            // Verify that the replacement actually became the on-disk record.
            try (FileInputStream in = file.openRead()) {
                byte[] saved = readLimited(in);
                if (saved.length != 13 + encrypted.length || saved[0] != 1 ||
                    !MessageDigest.isEqual(iv, Arrays.copyOfRange(saved, 1, 13)) ||
                    !MessageDigest.isEqual(encrypted, Arrays.copyOfRange(saved, 13, saved.length)))
                    throw new IOException();
            }
            record = next;
            storageBroken = false;
        } catch (Exception e) {
            if (out != null) file.failWrite(out);
            // Key invalidation or a local I/O failure must not strand the
            // user in a state where every explicit login can only fail.
            storageBroken = true;
            throw failure("无法安全保存 ChatGPT 登录。");
        }
    }

    // Must be called under stateLock. If a refresh was terminal or rotated,
    // do not permit the previous token set to survive a local write failure.
    private void clearSession(JSONObject previous) {
        try { commit(withoutTokens(previous)); }
        catch (Exception e) {
            try { eraseFile(); record = withoutTokens(previous); storageBroken = true; }
            catch (Exception ignored) { storageBroken = true; record = new JSONObject(); }
        }
    }

    // Explicit login or logout may recover an irrecoverable OAuth storage
    // record without deleting anything else in the app's sandbox.
    private void resetEncryptedStorage() throws Exception {
        String retainedHost = record.optString("ext_agent_host_id", "");
        eraseFile();
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY)) store.deleteEntry(KEY);
        record = new JSONObject();
        storageBroken = false;
        if (!retainedHost.isEmpty()) {
            JSONObject fresh = new JSONObject().put("ext_agent_host_id", retainedHost);
            commit(fresh);
        }
    }

    // The issuer explicitly rejected an issued client. Keep the stable host
    // identity, but allow a future explicit sign-in to register again.
    private void resetRegistration() throws Exception {
        JSONObject next = new JSONObject();
        String host = record.optString("ext_agent_host_id", "");
        if (!host.isEmpty()) next.put("ext_agent_host_id", host);
        try { commit(next); }
        catch (Exception e) {
            try { eraseFile(); record = next; storageBroken = true; }
            catch (Exception ignored) { storageBroken = true; record = new JSONObject(); }
            throw e;
        }
    }

    private void eraseFile() throws IOException {
        file.delete();
        if (file.getBaseFile().exists()) throw new IOException();
    }

    private void usable() throws AuthFailure {
        if (storageBroken) throw failure("本地 ChatGPT 登录无法解密，请在 AI 营养估算中重新登录。");
        if (signingOut) throw failure("正在退出 ChatGPT 登录，请稍后再试。");
    }

    private void ensure(Attempt a) throws AuthFailure {
        usable();
        if (a.cancelled || pending != a) throw failure("已取消 ChatGPT 登录。");
    }

    private static JSONObject withoutTokens(JSONObject old) throws Exception {
        JSONObject result = copy(old);
        for (String key : new String[]{"access_token", "refresh_token", "id_token", "nonce", "auth_time", "expires_at", "earliest_refresh_at", "scope", "token_type"})
            result.remove(key);
        return result;
    }

    private static JSONObject copy(JSONObject o) throws Exception { return new JSONObject(o.toString()); }
    private static long numericDate(JSONObject value, String key) throws Exception {
        Object raw = value.get(key);
        if (!(raw instanceof Number)) throw failure("ChatGPT 身份凭证时间格式无效。");
        double d = ((Number)raw).doubleValue();
        long seconds = ((Number)raw).longValue();
        if (seconds <= 0 || d != (double)seconds) throw failure("ChatGPT 身份凭证时间格式无效。");
        return seconds;
    }
    private static String required(JSONObject o, String key) throws Exception {
        Object v = o.opt(key);
        if (!(v instanceof String) || ((String)v).isEmpty()) throw failure("ChatGPT 返回的登录信息不完整。");
        return (String)v;
    }
    private static boolean permitted(String scope) { return hasScope(scope, DIRECT) && hasScope(scope, INVOKE); }
    private static boolean hasScope(String scope, String expected) {
        return Arrays.asList(scope.trim().split("\\s+")).contains(expected);
    }
    private static boolean validClient(String c) {
        return c != null && c.matches("[A-Za-z0-9._~-]{1,512}") && !INITIAL.equals(c);
    }
    private static boolean equal(String a, String b) {
        return a != null && b != null && MessageDigest.isEqual(bytes(a), bytes(b));
    }
    private static String random() {
        byte[] raw = new byte[32];
        RANDOM.nextBytes(raw);
        return b64(raw);
    }
    private static String b64(byte[] raw) { return Base64.encodeToString(raw, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP); }
    private static byte[] unb64(String raw) { return Base64.decode(raw, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP); }
    private static byte[] bytes(String s) { return s.getBytes(StandardCharsets.UTF_8); }
    private static String form(String... values) throws Exception {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < values.length; i += 2) {
            if (i > 0) b.append('&');
            b.append(URLEncoder.encode(values[i], "UTF-8")).append('=').append(URLEncoder.encode(values[i+1], "UTF-8"));
        }
        return b.toString();
    }
    private static AuthFailure failure(String message) { return new AuthFailure(message); }
    private static final class AuthFailure extends Exception {
        AuthFailure(String message) { super(message); }
    }
    private static final class OAuthError extends Exception {
        final int status;
        final String code;
        OAuthError(int status, String code) { super("OAuth HTTP " + status); this.status = status; this.code = code; }
    }
    private static final class Attempt {
        volatile boolean cancelled;
        volatile String stage = "preparing";
        String redirect, state, client;
        long deadline;
        Map<String,String> returned;
        ServerSocket listener;
        Socket incoming;
    }
}

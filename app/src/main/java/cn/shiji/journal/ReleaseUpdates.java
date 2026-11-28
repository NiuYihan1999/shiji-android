package cn.shiji.journal;

import android.app.DownloadManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/** Reads only this app's public, stable GitHub releases. Downloads require a second, explicit action. */
final class ReleaseUpdates {
    static final String REPOSITORY = "NiuYihan1999/shiji-android";
    private static final String LATEST = "https://api.github.com/repos/" + REPOSITORY + "/releases/latest";
    private static final String ASSET_BASE = "https://github.com/" + REPOSITORY + "/releases/download/";
    private static final Pattern VERSION = Pattern.compile("(?:0|[1-9][0-9]{0,8})(?:\\.(?:0|[1-9][0-9]{0,8})){2}");
    private static final int MAX_RESPONSE = 1024 * 1024;
    interface Listener {
        void result(JSONObject message);
        void showDownloads();
        void openDownloadInBrowser(Uri url);
    }
    private final Context context;
    private final Listener listener;
    private final SharedPreferences prefs;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final String installed;
    private boolean checking, wantsManual, closed;
    private Asset available;

    static final class Asset {
        final String version, tag, name, url;
        Asset(String version) {
            this.version = version;
            tag = "v" + version;
            name = "Shiji-" + version + ".apk";
            url = ASSET_BASE + tag + "/" + name;
        }
    }
    ReleaseUpdates(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
        prefs = this.context.getSharedPreferences("stable-releases", Context.MODE_PRIVATE);
        try { installed = this.context.getPackageManager().getPackageInfo(this.context.getPackageName(), 0).versionName; }
        catch (android.content.pm.PackageManager.NameNotFoundException e) { throw new IllegalStateException(e); }
    }

    static int compareVersions(String a, String b) {
        if (!VERSION.matcher(a).matches() || !VERSION.matcher(b).matches())
            throw new IllegalArgumentException("版本号无效。");
        String[] av = a.split("\\."), bv = b.split("\\.");
        for (int i = 0; i < av.length; ++i) {
            int result = Integer.compare(Integer.parseInt(av[i]), Integer.parseInt(bv[i]));
            if (result != 0) return result;
        }
        return 0;
    }

    static Asset parseRelease(JSONObject json) {
        String tag = json.optString("tag_name", "");
        if (json.optBoolean("draft", true) || json.optBoolean("prerelease", true)
                || !tag.startsWith("v") || !VERSION.matcher(tag.substring(1)).matches())
            throw new IllegalArgumentException("GitHub 暂无可安装的正式版本。");
        Asset desired = new Asset(tag.substring(1));
        JSONArray assets = json.optJSONArray("assets");
        for (int i = 0; assets != null && i < assets.length(); i++) {
            JSONObject asset = assets.optJSONObject(i);
            if (asset != null && desired.name.equals(asset.optString("name"))
                    && desired.url.equals(asset.optString("browser_download_url"))
                    && "uploaded".equals(asset.optString("state")) && asset.optLong("size", 0) > 0)
                return desired;
        }
        throw new IllegalArgumentException("该版本的 APK 暂未发布，请稍后再试。");
    }

    synchronized String summary() {
        return prefs.getString("installedAtCheck","").equals(installed)
            ? prefs.getString("status", "当前版本 " + installed) : "当前版本 " + installed;
    }
    synchronized void check(boolean manual) {
        if (closed) return;
        if (checking) { wantsManual |= manual; return; }
        String date = LocalDate.now().toString();
        if (!manual && date.equals(prefs.getString("lastAttempt", ""))) return;
        checking = true;
        wantsManual = manual;
        prefs.edit().putString("lastAttempt",date).apply();
        worker.execute(() -> {
            Asset result = null;
            String error = null;
            try { result = fetch(); }
            catch (IllegalArgumentException e) { error = e.getMessage(); }
            catch (Exception ignored) { error = "未能连接 GitHub，请检查网络后重试。"; }
            finish(result, error);
        });
    }

    private Asset fetch() throws Exception {
        HttpURLConnection connection = (HttpURLConnection)new URL(LATEST).openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(15000);
            connection.setRequestProperty("Accept","application/vnd.github+json");
            connection.setRequestProperty("User-Agent","Shiji-Android/" + installed);
            String etag = prefs.getString("etag", "");
            if (!etag.isEmpty()) connection.setRequestProperty("If-None-Match", etag);
            int code = connection.getResponseCode();
            if (code == 304) return parseRelease(new JSONObject(prefs.getString("release", "{}")));
            if (code == 404) throw new IllegalArgumentException("GitHub 暂无公开的正式版本，请稍后再试。");
            if (code == 403 || code == 429) throw new IllegalArgumentException("GitHub 暂时限制查询次数，请稍后再试。");
            if (code != 200) throw new java.io.IOException();
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream in = connection.getInputStream()) {
                byte[] buffer = new byte[8192];
                for (int n; (n=in.read(buffer)) != -1;) {
                    if (bytes.size() + n > MAX_RESPONSE) throw new java.io.IOException();
                    bytes.write(buffer,0,n);
                }
            }
            String body = new String(bytes.toByteArray(), StandardCharsets.UTF_8);
            Asset release = parseRelease(new JSONObject(body));
            prefs.edit().putString("release", body).putString("etag", connection.getHeaderField("ETag")).apply();
            return release;
        } finally { connection.disconnect(); }
    }

    private synchronized void finish(Asset result, String error) {
        if (closed) return;
        boolean manual = wantsManual;
        checking = false;
        wantsManual = false;
        available = result != null && compareVersions(result.version, installed) > 0 ? result : null;
        String kind = error != null ? "error" : available != null ? "available" : "current";
        String status = error != null ? error : available != null ? "可更新至 " + available.version : "已是最新版本";
        prefs.edit().putString("status", "当前版本 " + installed + " · " + status).putString("installedAtCheck",installed).apply();
        emit(kind, status, manual, available);
    }
    private void emit(String kind, String status, boolean manual, Asset asset) {
        JSONObject msg = new JSONObject();
        try {
            msg.put("type",kind).put("message",status).put("installed",installed).put("manual",manual);
            if (asset != null) msg.put("version",asset.version).put("tag",asset.tag);
        } catch (org.json.JSONException impossible) { throw new IllegalStateException(impossible); }
        listener.result(msg);
    }

    private int downloadStatus(DownloadManager manager, long id) {
        if (id < 0) return -1;
        try (Cursor c = manager.query(new DownloadManager.Query().setFilterById(id))) {
            if (c == null || !c.moveToFirst()) return -1;
            return c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
        }
    }
    synchronized void download(String tag) {
        if (closed || available == null || !available.tag.equals(tag)) return;
        Asset asset = available;
        if (Build.VERSION.SDK_INT < 29) {
            listener.openDownloadInBrowser(Uri.parse(asset.url));
            return;
        }
        DownloadManager manager = (DownloadManager)context.getSystemService(Context.DOWNLOAD_SERVICE);
        try {
            String filename = asset.name;
            if (asset.tag.equals(prefs.getString("downloadTag",""))) {
                long id = prefs.getLong("downloadId",-1);
                int status = downloadStatus(manager,id);
                if (status == DownloadManager.STATUS_PENDING || status == DownloadManager.STATUS_RUNNING
                        || status == DownloadManager.STATUS_PAUSED) {
                    emit("download", "正在系统「下载」中下载 " + asset.version, true, asset);
                    return;
                }
                if (status == DownloadManager.STATUS_SUCCESSFUL) {
                    try (android.os.ParcelFileDescriptor file = manager.openDownloadedFile(id)) {
                        if (file != null) { listener.showDownloads(); return; }
                    } catch (java.io.IOException ignored) { }
                }
                // The earlier file may have been moved or may be an incomplete failed download.
                filename = "Shiji-" + asset.version + "-" + System.currentTimeMillis() + ".apk";
            }
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(asset.url))
                .setMimeType("application/vnd.android.package-archive")
                .setTitle("食记 " + asset.version)
                .setDescription("下载完成后，点按安装包更新食记。")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
            long id = manager.enqueue(request);
            prefs.edit().putString("downloadTag",asset.tag).putLong("downloadId",id).apply();
            emit("download","已交给系统下载。完成后在「下载」中打开 APK 安装。", true, asset);
        } catch (RuntimeException failure) {
            listener.openDownloadInBrowser(Uri.parse(asset.url));
        }
    }
    synchronized void close() { closed = true; worker.shutdownNow(); }
}

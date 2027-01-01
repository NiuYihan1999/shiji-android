package cn.shiji.journal;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.UiModeManager;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.Configuration;
import android.content.res.Resources;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/** All journal pages are a single, packaged, fixed-origin document. */
public final class MainActivity extends Activity {
    private static final String JOURNAL_URL = "https://appassets.androidplatform.net/assets/index.html";
    private static final String PLAN_PHOTOS_URL = "https://appassets.androidplatform.net/assets/plans/";
    private SharedPreferences appearance;
    private boolean dark;
    private FrameLayout root;
    private LinearLayout reopenPanel;
    private WebView web;
    private JournalFiles files;
    private ReleaseUpdates updates;
    private OriginalPhotos photos;
    private BackupNative backup;
    private BackupBridgeTransfer backupTransfer;
    private volatile long backupPageGeneration;
    private ConnectivityManager backupConnectivity;
    private ConnectivityManager.NetworkCallback backupNetworkCallback;
    private PhotoViewer photoViewer;
    private ChatAuth auth;
    private MealEstimator estimator;
    private EstimateSessions estimates;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ExecutorService catalogWorker = Executors.newSingleThreadExecutor();
    private final Object operationLock = new Object();
    private Operation active;
    private Operation catalog;
    private volatile boolean closing;
    private volatile boolean focused;
    private volatile long networkCheckDue;
    private String estimateNetwork = "unknown";
    private volatile boolean trustedPage;
    private boolean retriedRenderer;
    private boolean openEstimateOnPageReady;
    private final BroadcastReceiver clockChanges = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { notifyClockChange(); }
    };
    private final BroadcastReceiver estimateChanges = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (!intent.getBooleanExtra("previewOnly",false)) notifyEstimateChange();
            else if (!closing && trustedPage && web != null && focused)
                web.evaluateJavascript("window.ShijiAI && window.ShijiAI.sessionChanged(true)", null);
        }
    };

    private static final class Operation {
        final String id, type;
        final MealEstimator.Operation lookup;
        volatile boolean cancelled;
        Future<?> future;
        Operation(String id, String type) {
            this.id = id;
            this.type = type;
            this.lookup = "models".equals(type) ? new MealEstimator.Operation() : null;
        }
    }

    @Override
    protected void onCreate(Bundle state) {
        appearance = getSharedPreferences("appearance", MODE_PRIVATE);
        dark = useDarkPalette();
        setTheme(dark ? R.style.JournalDark : R.style.JournalLight);
        super.onCreate(state);
        estimates = EstimateSessions.get(getApplicationContext());
        auth = estimates.auth;
        photos = estimates.photos;
        photoViewer = new PhotoViewer(this, photos);
        estimator = estimates.engine;
        files = new JournalFiles(this, estimates, state);
        backup = new BackupNative(this);
        openEstimateOnPageReady = getIntent() != null && getIntent().getBooleanExtra("openEstimate",false);
        updates = new ReleaseUpdates(this, new ReleaseUpdates.Listener() {
            public void result(JSONObject message) {
                runOnUiThread(() -> {
                    if (!closing && trustedPage && web != null)
                        web.evaluateJavascript("window.ShijiUpdates && window.ShijiUpdates.receive(JSON.parse("
                                + quote(message.toString()) + "))", null);
                });
            }
            public void showDownloads() {
                runOnUiThread(() -> {
                    if (closing || !trustedPage) return;
                    try { startActivity(new Intent(android.app.DownloadManager.ACTION_VIEW_DOWNLOADS)); }
                    catch (android.content.ActivityNotFoundException ignored) {
                        android.widget.Toast.makeText(MainActivity.this,"安装包已就绪，请在系统「下载」中打开。", android.widget.Toast.LENGTH_LONG).show();
                    }
                });
            }
            public void openDownloadInBrowser(Uri url) {
                runOnUiThread(() -> { if (!closing && trustedPage) openExternal(url); });
            }
        });
        root = new FrameLayout(this);
        setContentView(root);
        applyAppearance(true);
        fitSystemBars(root);
        IntentFilter clockFilter = new IntentFilter(Intent.ACTION_TIMEZONE_CHANGED);
        clockFilter.addAction(Intent.ACTION_TIME_CHANGED);
        clockFilter.addAction(Intent.ACTION_DATE_CHANGED);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(clockChanges, clockFilter, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(clockChanges, clockFilter);
        IntentFilter estimateFilter = new IntentFilter(EstimateSessions.ACTION_CHANGED);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(estimateChanges, estimateFilter, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(estimateChanges, estimateFilter);
        openJournal();
    }

    @Override protected void onResume() {
        super.onResume();
        networkCheckDue = 0;
        syncAppearance();
        notifyClockChange();
        notifyEstimateChange();
        notifyBackupResume();
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        focused = hasFocus;
    }

    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        syncAppearance();
    }

    private boolean systemDark() {
        // A pinned Android 12+ application theme can mask the device setting.
        // Once released, onConfigurationChanged re-syncs from the activity,
        // including any automatic or scheduled change made while pinned.
        Resources resources = Build.VERSION.SDK_INT >= 31 && !"system".equals(appearanceMode())
                ? Resources.getSystem() : getResources();
        return (resources.getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
    }

    private void updateLaunchTheme(String mode) {
        // Only a user preference change writes to Android. Configuration and
        // foreground callbacks only read it, so they cannot trigger a loop.
        if (Build.VERSION.SDK_INT < 31) return;
        UiModeManager manager = getSystemService(UiModeManager.class);
        if (manager == null) return;
        int value = "dark".equals(mode) ? UiModeManager.MODE_NIGHT_YES
                : "light".equals(mode) ? UiModeManager.MODE_NIGHT_NO : UiModeManager.MODE_NIGHT_AUTO;
        try {
            manager.setApplicationNightMode(value);
        } catch (RuntimeException unavailable) {
            // The journal preference still works on devices without this service.
        }
    }

    private String appearanceMode() {
        String mode = appearance.getString("mode", "system");
        return "dark".equals(mode) || "light".equals(mode) ? mode : "system";
    }

    private boolean useDarkPalette() {
        String mode = appearanceMode();
        return "system".equals(mode) ? systemDark() : "dark".equals(mode);
    }

    private int backgroundColor() {
        return getColor(dark ? R.color.journal_dark : R.color.journal_light);
    }

    private void syncAppearance() {
        if (closing || root == null) return;
        applyAppearance(false);
        if (trustedPage && web != null)
            web.evaluateJavascript("window.ShijiTheme && window.ShijiTheme.sync()", null);
    }

    private void applyAppearance(boolean initial) {
        boolean previous = dark;
        dark = useDarkPalette();
        Window window = getWindow();
        if (initial || previous != dark) {
            setTheme(dark ? R.style.JournalDark : R.style.JournalLight);
            int color = backgroundColor();
            window.setBackgroundDrawableResource(dark ? R.color.journal_dark : R.color.journal_light);
            root.setBackgroundColor(color);
            if (web != null) web.setBackgroundColor(color);
            if (backup != null) backup.refreshSetupAppearance();
            if (reopenPanel != null) {
                root.removeView(reopenPanel);
                showReopen();
            }
            // Android 15 draws the bars over the root's inset padding.
            if (Build.VERSION.SDK_INT < 35) {
                window.setStatusBarColor(color);
                window.setNavigationBarColor(color);
            }
        }
        if (Build.VERSION.SDK_INT >= 30) {
            int icons = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) controller.setSystemBarsAppearance(dark ? 0 : icons, icons);
        } else {
            int icons = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | (dark ? 0 : icons));
        }
    }

    @Override protected void onStart() {
        super.onStart();
        backupConnectivity=getSystemService(ConnectivityManager.class);
        if(backupConnectivity==null || backupNetworkCallback!=null)return;
        ConnectivityManager.NetworkCallback callback=new ConnectivityManager.NetworkCallback(){
            @Override public void onLost(Network network) { networkCheckDue = 0; }
            @Override public void onAvailable(Network network) {
                networkCheckDue = 0;
                // Registration belongs only to the visible Activity. Ignore
                // callbacks already queued when its onStop has run.
                runOnUiThread(()->{if(backupNetworkCallback==this)notifyBackupResume();});
            }
        };
        backupNetworkCallback=callback;
        try{backupConnectivity.registerDefaultNetworkCallback(callback);}
        catch(RuntimeException unavailable){backupNetworkCallback=null;}
    }

    @Override protected void onStop() {
        if(backupNetworkCallback!=null && backupConnectivity!=null){
            ConnectivityManager.NetworkCallback callback=backupNetworkCallback;
            backupNetworkCallback=null;
            try{backupConnectivity.unregisterNetworkCallback(callback);}
            catch(RuntimeException ignored){}
        }
        backupConnectivity=null;
        super.onStop();
    }

    private void notifyBackupResume() {
        if (!closing && trustedPage && web != null)
            web.evaluateJavascript("window.dispatchEvent(new Event('shiji-backup-resume'))", null);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getBooleanExtra("openEstimate",false)) {
            openEstimateOnPageReady = true;
            showEstimateFromNotification();
        }
    }

    private void notifyEstimateChange() {
        if (!closing && trustedPage && web != null)
            web.evaluateJavascript("window.ShijiAI && window.ShijiAI.sessionChanged()", null);
    }

    private void showEstimateFromNotification() {
        if (!openEstimateOnPageReady || closing || !trustedPage || web == null) return;
        web.evaluateJavascript("(function(){if(!window.ShijiAI||typeof App==='undefined'||!App.state)return false;"
                + "ShijiAI.open();return true;})()", result -> {
            if ("true".equals(result)) openEstimateOnPageReady = false;
        });
    }

    private void requestEstimateNotifications() {
        if (Build.VERSION.SDK_INT < 33 || closing ||
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        SharedPreferences prefs = getSharedPreferences("estimate-notification", MODE_PRIVATE);
        if (prefs.getBoolean("asked",false)) return;
        prefs.edit().putBoolean("asked",true).apply();
        // Starting a foreground service does not require this permission. It is
        // requested solely so the user can receive the ongoing/result notices.
        requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 7312);
    }

    private void notifyClockChange() {
        if (!closing && trustedPage && web != null)
            web.evaluateJavascript("window.dispatchEvent(new Event('shiji-clock-change'))", null);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void openJournal() {
        if (closing) return;
        web = new WebView(this);
        if (retriedRenderer) web.setLayerType(View.LAYER_TYPE_SOFTWARE, null);
        web.setBackgroundColor(backgroundColor());
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        WebView.setWebContentsDebuggingEnabled(false);
        WebSettings options = web.getSettings();
        // Authored CSS owns both palettes. Never invert photos or charts.
        if (Build.VERSION.SDK_INT >= 33) options.setAlgorithmicDarkeningAllowed(false);
        else if (Build.VERSION.SDK_INT >= 29) options.setForceDark(WebSettings.FORCE_DARK_OFF);
        options.setJavaScriptEnabled(true);
        options.setDomStorageEnabled(true);
        options.setAllowFileAccess(false);
        options.setAllowContentAccess(true); // document picker and private camera URI
        options.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        options.setJavaScriptCanOpenWindowsAutomatically(false);
        options.setSupportMultipleWindows(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new JournalClient());
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                       FileChooserParams params) {
                if (view != web || !trustedPage || closing) { callback.onReceiveValue(null); return true; }
                return files.choose(params, callback);
            }
        });
        final WebView owner=web;
        backupTransfer=new BackupBridgeTransfer(owner,
                () -> trustedPage && !closing && owner==web,
                (op,raw,reply)->dispatchBackup(owner,op,raw,reply));
        web.addJavascriptInterface(new Bridge(web,backupTransfer), "ShijiNative");
        web.addJavascriptInterface(new AppearanceBridge(owner), "ShijiAppearance");
        web.loadUrl(JOURNAL_URL);
    }

    private void fitSystemBars(FrameLayout root) {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= 30) window.setDecorFitsSystemWindows(false);
        if (Build.VERSION.SDK_INT >= 29) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            int left, top, right, bottom;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                left = safe.left;
                top = safe.top;
                right = safe.right;
                bottom = safe.bottom;
            } else {
                left = insets.getSystemWindowInsetLeft();
                top = insets.getSystemWindowInsetTop();
                right = insets.getSystemWindowInsetRight();
                bottom = insets.getSystemWindowInsetBottom();
                if (Build.VERSION.SDK_INT >= 28 && insets.getDisplayCutout() != null) {
                    android.view.DisplayCutout cutout = insets.getDisplayCutout();
                    left = Math.max(left, cutout.getSafeInsetLeft());
                    top = Math.max(top, cutout.getSafeInsetTop());
                    right = Math.max(right, cutout.getSafeInsetRight());
                    bottom = Math.max(bottom, cutout.getSafeInsetBottom());
                }
            }
            view.setPadding(left, top, right, bottom);
            // The WebView is already inside this rectangle. Forward the remaining
            // insets, including zero on keyboard dismissal, to its visual viewport.
            if (Build.VERSION.SDK_INT >= 29) return insets.inset(left, top, right, bottom);
            WindowInsets remaining = insets.replaceSystemWindowInsets(0, 0, 0, 0).consumeStableInsets();
            return Build.VERSION.SDK_INT >= 28 ? remaining.consumeDisplayCutout() : remaining;
        });
        root.requestApplyInsets();
    }

    private static boolean isJournal(Uri uri) {
        return uri != null && JOURNAL_URL.equals(uri.buildUpon().fragment(null).build().toString());
    }

    private final class JournalClient extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !isJournal(request.getUrl());
        }
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if ("GET".equals(request.getMethod()) && isJournal(request.getUrl())) {
                try {
                    return new WebResourceResponse("text/html", "UTF-8", 200, "OK",
                        Collections.singletonMap("Cache-Control", "no-store"), getAssets().open("index.html"));
                } catch (IOException ignored) { }
            }
            if ("GET".equals(request.getMethod()) && !request.isForMainFrame()) {
                String url = request.getUrl().toString();
                if (url.startsWith(PLAN_PHOTOS_URL)) {
                    String name = url.substring(PLAN_PHOTOS_URL.length());
                    if (name.matches("[a-z][a-z0-9_-]{0,39}\\.webp")) {
                        try {
                            return new WebResourceResponse("image/webp", null, getAssets().open("plans/" + name));
                        } catch (IOException ignored) { }
                    }
                }
                WebResourceResponse photo = photos.serve(request.getUrl());
                if (photo != null) return photo;
            }
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
        }
        @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            if (view != web || closing) return;
            backupPageGeneration++;
            if (backupTransfer != null) backupTransfer.reset();
            if (trustedPage && backup != null) backup.rendererGone();
            trustedPage = isJournal(Uri.parse(url));
            if (!trustedPage) view.stopLoading();
        }

        @Override public void onPageFinished(WebView view, String url) {
            if (view != web || closing || !trustedPage) return;
            syncAppearance();
            notifyEstimateChange();
            showEstimateFromNotification();
        }

        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view != web || closing) return true;
            trustedPage = false;
            backupPageGeneration++;
            if (backupTransfer != null) backupTransfer.close();
            web = null;
            cancelActive(null);
            photoViewer.dismiss();
            files.releaseRenderer();
            backup.rendererGone();
            root.removeView(view);
            view.destroy();
            // The Android service and committed AI session survive this renderer.
            if (!retriedRenderer) {
                retriedRenderer = true;
                root.post(MainActivity.this::openJournal);
            } else {
                showReopen();
            }
            return true;
        }
    }

    private void showReopen() {
        LinearLayout panel = new LinearLayout(this);
        reopenPanel = panel;
        panel.setGravity(Gravity.CENTER);
        panel.setOrientation(LinearLayout.VERTICAL);
        int pad = Math.round(24 * getResources().getDisplayMetrics().density);
        panel.setPadding(pad, pad, pad, pad);
        TextView message = new TextView(this);
        message.setGravity(Gravity.CENTER);
        message.setText("系统网页组件已停止。重新打开食记即可读取已保存的记录。");
        Button retry = new Button(this);
        retry.setText("重新打开食记");
        retry.setOnClickListener(v -> { root.removeView(panel); reopenPanel = null; openJournal(); });
        panel.addView(message);
        panel.addView(retry);
        root.addView(panel, new FrameLayout.LayoutParams(-1, -1));
    }

    private final class AppearanceBridge {
        private final WebView owner;
        AppearanceBridge(WebView owner) { this.owner = owner; }
        private boolean active() { return trustedPage && !closing && owner == web; }
        @JavascriptInterface public String getMode() { return active() ? appearanceMode() : "system"; }
        @JavascriptInterface public boolean isSystemDark() { return active() && systemDark(); }
        @JavascriptInterface public boolean setMode(String mode) {
            if (!active() || !("system".equals(mode) || "light".equals(mode) || "dark".equals(mode)))
                return false;
            if (mode.equals(appearanceMode())) return true;
            // apply() updates in-memory reads before the synchronous JS call returns.
            appearance.edit().putString("mode", mode).apply();
            runOnUiThread(() -> {
                if (!mode.equals(appearanceMode())) return;
                updateLaunchTheme(mode);
                if (active()) syncAppearance();
            });
            return true;
        }
    }

    private final class Bridge {
        private final WebView owner;
        private final BackupBridgeTransfer transfer;
        Bridge(WebView owner,BackupBridgeTransfer transfer) { this.owner=owner;this.transfer=transfer; }
        @JavascriptInterface public void backupRequest(String id, String operation, String arguments) {
            if (!validRequest(id) || owner != web || backup == null) return;
            transfer.single(id,operation,arguments);
        }
        @JavascriptInterface public boolean backupRequestChunk(String id,String operation,int offset,int total,String piece) {
            return validRequest(id) && owner==web && backup!=null &&
                    transfer.chunk(id,operation,offset,total,piece);
        }
        @JavascriptInterface public void backupCancelTransfer(String id) {
            if(validRequest(id) && owner==web) transfer.cancel(id);
        }
        @JavascriptInterface public boolean isConnected() { return trustedPage && !closing && auth.connected(); }
        @JavascriptInterface public String deviceTimeZone() { return TimeZone.getDefault().getID(); }
        @JavascriptInterface public void journalReady() {
            runOnUiThread(() -> { if (trustedPage && !closing) {
                notifyEstimateChange();
                showEstimateFromNotification();
            } });
        }
        @JavascriptInterface public void login(String id) { submit(id, "login", null); }
        @JavascriptInterface public void loginWithBrowser(String id) { submit(id, "login", "browser"); }
        @JavascriptInterface public void relink(String id) { submit(id, "login", "relink"); }
        @JavascriptInterface public boolean hasRegistration() {
            return trustedPage && !closing && auth.hasRegistration();
        }
        @JavascriptInterface public String loginStage() {
            return trustedPage && !closing ? auth.loginStage() : "idle";
        }
        @JavascriptInterface public String pasteLoginReturn(String id) {
            if (owner != web || !validRequest(id) || !focused) return "unavailable";
            synchronized (operationLock) {
                if (active == null || active.cancelled || !active.id.equals(id) ||
                        !"login".equals(active.type) || !"waiting".equals(auth.loginStage())) return "inactive";
            }
            // Explicit paste only. Never coerce a URI, expose clipboard content
            // to JavaScript, or clear unrelated text.
            ClipboardManager clipboard = getSystemService(ClipboardManager.class);
            String address;
            try { address = plainClip(clipboard); }
            catch (RuntimeException denied) { return "unavailable"; }
            if (address == null) return "unavailable";
            if (!auth.acceptLocalReturn(address)) return "invalid";
            try {
                if (address.equals(plainClip(clipboard))) {
                    if (Build.VERSION.SDK_INT >= 28) clipboard.clearPrimaryClip();
                    else clipboard.setPrimaryClip(ClipData.newPlainText("", ""));
                }
            } catch (RuntimeException ignored) { /* No effect on the accepted grant. */ }
            return "accepted";
        }
        @JavascriptInterface public void logout(String id) { submit(id, "logout", null); }
        @JavascriptInterface public boolean hasPhotoTransport() {
            return owner == web && EstimateService.hasPhotoTransport();
        }
        @JavascriptInterface public String estimateState() {
            return estimateCall(() -> estimates.snapshot());
        }
        @JavascriptInterface public String estimateProgress(String id) {
            if (owner != web || !validRequest(id)) return "null";
            return estimateCall(() -> {
                JSONObject p = estimates.progress(id);
                if (p == null) return "null";
                long now = android.os.SystemClock.elapsedRealtime();
                if (now >= networkCheckDue) {
                    networkCheckDue = now + 10_000L;
                    estimateNetwork = currentNetwork();
                }
                return p.put("network",estimateNetwork).toString();
            });
        }
        @JavascriptInterface public String estimateDraft(String id, String request) {
            return estimateCall(() -> jsonSession(estimates.draft(id,request)));
        }
        @JavascriptInterface public String estimate(String id, String request) {
            return startEstimate(id,request,false);
        }
        @JavascriptInterface public String estimateRetry(String id, String request) {
            return startEstimate(id,request,true);
        }
        @JavascriptInterface public String estimateCancel(String id) {
            return estimateCall(() -> jsonSession(estimates.cancel(id)));
        }
        @JavascriptInterface public String estimateAck(String id) {
            return estimateCall(() -> jsonSession(estimates.acknowledge(id)));
        }
        @JavascriptInterface public String estimateClear(String id,String request) {
            return estimateCall(() -> jsonSession(estimates.clear(id,request)));
        }
        @JavascriptInterface public String estimateRestore(String id,String token) {
            return estimateCall(() -> jsonSession(estimates.restoreClear(id,token)));
        }
        @JavascriptInterface public String estimateFinalizeClear(String id,String token) {
            return estimateCall(() -> jsonSession(estimates.finalizeClear(id,token)));
        }
        @JavascriptInterface public void models(String id, boolean refresh) { loadModels(id, refresh); }
        @JavascriptInterface public void pickPhotos(String id, boolean camera, String sessionId) {
            if (!validRequest(id)) return;
            runOnUiThread(() -> {
                if (!trustedPage || closing) return;
                files.pickPhotos(camera, sessionId, result -> {
                    if (result.has("error")) deliver(id, false, result.optString("error"));
                    else deliver(id, true, result);
                });
            });
        }
        @JavascriptInterface public void releasePhotos(String ids) {
            if (trustedPage && !closing && ids != null) estimates.releasePhotos(ids);
        }
        @JavascriptInterface public void viewPhotos(String ids, String selectedId) {
            if (!trustedPage || closing || ids == null || selectedId == null) return;
            runOnUiThread(() -> {
                if (trustedPage && !closing) photoViewer.show(ids, selectedId);
            });
        }
        @JavascriptInterface public void cancel(String id) { cancelActive(id); }
        @JavascriptInterface public void saveFile(String name, String mime, String base64) {
            if (trustedPage && !closing) files.save(name, mime, base64);
        }
        @JavascriptInterface public String updateStatus() { return trustedPage && !closing ? updates.summary() : ""; }
        @JavascriptInterface public void checkForUpdates(boolean manual) { if (trustedPage && !closing) updates.check(manual); }
        @JavascriptInterface public void downloadUpdate(String tag) { if (trustedPage && !closing) updates.download(tag); }
        @JavascriptInterface public void manageUsage() {
            runOnUiThread(() -> {
                if (trustedPage && !closing) openExternal(Uri.parse("https://chatgpt.com/settings/usage"));
            });
        }
    }

    // Read Android's existing network state. A usable default route alone
    // cannot establish the health of a particular in-flight model request.
    private String currentNetwork() {
        try {
            ConnectivityManager manager = getSystemService(ConnectivityManager.class);
            Network network = manager.getActiveNetwork();
            if (network == null) return "offline";
            NetworkCapabilities caps = manager.getNetworkCapabilities(network);
            if (caps == null) return "unknown";
            if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return "offline";
            return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) ? "available" : "unverified";
        } catch (RuntimeException ignored) { return "unknown"; }
    }

    private interface EstimateCall { String run() throws Exception; }
    private static String jsonSession(JSONObject session) { return session == null ? "null" : session.toString(); }
    private String estimateCall(EstimateCall call) {
        if (!trustedPage || closing) return "{\"error\":\"估算页面不可用，请重新打开食记。\"}";
        try { return call.run(); }
        catch (Exception failure) {
            String message = failure.getMessage();
            if (message == null || message.trim().isEmpty()) message = "无法处理本次估算，请重试。";
            if (message.length() > 600) message = message.substring(0,600);
            return "{\"error\":" + JSONObject.quote(message) + "}";
        }
    }

    private String startEstimate(String id,String request,boolean retry) {
        return estimateCall(() -> {
            JSONObject result;
            synchronized (operationLock) {
                if (active != null && !active.cancelled) throw new IOException("请等待 ChatGPT 连接操作完成。");
                result = estimates.start(id,request,retry);
            }
            if (result != null && "running".equals(result.optString("state")))
                runOnUiThread(this::requestEstimateNotifications);
            return jsonSession(result);
        });
    }

    private boolean validRequest(String id) {
        return trustedPage && !closing && id != null && id.matches("[a-zA-Z0-9_-]{1,100}");
    }

    private static String plainClip(ClipboardManager clipboard) {
        ClipData clip = clipboard == null ? null : clipboard.getPrimaryClip();
        if (clip == null || clip.getItemCount() != 1) return null;
        CharSequence text = clip.getItemAt(0).getText();
        return text == null || text.length() > 16384 ? null : text.toString();
    }

    private void loadModels(String id, boolean refresh) {
        if (!validRequest(id)) return;
        Operation job = new Operation(id, "models");
        synchronized (operationLock) {
            if (closing) return;
            cancelCatalog(null);
            catalog = job;
            job.future = catalogWorker.submit(() -> {
                try {
                    JSONObject result = estimator.models(job.lookup, refresh);
                    if (!job.cancelled) deliver(id, true, result);
                } catch (Exception error) {
                    if (!job.cancelled) deliver(id, false, error.getMessage() != null
                            ? error.getMessage() : "模型列表暂时不可用，请重新刷新。");
                } finally {
                    synchronized (operationLock) { if (catalog == job) catalog = null; }
                }
            });
        }
    }

    /** Caller holds operationLock. Catalog lookup is independent of uploads. */
    private void cancelCatalog(String id) {
        if (catalog == null || (id != null && !catalog.id.equals(id))) return;
        catalog.cancelled = true;
        catalog.lookup.cancel();
        // The socket is cancelled above. Let any shared token rotation finish.
        if (catalog.future != null) catalog.future.cancel(false);
        catalog = null;
    }

    private void submit(String id, String type, String request) {
        if (!validRequest(id)) return;
        Operation job = new Operation(id, type);
        synchronized (operationLock) {
            if (closing) return;
            if (estimates.running()) {
                deliver(id,false,"估算正在后台进行，请先等待完成或取消再操作连接。");
                return;
            }
            if (active != null && !active.cancelled) {
                deliver(id, false, "上一个请求正在处理，请稍等。");
                return;
            }
            cancelCatalog(null);
            estimator.forgetModels();
            active = job;
            job.future = worker.submit(() -> runOperation(job, request));
        }
    }

    private void runOperation(Operation job, String request) {
        Object result;
        boolean ok = false;
        try {
            if (job.cancelled || closing) return;
            if ("login".equals(job.type)) {
                boolean chooseBrowser = "browser".equals(request) || "relink".equals(request);
                auth.login(uri -> {
                    if (closing || job.cancelled) { auth.cancelLogin(); return; }
                    runOnUiThread(() -> {
                        if (closing || job.cancelled) return;
                        LoginService.beforeBrowser(this, () -> {
                            if (closing || job.cancelled || !"waiting".equals(auth.loginStage())) return;
                            if (!"https".equals(uri.getScheme()) || !"auth.openai.com".equals(uri.getHost())
                                    || !openExternal(uri, chooseBrowser)) auth.cancelLogin();
                        });
                    });
                }, chooseBrowser, "relink".equals(request));
                result = new JSONObject().put("connected", auth.connected());
            } else if ("logout".equals(job.type)) {
                auth.logout();
                result = new JSONObject().put("connected", false);
            } else throw new IOException("未知连接操作。");
            ok = true;
        } catch (Exception failure) {
            String message = failure.getMessage();
            result = message == null || message.trim().isEmpty() ? "请求未完成，请重新尝试。" : message;
        } finally {
            synchronized (operationLock) { if (active == job) active = null; }
        }
        if (!job.cancelled && !closing) deliver(job.id, ok, result);
    }

    /** Called on the UI thread. The auth callback URL and usage page are supplied by native code. */
    private boolean openExternal(Uri uri) {
        return openExternal(uri, false);
    }

    private boolean openExternal(Uri uri, boolean chooseBrowser) {
        // Discover generic web browsers first. Resolving the actual ChatGPT link
        // implicitly would let the ChatGPT app intercept and forward it a second time.
        PackageManager packages = getPackageManager();
        Intent general = new Intent(Intent.ACTION_VIEW, Uri.parse("https://browser-selection.invalid/"))
                .addCategory(Intent.CATEGORY_BROWSABLE);
        Set<String> browsers = new LinkedHashSet<>();
        for (ResolveInfo info : packages.queryIntentActivities(general,
                PackageManager.MATCH_DEFAULT_ONLY | PackageManager.GET_RESOLVED_FILTER)) {
            if (info.activityInfo != null && (info.filter == null || info.filter.countDataAuthorities() == 0))
                browsers.add(info.activityInfo.packageName);
        }
        for (ResolveInfo info : packages.queryIntentActivities(
                new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_APP_BROWSER), 0)) {
            if (info.activityInfo != null) browsers.add(info.activityInfo.packageName);
        }
        ResolveInfo preferred = packages.resolveActivity(general, PackageManager.MATCH_DEFAULT_ONLY);
        Intent link = new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            String defaultPackage = preferred != null && preferred.activityInfo != null
                    ? preferred.activityInfo.packageName : null;
            if (!chooseBrowser && defaultPackage != null && browsers.contains(defaultPackage)) {
                startActivity(link.setPackage(defaultPackage));
                return true;
            }
            ArrayList<Intent> choices = new ArrayList<>();
            for (String browser : browsers) {
                Intent choice = new Intent(link).setPackage(browser);
                if (choice.resolveActivity(packages) != null) choices.add(choice);
            }
            if (choices.isEmpty()) throw new ActivityNotFoundException();
            Intent first = choices.remove(0);
            if (choices.isEmpty()) startActivity(first);
            else startActivity(Intent.createChooser(first, "选择浏览器")
                    .putExtra(Intent.EXTRA_INITIAL_INTENTS, choices.toArray(new Intent[0])));
            return true;
        } catch (ActivityNotFoundException | SecurityException failure) {
            Toast.makeText(this, "无法打开系统浏览器，请检查默认浏览器设置。", Toast.LENGTH_LONG).show();
            return false;
        }
    }

    private void cancelActive(String id) {
        synchronized (operationLock) {
            cancelCatalog(id);
            if (active == null || (id != null && !active.id.equals(id))) return;
            if ("logout".equals(active.type) && !closing) return;
            active.cancelled = true;
            if (active.future != null) active.future.cancel(true);
            if ("login".equals(active.type)) auth.cancelLogin();
        }
    }

    private static String quote(String value) {
        return JSONObject.quote(value).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
    }

    private void deliver(String id, boolean ok, Object value) {
        // Send inert JSON text, even if a meal name or an error contains JS punctuation.
        final String payload = value instanceof JSONObject
                ? "JSON.parse(" + quote(value.toString()) + ")" : quote(String.valueOf(value));
        runOnUiThread(() -> {
            if (closing || !trustedPage || web == null) return;
            web.evaluateJavascript("window.ShijiAI && window.ShijiAI.receive(" + quote(id) + ","
                    + ok + "," + payload + ")", null);
        });
    }

    private void dispatchBackup(WebView owner,String op,String raw,BackupNative.Reply reply) {
        if(closing||!trustedPage||owner!=web)return;
        final long page=backupPageGeneration;
        if(!"exportFile".equals(op)){backup.request(op,raw,reply);return;}
        // Large manual JSON/XLSX exports reuse the bridge and the existing
        // Storage Access Framework picker without a giant JNI argument.
        try {
            JSONObject args=new JSONObject(raw);
            String name=args.getString("name"), mime=args.optString("mime",""), data=args.getString("base64");
            String lower=name.toLowerCase(java.util.Locale.ROOT);
            if(name.isEmpty()||name.length()>240||(!lower.endsWith(".json")&&!lower.endsWith(".xlsx")) ||
                    data.length()>((BackupDav.MAX_FILE+2L)/3)*4 || !validExportBase64(data))
                throw new IOException();
            for(int i=0;i<name.length();i++) if(Character.isISOControl(name.charAt(i)))throw new IOException();
            runOnUiThread(()->{
                if(closing||!trustedPage||owner!=web||page!=backupPageGeneration)return;
                files.save(name,mime,data);
                reply.done(true,new JSONObject());
            });
        } catch(Exception failure) {
            try { reply.done(false,new JSONObject().put("status",400).put("message","无法导出文件：格式或大小无效。")); }
            catch(Exception ignored) {}
        }
    }

    private static boolean validExportBase64(String data) {
        if(data.isEmpty()||data.length()%4!=0)return false;
        int padding=0;
        for(int i=0;i<data.length();i++) {
            char ch=data.charAt(i);
            if(ch=='='){if(++padding>2 || i<data.length()-2)return false;}
            else if(padding>0 || !(ch>='A'&&ch<='Z' || ch>='a'&&ch<='z' ||
                    ch>='0'&&ch<='9' || ch=='+' || ch=='/'))return false;
        }
        return (data.length()/4L)*3-padding<=BackupDav.MAX_FILE;
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (files != null) files.onActivityResult(request, result, data);
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (files != null) files.saveState(out);
    }

    @Override public void onBackPressed() {
        if (photoViewer != null && photoViewer.isShowing()) { photoViewer.dismiss(); return; }
        if (!trustedPage || web == null) { super.onBackPressed(); return; }
        web.evaluateJavascript("(function(){"
            + "const d=document.querySelector('#delete-dialog[open]');if(d){d.querySelector('#delete-cancel').click();return true;}"
            + "if(window.ShijiDatePicker?.back()||window.ShijiAI?.back())return true;"
            + "if(window.PlanViews?.back()||window.ExerciseViews?.back())return true;"
            + "if(document.querySelector('#sheet[open]')){App.closeModal();return true;}"
            + "const n=document.querySelector('#mobile-nav [data-nav=diary]');"
            + "if(n && !n.hasAttribute('aria-current')){n.click();return true;}return false;})()",
            used -> { if (!closing && !"true".equals(used)) MainActivity.super.onBackPressed(); });
    }

    @Override protected void onDestroy() {
        closing = true;
        unregisterReceiver(clockChanges);
        unregisterReceiver(estimateChanges);
        if (updates != null) updates.close();
        if (backupTransfer != null) backupTransfer.close();
        if (backup != null) backup.close();
        if (photoViewer != null) photoViewer.close();
        cancelActive(null);
        worker.shutdownNow();
        catalogWorker.shutdown();
        if (files != null) files.dispose(isFinishing());
        if (web != null) {
            web.removeJavascriptInterface("ShijiNative");
            web.removeJavascriptInterface("ShijiAppearance");
            web.stopLoading();
            ((FrameLayout) web.getParent()).removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}

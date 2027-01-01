package cn.shiji.journal;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import org.json.JSONObject;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * User-initiated, visible Android data-sync foreground service. It owns the
 * actual HTTP stream, independently of the journal's WebView/Activity.
 * It is deliberately NOT_STICKY: an OS process kill never silently replays
 * a potentially accepted inference.
 */
public final class EstimateService extends Service {
    private static final String CHANNEL = "shiji-estimate";
    private static final String ACT_START = "cn.shiji.journal.ESTIMATE_START";
    private static final String ACT_CANCEL = "cn.shiji.journal.ESTIMATE_CANCEL";
    private static final int NOTICE = 7312;
    private static final long WAKE_MS = 16 * 60 * 1000L;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private EstimateSessions sessions;
    private String latestId, latestAttempt;
    private int latestStartId;
    private PowerManager.WakeLock wake;
    private boolean foreground;
    private int jobsInFlight;
    private boolean destroyed;
    private static volatile boolean engineUnavailable;

    static boolean hasPhotoTransport() {
        return Build.VERSION.SDK_INT >= 34 && !engineUnavailable;
    }

    // Isolate platform-only types from the classes loaded on older phones.
    // The process-wide engine uses Android's normal route, proxy and trust store.
    @android.annotation.TargetApi(34)
    private static final class SystemPhotos {
        private static android.net.http.HttpEngine engine;
        static synchronized java.net.HttpURLConnection open(Context context,java.net.URL url,long size) {
            // Keep one HTTP/1.1 path for large originals, independent of
            // negotiated HTTP/2 flow control in the compatibility client.
            if (engine == null) engine = new android.net.http.HttpEngine.Builder(context.getApplicationContext())
                .setEnableHttp2(false).setEnableQuic(false)
                .setEnableHttpCache(android.net.http.HttpEngine.Builder.HTTP_CACHE_DISABLED,0)
                .build();
            return new EnginePhotoConnection(url,size,engine);
        }
    }

    private java.net.HttpURLConnection openPhotoUpload(java.net.URL url,long size) {
        if (!hasPhotoTransport()) return null;
        try { return SystemPhotos.open(this,url,size); }
        catch (RuntimeException | LinkageError unavailable) {
            // No request exists yet. Never fall back after any upload has started.
            engineUnavailable = true;
            return null;
        }
    }

    static void launch(Context context, String id, String attemptId) {
        Intent launch = new Intent(context,EstimateService.class).setAction(ACT_START)
            .putExtra("sessionId", id).putExtra("attemptId",attemptId);
        context.startForegroundService(launch);
    }

    static void dismissResult(Context context) {
        try { context.getSystemService(NotificationManager.class).cancel(NOTICE); }
        catch (RuntimeException ignored) { }
    }

    @Override public void onCreate() {
        super.onCreate();
        sessions = EstimateSessions.get(this);
        NotificationManager manager = getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(CHANNEL,"食记 AI 估算",NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("在应用后台继续估算，并提醒结果已保留");
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(channel);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String id = intent == null ? null : intent.getStringExtra("sessionId");
        String attempt = intent == null ? null : intent.getStringExtra("attemptId");
        String action = intent == null ? "" : intent.getAction();
        latestStartId = startId;
        // Required immediately even if this is a stale launch/cancellation
        // intent which will be rejected by the session's attempt fence.
        try {
            Notification notification = notification("AI 营养估算进行中","可离开食记，估算请求在后台继续。",true,id,attempt);
            if (Build.VERSION.SDK_INT >= 29)
                startForeground(NOTICE,notification,ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(NOTICE,notification);
            foreground = true;
        } catch (RuntimeException restricted) {
            sessions.serviceStopped(id,attempt,"系统不允许启动后台估算。");
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        if (ACT_CANCEL.equals(action)) {
            try { sessions.cancelNotification(id,attempt); } catch (Exception ignored) { }
            settleIfIdle();
            return START_NOT_STICKY;
        }
        if (!ACT_START.equals(action) || id == null || attempt == null) {
            settleIfIdle();
            return START_NOT_STICKY;
        }
        latestId = id; latestAttempt = attempt;
        final EstimateSessions.Run run;
        try { run = sessions.claim(id,attempt); }
        catch (Exception failure) {
            sessions.serviceStopped(id,attempt,"无法开始本次估算。");
            settleIfIdle(); return START_NOT_STICKY;
        }
        if (run == null) {
            settleIfIdle(); return START_NOT_STICKY;
        }
        holdAwake();
        jobsInFlight++;
        worker.submit(() -> {
            try {
                run.operation.photoConnector = this::openPhotoUpload;
                String result = sessions.engine.estimate(run.request,new MealEstimator.Progress() {
                    private long nextUpdate;
                    @Override public void previewChanged() {
                        // Only a wake-up signal, never send model text in an intent.
                        long now = android.os.SystemClock.elapsedRealtime();
                        if (now < nextUpdate) return;
                        nextUpdate = now + 120;
                        try {
                            sendBroadcast(new Intent(EstimateSessions.ACTION_CHANGED)
                                .setPackage(getPackageName()).putExtra("previewOnly",true));
                        } catch (RuntimeException ignored) { /* periodic refresh remains available */ }
                    }
                    @Override public void sending(String model, String effort) throws Exception {
                        sessions.dispatch(run,model,effort);
                    }
                    @Override public void headers(int status, String requestId) throws Exception {
                        sessions.headers(run,status,requestId);
                    }
                    @Override public void responseId(String responseId) throws Exception {
                        sessions.responseId(run,responseId);
                    }
                    @Override public void received(String output, JSONObject metadata) throws Exception {
                        sessions.received(run,output,metadata);
                    }
                }, run.operation);
                sessions.completed(run,new JSONObject(result));
            } catch (Exception failure) {
                sessions.failed(run,failure);
            } catch (OutOfMemoryError memory) {
                sessions.failed(run,new IOException("可用内存不足，估算连接未完成。"));
            } finally {
                android.os.Handler main = new android.os.Handler(getMainLooper());
                main.post(() -> {
                    jobsInFlight--;
                    if (!destroyed) settleIfIdle();
                });
            }
        });
        return START_NOT_STICKY;
    }

    private void holdAwake() {
        try {
            PowerManager manager = getSystemService(PowerManager.class);
            if (wake == null) {
                wake = manager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"shiji:estimate");
                wake.setReferenceCounted(false);
            }
            // Bounded to slightly longer than the existing fifteen-minute HTTP
            // deadline; released immediately on terminal state/destruction.
            wake.acquire(WAKE_MS);
        } catch (RuntimeException ignored) { }
    }

    private void releaseAwake() {
        try { if (wake != null && wake.isHeld()) wake.release(); }
        catch (RuntimeException ignored) { }
    }

    private PendingIntent openApp() {
        Intent open = new Intent(this,MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra("openEstimate",true);
        return PendingIntent.getActivity(this, NOTICE, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification notification(String title,String text,boolean running,String id,String attempt) {
        Notification.Builder builder = new Notification.Builder(this,CHANNEL)
            .setSmallIcon(R.drawable.ic_estimate_status).setContentTitle(title).setContentText(text)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setOnlyAlertOnce(true)
            .setOngoing(running).setAutoCancel(!running).setContentIntent(openApp())
            .setCategory(running ? Notification.CATEGORY_PROGRESS : Notification.CATEGORY_STATUS);
        if (running) {
            builder.setProgress(0,0,true);
            if (id != null && attempt != null) {
                Intent cancel = new Intent(this,EstimateService.class).setAction(ACT_CANCEL)
                    .setData(Uri.parse("shiji-journal://cancel-estimate/"+attempt))
                    .putExtra("sessionId",id).putExtra("attemptId",attempt);
                PendingIntent action = PendingIntent.getService(this, NOTICE, cancel,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                builder.addAction(new Notification.Action.Builder(
                    android.R.drawable.ic_menu_close_clear_cancel,"取消估算",action).build());
            }
        }
        return builder.build();
    }

    /** Service stop and notification display are best efforts; the local session's
     * receipt is already durable and authoritative even if notifications are off. */
    private void settleIfIdle() {
        // Wait for the previous cancelled connection to unwind before destroying
        // this service; an immediate manual retry joins the same serial worker.
        if (sessions.running() || jobsInFlight > 0) return;
        releaseAwake();
        String title = null, message = null;
        try {
            String raw = sessions.snapshot();
            if (!"null".equals(raw)) {
                JSONObject state = new JSONObject(raw);
                switch (state.optString("state")) {
                    case "completed": title="AI 估算已完成"; message="结果已保留，点此打开食记核对保存。"; break;
                    case "clarify": title="AI 估算需要补充"; message="补充问题已保留，点此继续。"; break;
                    case "interrupted":
                    case "failed": title="AI 估算未完成"; message="原内容已保留，点此查看并手动重试。"; break;
                    case "cancelled": title="AI 估算已取消"; message="本次内容仍在食记。"; break;
                    default: break;
                }
            }
        } catch (Exception ignored) { }
        if (foreground) {
            stopForeground(STOP_FOREGROUND_REMOVE);
            foreground = false;
        }
        if (title != null) {
            try { getSystemService(NotificationManager.class).notify(NOTICE,notification(title,message,false,null,null)); }
            catch (RuntimeException ignored) { }
        }
        stopSelfResult(latestStartId);
    }

    @Override public void onTaskRemoved(Intent rootIntent) {
        // stopWithTask=false; closing Recents or the Activity must not cancel
        // the user's already-initiated inference.
        super.onTaskRemoved(rootIntent);
    }

    @Override public void onTimeout(int startId, int fgsType) {
        sessions.serviceStopped(latestId,latestAttempt,"Android 已限制本次后台运行时间。");
        releaseAwake();
        if (foreground) stopForeground(STOP_FOREGROUND_REMOVE);
        foreground = false;
        stopSelf();
    }

    @Override public void onDestroy() {
        destroyed = true;
        sessions.serviceStopped(latestId,latestAttempt,"后台估算服务已被停止。");
        worker.shutdownNow();
        releaseAwake();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}

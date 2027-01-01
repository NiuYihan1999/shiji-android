package cn.shiji.journal;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.SystemClock;

/** Keep the user-initiated loopback handoff runnable while the browser is visible. */
public final class LoginService extends Service {
    private static final int NOTICE = 7313;
    private static final String CHANNEL = "shiji-login";
    // Leave a margin below Android's short-service limit. Ending protection
    // must not invalidate an otherwise live sign-in or start a new one.
    private static final long MAX_MS = 150_000L;
    private final Handler main = new Handler(Looper.getMainLooper());
    private long until;

    // Start while the Activity is still visible. No authorization URLs,
    // account data or credentials in service or notification intents.
    static void beforeBrowser(Context context, Runnable launch) {
        Handler ui = new Handler(Looper.getMainLooper());
        ResultReceiver ready = new ResultReceiver(ui) {
            private boolean sent;
            @Override protected void onReceiveResult(int code, Bundle result) {
                if (!sent) { sent = true; launch.run(); }
            }
        };
        try {
            context.startForegroundService(new Intent(context, LoginService.class).putExtra("ready", ready));
            // A restricted or slow service must not prevent browser sign-in.
            ui.postDelayed(() -> ready.send(0, null), 1500);
        } catch (RuntimeException restricted) { ready.send(0, null); }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        ResultReceiver ready = intent == null ? null : intent.getParcelableExtra("ready");
        try {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "食记登录", NotificationManager.IMPORTANCE_LOW);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            getSystemService(NotificationManager.class).createNotificationChannel(channel);
            // Reopening the existing Activity must not reopen the sheet and
            // cancel its pending login. In particular, don't set openEstimate.
            PendingIntent back = PendingIntent.getActivity(this, NOTICE,
                new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            Notification n = new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_estimate_status)
                .setContentTitle("正在连接 ChatGPT").setContentText("授权后可点此返回食记查看登录进度")
                .setVisibility(Notification.VISIBILITY_PRIVATE).setContentIntent(back)
                .setOngoing(true).setOnlyAlertOnce(true).build();
            if (Build.VERSION.SDK_INT >= 34)
                startForeground(NOTICE, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE);
            else startForeground(NOTICE, n);
            if (until == 0) until = SystemClock.elapsedRealtime() + MAX_MS;
            main.removeCallbacks(check);
            check.run();
        } catch (RuntimeException restricted) {
            finish();
        } finally {
            if (ready != null) ready.send(0, null);
        }
        return START_NOT_STICKY;
    }

    private final Runnable check = new Runnable() {
        @Override public void run() {
            if (SystemClock.elapsedRealtime() >= until ||
                    "idle".equals(EstimateSessions.get(LoginService.this).auth.loginStage())) finish();
            else main.postDelayed(this, 750);
        }
    };

    private void finish() {
        main.removeCallbacks(check);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onTimeout(int startId) { finish(); }
    @Override public void onTimeout(int startId, int type) { finish(); }
    @Override public void onDestroy() { main.removeCallbacks(check); super.onDestroy(); }
    @Override public IBinder onBind(Intent intent) { return null; }
}

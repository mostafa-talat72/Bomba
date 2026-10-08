package com.mte.callstate;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * خدمة أمامية دائمة لمراقبة مكالمات الدليفري — تبقي الاستماع حيًا حتى بعد
 * إغلاق التطبيق بالسحب (إشعار ثابت + قناة المباشرة + البث).
 * تُشغَّل عند تفعيل الميزة، وتتوقف عند إيقافها فقط.
 */
public class CallListenService extends Service {

    private static final int LISTEN_NOTIFY_ID = 1002;
    private static final String CH_ID = "mte_listen";

    @Override
    public void onCreate() {
        super.onCreate();
        try {
            ensureChannel();
            startForegroundPinned();
        } catch (Exception ignored) {
        }
        try {
            CallListenCore.registerAll(this);
        } catch (Exception ignored) {
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            ensureChannel();
            startForegroundPinned();
        } catch (Exception ignored) {
        }
        try {
            CallListenCore.registerAll(this);
        } catch (Exception ignored) {
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        try {
            CallListenCore.unregisterAll(this);
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void ensureChannel() {
        try {
            if (Build.VERSION.SDK_INT < 26) return;
            NotificationManager nm =
                    (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            try {
                if (nm.getNotificationChannel(CH_ID) != null) return;
            } catch (Exception ignored) {
            }
            NotificationChannel ch =
                    new NotificationChannel(
                            CH_ID, "مراقبة مكالمات الدليفري",
                            NotificationManager.IMPORTANCE_LOW);
            try {
                nm.createNotificationChannel(ch);
            } catch (Exception ignored) {
            }
        } catch (Exception ignored) {
        }
    }

    private void startForegroundPinned() {
        Notification notif = buildPinned();
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(
                        LISTEN_NOTIFY_ID,
                        notif,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL);
            } else {
                startForeground(LISTEN_NOTIFY_ID, notif);
            }
        } catch (Exception e) {
            try {
                startForeground(LISTEN_NOTIFY_ID, notif);
            } catch (Exception ignored) {
            }
        }
    }

    private Notification buildPinned() {
        Context ctx = this;
        Intent intent;
        try {
            intent = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
        } catch (Exception e) {
            intent = null;
        }
        if (intent == null) {
            try {
                intent = new Intent(ctx, Class.forName("com.mte.systems.MainActivity"));
            } catch (Exception e) {
                intent = new Intent();
            }
        }
        PendingIntent pi;
        try {
            pi =
                    PendingIntent.getActivity(
                            ctx,
                            2002,
                            intent,
                            PendingIntent.FLAG_UPDATE_CURRENT
                                    | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));
        } catch (Exception e) {
            pi = null;
        }
        Notification.Builder b =
                Build.VERSION.SDK_INT >= 26
                        ? new Notification.Builder(ctx, CH_ID)
                        : new Notification.Builder(ctx);
        try {
            b.setSmallIcon(android.R.drawable.sym_call_incoming)
                    .setContentTitle("MTE — مراقبة مكالمات الدليفري نشطة")
                    .setContentText("اضغط لفتح التطبيق")
                    .setOngoing(true);
            if (pi != null) b.setContentIntent(pi);
            return b.build();
        } catch (Exception e) {
            return new Notification();
        }
    }
}

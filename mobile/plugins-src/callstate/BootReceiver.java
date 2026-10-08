package com.mte.callstate;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/**
 * بعد إقلاع الجهاز: إعادة تشغيل الخدمة الأمامية إن كانت الميزة مفعّلة.
 * (الفشل الصامت مقبول — مستقبل الرنين في الـ manifest يغطي المكالمات.)
 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            if (intent == null) return;
            String a = intent.getAction();
            if (!Intent.ACTION_BOOT_COMPLETED.equals(a)) return;
            Context appCtx = context != null ? context.getApplicationContext() : context;
            if (appCtx == null) return;
            if (!CallListenCore.getListenPref(appCtx)) return;
            try {
                Intent svc = new Intent(appCtx, CallListenService.class);
                if (Build.VERSION.SDK_INT >= 26) {
                    appCtx.startForegroundService(svc);
                } else {
                    appCtx.startService(svc);
                }
            } catch (Exception ignored) {
            }
        } catch (Exception ignored) {
        }
    }
}

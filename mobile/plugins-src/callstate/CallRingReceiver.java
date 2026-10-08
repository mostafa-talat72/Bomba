package com.mte.callstate;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.telephony.TelephonyManager;

/**
 * مستقبل manifest لنظام الرنين — يعمل حتى والتطبيق مقتول تمامًا.
 * (بث PHONE_STATE معفى من حظر البث الضمني.)
 * عند الرنين: إشعار ملء الشاشة + رقم معلق؛ الضغط يفتح التطبيق على الطلب.
 */
public class CallRingReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            if (intent == null) return;
            if (!TelephonyManager.ACTION_PHONE_STATE_CHANGED.equals(intent.getAction())) return;
            String state = intent.getStringExtra(TelephonyManager.EXTRA_STATE);
            Context appCtx = context != null ? context.getApplicationContext() : context;
            if (TelephonyManager.EXTRA_STATE_RINGING.equals(state)) {
                String number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER);
                CallListenCore.onBackgroundRing(appCtx, number);
            } else if (TelephonyManager.EXTRA_STATE_IDLE.equals(state)) {
                CallListenCore.cancelRingNotification(appCtx);
            }
        } catch (Exception ignored) {
        }
    }
}

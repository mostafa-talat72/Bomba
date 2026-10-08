package com.mte.callstate;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.Build;
import android.telephony.TelephonyManager;

import java.lang.ref.WeakReference;

/**
 * نواة الاستماع المشتركة (static) — تعمل بلا Activity:
 * الخدمة الأمامية + مستقبل الـ manifest + الإقلاع يستخدمونها،
 * وإضافة Capacitor (التطبيق المفتوح) تشاركها منع التكرار والرقم المعلق.
 */
public class CallListenCore {

    private static final String PREFS = "mte_call";
    private static final String KEY_LISTEN = "listen_enabled";

    private static String sPendingNumber = null;
    private static long sLastAt = 0;
    private static String sLastNumber = "";
    private static Context sAppCtx = null;

    private static WeakReference<CallStatePlugin> sLive = null;

    private static CallReceiverShared sDynReceiver = null;
    private static boolean sDynListening = false;
    private static android.telephony.TelephonyManager sTm = null;
    private static final java.util.List<android.telephony.PhoneStateListener> sListeners =
            new java.util.ArrayList<>();
    private static final java.util.List<android.telephony.TelephonyCallback> sCallbacks =
            new java.util.ArrayList<>();

    static void setLive(CallStatePlugin p) {
        try {
            sLive = p != null ? new WeakReference<>(p) : null;
        } catch (Exception ignored) {
        }
    }

    static void setListenPref(Context ctx, boolean v) {
        try {
            SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            sp.edit().putBoolean(KEY_LISTEN, v).apply();
        } catch (Exception ignored) {
        }
    }

    static boolean getListenPref(Context ctx) {
        try {
            SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            return sp.getBoolean(KEY_LISTEN, false);
        } catch (Exception e) {
            return false;
        }
    }

    static void setPending(String n) {
        sPendingNumber = n;
    }

    static String getPending() {
        return sPendingNumber != null ? sPendingNumber : "";
    }

    static void clearPending() {
        sPendingNumber = null;
    }

    /** منع التكرار المشترك (رنين واحد = حدث واحد مهما تعددت القنوات). */
    static synchronized boolean checkAndMark(String number) {
        String n = number != null ? number : "";
        long now = System.currentTimeMillis();
        if (n.equals(sLastNumber) && (now - sLastAt) < 10000) return false;
        sLastNumber = n;
        sLastAt = now;
        return true;
    }

    /** مسار الخلفية (مستقبل manifest/خدمة): إشعار + معلق + تبليغ الحي إن وجد. */
    static void onBackgroundRing(Context ctx, String number) {
        try {
            if (ctx != null && !getListenPref(ctx)) return;
            String n = number != null ? number : "";
            if (n.isEmpty()) n = queryLastIncoming(ctx);
            if (!checkAndMark(n)) return;
            sPendingNumber = n;
            try {
                CallStatePlugin p = sLive != null ? sLive.get() : null;
                if (p != null) p.emitRingingToJs(n);
            } catch (Exception ignored) {
            }
            showRingNotification(ctx, n);
        } catch (Exception ignored) {
        }
    }

    static String queryLastIncoming(Context ctx) {
        android.database.Cursor c = null;
        try {
            c = ctx.getContentResolver().query(
                    android.provider.CallLog.Calls.CONTENT_URI,
                    new String[]{
                            android.provider.CallLog.Calls.NUMBER,
                            android.provider.CallLog.Calls.TYPE,
                            android.provider.CallLog.Calls.DATE
                    },
                    android.provider.CallLog.Calls.TYPE + "=?",
                    new String[]{String.valueOf(android.provider.CallLog.Calls.INCOMING_TYPE)},
                    android.provider.CallLog.Calls.DATE + " DESC LIMIT 1");
            if (c != null && c.moveToFirst()) {
                long date = c.getLong(2);
                if (Math.abs(System.currentTimeMillis() - date) < 20000) {
                    String n = c.getString(0);
                    return n != null ? n : "";
                }
            }
        } catch (Exception ignored) {
        } finally {
            try {
                if (c != null) c.close();
            } catch (Exception ignored) {
            }
        }
        return "";
    }

    private static final int CALL_NOTIFY_ID = 1001;

    static void showRingNotification(Context ctx, String number) {
        try {
            if (ctx == null) return;
            if (Build.VERSION.SDK_INT >= 33) {
                try {
                    if (ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                            != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                        return;
                    }
                } catch (Exception ignored) {
                    return;
                }
            }
            android.app.NotificationManager nm =
                    (android.app.NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            String chId = "mte_incoming_call";
            if (Build.VERSION.SDK_INT >= 26) {
                try {
                    android.app.NotificationChannel ch =
                            new android.app.NotificationChannel(
                                    chId, "مكالمات الدليفري",
                                    android.app.NotificationManager.IMPORTANCE_HIGH);
                    try {
                        ch.setSound(null, null);
                    } catch (Exception ignored) {
                    }
                    nm.createNotificationChannel(ch);
                } catch (Exception ignored) {
                }
            }
            final String n = number != null ? number : "";
            android.content.Intent intent = new android.content.Intent(ctx, Class.forName("com.mte.systems.MainActivity"));
            intent.setAction("com.mte.DELIVERY_CALL");
            intent.putExtra("mte_delivery_number", n);
            intent.addFlags(
                    android.content.Intent.FLAG_ACTIVITY_NEW_TASK
                            | android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP
                            | android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP);
            android.app.PendingIntent pi =
                    android.app.PendingIntent.getActivity(
                            ctx,
                            2001,
                            intent,
                            android.app.PendingIntent.FLAG_UPDATE_CURRENT
                                    | (Build.VERSION.SDK_INT >= 23
                                            ? android.app.PendingIntent.FLAG_IMMUTABLE
                                            : 0));
            sPendingNumber = n;
            android.app.Notification.Builder b =
                    Build.VERSION.SDK_INT >= 26
                            ? new android.app.Notification.Builder(ctx, chId)
                            : new android.app.Notification.Builder(ctx);
            b.setSmallIcon(android.R.drawable.sym_call_incoming)
                    .setContentTitle("📞 مكالمة واردة — MTE")
                    .setContentText(
                            n.isEmpty() ? "اضغط لفتح الطلب" : "اضغط لفتح طلب الدليفري: " + n)
                    .setPriority(android.app.Notification.PRIORITY_MAX)
                    .setCategory(android.app.Notification.CATEGORY_CALL)
                    .setAutoCancel(true)
                    .setOngoing(true)
                    .setContentIntent(pi)
                    .setFullScreenIntent(pi, true);
            try {
                nm.notify(CALL_NOTIFY_ID, b.build());
            } catch (Exception ignored) {
            }
        } catch (Exception ignored) {
        }
    }

    static void cancelRingNotification(Context ctx) {
        try {
            if (ctx == null) return;
            android.app.NotificationManager nm =
                    (android.app.NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(CALL_NOTIFY_ID);
        } catch (Exception ignored) {
        }
    }

    static void launchAppForDelivery(Context ctx, String number) {
        try {
            if (ctx == null) return;
            android.content.Intent intent =
                    ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
            if (intent == null) {
                intent = new android.content.Intent(ctx, Class.forName("com.mte.systems.MainActivity"));
            }
            intent.setAction("com.mte.DELIVERY_CALL");
            intent.putExtra("mte_delivery_number", number != null ? number : "");
            intent.addFlags(
                    android.content.Intent.FLAG_ACTIVITY_NEW_TASK
                            | android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP
                            | android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP);
            ctx.startActivity(intent);
        } catch (Exception ignored) {
        }
    }

    /** تسجيل القناة المباشرة + البث للسياقات الخلفية (خدمة/مستقبل) — بلا Activity. */
    static synchronized boolean registerAll(Context ctx) {
        try {
            sAppCtx = ctx != null ? ctx.getApplicationContext() : ctx;
        } catch (Exception ignored) {
        }
        boolean okReceiver = false;
        boolean okDirect = false;
        try {
            if (!sDynListening) {
                sDynReceiver = new CallReceiverShared();
                IntentFilter filter = new IntentFilter(TelephonyManager.ACTION_PHONE_STATE_CHANGED);
                if (Build.VERSION.SDK_INT >= 33) {
                    ctx.registerReceiver(sDynReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
                } else {
                    ctx.registerReceiver(sDynReceiver, filter);
                }
                sDynListening = true;
            }
            okReceiver = true;
        } catch (Exception ignored) {
        }
        try {
            android.telephony.TelephonyManager tm =
                    (android.telephony.TelephonyManager) ctx.getSystemService(Context.TELEPHONY_SERVICE);
            sTm = tm;
            if (tm != null) {
                java.util.List<android.telephony.TelephonyManager> managers =
                        new java.util.ArrayList<>();
                try {
                    android.telephony.SubscriptionManager sm =
                            (android.telephony.SubscriptionManager)
                                    ctx.getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE);
                    java.util.List<android.telephony.SubscriptionInfo> subs =
                            sm != null ? sm.getActiveSubscriptionInfoList() : null;
                    if (subs != null) {
                        for (android.telephony.SubscriptionInfo si : subs) {
                            try {
                                managers.add(tm.createForSubscriptionId(si.getSubscriptionId()));
                            } catch (Exception ignored) {
                            }
                        }
                    }
                } catch (Exception ignored) {
                }
                if (managers.isEmpty()) managers.add(tm);
                final Context appCtx = ctx.getApplicationContext();
                for (android.telephony.TelephonyManager m : managers) {
                    try {
                        if (Build.VERSION.SDK_INT >= 31) {
                            CoreCallStateCb cb = new CoreCallStateCb();
                            sCallbacks.add(cb);
                            m.registerTelephonyCallback(appCtx.getMainExecutor(), cb);
                            okDirect = true;
                        } else {
                            android.telephony.PhoneStateListener l =
                                    new android.telephony.PhoneStateListener() {
                                        @Override
                                        public void onCallStateChanged(int state, String incomingNumber) {
                                            if (state == TelephonyManager.CALL_STATE_RINGING) {
                                                onBackgroundRing(appCtx, incomingNumber);
                                            } else if (state == TelephonyManager.CALL_STATE_IDLE) {
                                                cancelRingNotification(appCtx);
                                            }
                                        }
                                    };
                            sListeners.add(l);
                            m.listen(l, android.telephony.PhoneStateListener.LISTEN_CALL_STATE);
                            okDirect = true;
                        }
                    } catch (Exception ignored) {
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return okReceiver || okDirect;
    }

    static synchronized void unregisterAll(Context ctx) {
        try {
            if (sDynListening && sDynReceiver != null) {
                try {
                    ctx.unregisterReceiver(sDynReceiver);
                } catch (Exception ignored) {
                }
            }
        } catch (Exception ignored) {
        }
        sDynListening = false;
        sDynReceiver = null;
        try {
            if (sTm != null) {
                if (Build.VERSION.SDK_INT >= 31) {
                    for (android.telephony.TelephonyCallback cb : sCallbacks) {
                        try {
                            sTm.unregisterTelephonyCallback(cb);
                        } catch (Exception ignored) {
                        }
                    }
                } else {
                    for (android.telephony.PhoneStateListener l : sListeners) {
                        try {
                            sTm.listen(l, android.telephony.PhoneStateListener.LISTEN_NONE);
                        } catch (Exception ignored) {
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        sCallbacks.clear();
        sListeners.clear();
        sTm = null;
        try {
            cancelRingNotification(ctx);
        } catch (Exception ignored) {
        }
    }

    static class CallReceiverShared extends android.content.BroadcastReceiver {
        @Override
        public void onReceive(Context context, android.content.Intent intent) {
            try {
                if (intent == null) return;
                if (!TelephonyManager.ACTION_PHONE_STATE_CHANGED.equals(intent.getAction())) return;
                String state = intent.getStringExtra(TelephonyManager.EXTRA_STATE);
                String number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER);
                Context appCtx = context != null ? context.getApplicationContext() : context;
                if (TelephonyManager.EXTRA_STATE_RINGING.equals(state)) {
                    onBackgroundRing(appCtx, number);
                } else if (TelephonyManager.EXTRA_STATE_IDLE.equals(state)) {
                    cancelRingNotification(appCtx);
                }
            } catch (Exception ignored) {
            }
        }
    }

    static class CoreCallStateCb extends android.telephony.TelephonyCallback
            implements android.telephony.TelephonyCallback.CallStateListener {
        @Override
        public void onCallStateChanged(int state) {
            // أحادي المعامل: الرقم عبر fallback السجل (آخر وارد/20 ثانية)
            try {
                if (state == TelephonyManager.CALL_STATE_RINGING) {
                    onBackgroundRing(sAppCtx, "");
                } else if (state == TelephonyManager.CALL_STATE_IDLE) {
                    cancelRingNotification(sAppCtx);
                }
            } catch (Exception ignored) {
            }
        }
    }
}

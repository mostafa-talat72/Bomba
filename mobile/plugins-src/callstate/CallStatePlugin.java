package com.mte.callstate;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.telephony.TelephonyManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * MTE CallState plugin — يبث حالة المكالمات إلى طبقة الويب.
 * يعمل فقط والتطبيق مفتوح (تسجيل ديناميكي، بلا Receiver دائم).
 *
 * الأحداث:
 *  - "incomingCall" { state, number } عند الرنين (EXTRA_STATE_RINGING)
 *  - "callStateChanged" { state, number } لأي تغير آخر (رفع/إنهاء)
 *
 * ملاحظة أندرويد 10+: رقم المتصل قد يكون فارغًا بدون READ_CALL_LOG.
 */
@CapacitorPlugin(
    name = "CallState",
    permissions = {
        @Permission(strings = { Manifest.permission.READ_PHONE_STATE }, alias = "phone-state"),
        @Permission(strings = { Manifest.permission.READ_CALL_LOG }, alias = "call-log"),
        @Permission(strings = { "android.permission.ANSWER_PHONE_CALLS" }, alias = "answer-calls"),
        @Permission(strings = { "android.permission.POST_NOTIFICATIONS" }, alias = "notifications")
    }
)
public class CallStatePlugin extends Plugin {

    private CallReceiver receiver;
    private boolean listening = false;
    private android.telephony.TelephonyManager telephonyManager;
    private final java.util.List<android.telephony.PhoneStateListener> phoneStateListeners =
            new java.util.ArrayList<>();
    private final java.util.List<android.telephony.TelephonyCallback> telephonyCallbacks =
            new java.util.ArrayList<>();
    // النافذة العائمة فوق شاشة الاتصال + رقم معلق بزر "إنشاء دليفري"
    private android.view.WindowManager overlayWindowManager;
    private android.view.View overlayView;
    private static String pendingDeliveryNumber = null;

    @PluginMethod
    public void startListening(PluginCall call) {
        if (listening) {
            JSObject ret = new JSObject();
            ret.put("listening", true);
            call.resolve(ret);
            return;
        }
        // الأساسيان معًا فقط — إذن الرد يُطلب منفصلًا (دفعة ثلاثية تفشل ذريًا على بعض الأجهزة)
        requestPermissionForAliases(new String[]{"phone-state", "call-log"}, call, "permsCallback");
    }

    // طلب أذونات بأسمائها (زر "طلب" لكل إذن داخل التطبيق + إذن الرد منفصلًا)
    @PluginMethod
    public void requestPerms(PluginCall call) {
        try {
            org.json.JSONArray arr = call.getArray("aliases");
            java.util.List<String> list = new java.util.ArrayList<>();
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    String a = arr.optString(i, "");
                    if (!a.isEmpty()) list.add(a);
                }
            }
            if (list.isEmpty()) {
                call.reject("NO_ALIASES", "No aliases");
                return;
            }
            requestPermissionForAliases(list.toArray(new String[0]), call, "genericPermsCallback");
        } catch (Exception e) {
            call.reject("REQUEST_FAILED", e.getMessage());
        }
    }

    @PermissionCallback
    private void genericPermsCallback(PluginCall call) {
        JSObject out = new JSObject();
        JSObject states = new JSObject();
        try {
            org.json.JSONArray arr = call.getArray("aliases");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    String a = arr.optString(i, "");
                    if (a.isEmpty()) continue;
                    boolean g = false;
                    try {
                        g = getPermissionState(a) == PermissionState.GRANTED;
                    } catch (Exception ignored) {
                    }
                    states.put(a, g);
                }
            }
        } catch (Exception ignored) {
        }
        out.put("granted", states);
        call.resolve(out);
    }

    @PluginMethod
    public void stopListening(PluginCall call) {
        unregister();
        try {
            CallListenCore.setListenPref(getContext(), false);
        } catch (Exception ignored) {
        }
        stopListenService();
        JSObject ret = new JSObject();
        ret.put("listening", false);
        call.resolve(ret);
    }

    @Override
    public void load() {
        CallListenCore.setLive(this);
    }

    // حالة كل إذن على حدة — من النظام الحي مباشرة (checkSelfPermission)، لا من
    // ذاكرة الجسر المخزنة: المنح اليدوي من الإعدادات ينعكس فورًا بلا إعادة تشغيل.
    // غير الممنوح: نميز لم يُطلب (PROMPT) عن المرفوض عبر حالة الجسر.
    private String livePermissionState(String alias, String perm) {
        try {
            if (Build.VERSION.SDK_INT < 23) return "GRANTED";
            int r = getContext().checkSelfPermission(perm);
            if (r == android.content.pm.PackageManager.PERMISSION_GRANTED) return "GRANTED";
        } catch (Exception ignored) {
        }
        try {
            String s = getPermissionState(alias).toString();
            if (s.contains("PROMPT")) return "PROMPT";
        } catch (Exception ignored) {
        }
        return "DENIED";
    }

    @PluginMethod
    public void checkStatus(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            ret.put("phoneState", livePermissionState("phone-state", Manifest.permission.READ_PHONE_STATE));
        } catch (Exception e) {
            ret.put("phoneState", "UNKNOWN");
        }
        try {
            ret.put("callLog", livePermissionState("call-log", Manifest.permission.READ_CALL_LOG));
        } catch (Exception e) {
            ret.put("callLog", "UNKNOWN");
        }
        try {
            ret.put(
                    "answerCalls",
                    Build.VERSION.SDK_INT < 26
                            ? "UNSUPPORTED"
                            : livePermissionState("answer-calls", "android.permission.ANSWER_PHONE_CALLS"));
        } catch (Exception e) {
            ret.put("answerCalls", "UNKNOWN");
        }
        try {
            // الإشعارات: قبل 13 لا تُطلب (ممنوحة ضمنيًا) — من 13 تُطلب وقت التشغيل
            ret.put(
                    "notifications",
                    Build.VERSION.SDK_INT < 33
                            ? "GRANTED"
                            : livePermissionState("notifications", "android.permission.POST_NOTIFICATIONS"));
        } catch (Exception e) {
            ret.put("notifications", "UNKNOWN");
        }
        call.resolve(ret);
    }

    // فتح صفحة التطبيق في الإعدادات — للرفض الدائم (نظام أندرويد لا يعرض الطلب مجددًا)
    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            android.content.Intent intent =
                    new android.content.Intent(
                            android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(android.net.Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("SETTINGS_FAILED", e.getMessage());
        }
    }

    // الإعدادان الاختياريان: الظهور فوق التطبيقات + بطارية غير مقيدة
    @PluginMethod
    public void checkExtras(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            boolean overlay =
                    Build.VERSION.SDK_INT < 23
                            || android.provider.Settings.canDrawOverlays(getContext());
            ret.put("overlay", overlay);
        } catch (Exception e) {
            ret.put("overlay", false);
        }
        try {
            android.os.PowerManager pm =
                    (android.os.PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            boolean ignoring =
                    pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
            ret.put("batteryUnrestricted", ignoring);
        } catch (Exception e) {
            ret.put("batteryUnrestricted", false);
        }
        call.resolve(ret);
    }

    // شاشة النظام لمنح الظهور فوق التطبيقات (لا يُطلب بحوار عادي)
    @PluginMethod
    public void requestOverlay(PluginCall call) {
        try {
            Context ctx = getContext();
            android.content.Intent intent =
                    new android.content.Intent(
                            android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            android.net.Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("OVERLAY_FAILED", e.getMessage());
        }
    }

    // حوار النظام لعدم تقييد البطارية (يتطلب إذن Manifest مُعلن)
    @PluginMethod
    public void requestBattery(PluginCall call) {
        try {
            Context ctx = getContext();
            android.content.Intent intent =
                    new android.content.Intent(
                            android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                            android.net.Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("BATTERY_FAILED", e.getMessage());
        }
    }

    @PermissionCallback
    private void permsCallback(PluginCall call) {
        if (getPermissionState("phone-state") == PermissionState.GRANTED) {
            boolean registered = register();
            JSObject ret = new JSObject();
            ret.put("listening", registered);
            if (registered) {
                // الخدمة الأمامية الدائمة + تفضيل الإقلاع: تعمل بعد قتل التطبيق
                try {
                    CallListenCore.setListenPref(getContext(), true);
                } catch (Exception ignored) {
                }
                startListenService();
                call.resolve(ret);
            } else {
                call.reject("REGISTER_FAILED", "Could not register phone-state receiver");
            }
        } else {
            call.reject("PHONE_STATE_DENIED", "Phone state permission denied");
        }
    }

    // الخدمة الأمامية: تُشغَّل والتطبيق مفتوح (مسموح)، وتبقى بعد السحب/القفل
    private void startListenService() {
        try {
            Context ctx = getContext();
            android.content.Intent i = new android.content.Intent(ctx, CallListenService.class);
            if (Build.VERSION.SDK_INT >= 26) {
                ctx.startForegroundService(i);
            } else {
                ctx.startService(i);
            }
        } catch (Exception ignored) {
        }
    }

    private void stopListenService() {
        try {
            getContext().stopService(new android.content.Intent(getContext(), CallListenService.class));
        } catch (Exception ignored) {
        }
    }

    // Android 14 (targetSdk 34): التسجيل الثنائي يرمي SecurityException بصمت —
    // كان يُبتلع في catch فيبدو المستمع مفعّلًا ولا يصل أي حدث. الإصلاح: علم
    // NOT_EXPORTED على API 33+ وإرجاع النتيجة الحقيقية لطبقة الويب.
    // + مستمع هاتفي مباشر (TelephonyCallback/PhoneStateListener) لأن بعض
    // الأجهزة تقيّد بث PHONE_STATE — القناتان معًا مع منع تكرار الإشعار.
    private boolean register() {
        if (listening) return true;
        try {
            Context ctx = getContext();
            receiver = new CallReceiver();
            IntentFilter filter = new IntentFilter(TelephonyManager.ACTION_PHONE_STATE_CHANGED);
            if (Build.VERSION.SDK_INT >= 33) {
                ctx.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                ctx.registerReceiver(receiver, filter);
            }
            registerDirectListener(ctx);
            listening = true;
            return true;
        } catch (Exception e) {
            listening = false;
            return false;
        }
    }

    // القناة المباشرة: رد الرنين من مدير الهاتفية بلا وسيط البث.
    // API 31+ عبر TelephonyCallback، وما قبله عبر PhoneStateListener.
    // الشريحة المزدوجة: التسجيل على كل اشتراك نشط — مستمع الاشتراك الافتراضي
    // وحده لا يوقظه الرنين الوارد على الشريحة الأخرى.
    private void registerDirectListener(Context ctx) {
        try {
            telephonyManager =
                    (android.telephony.TelephonyManager) ctx.getSystemService(Context.TELEPHONY_SERVICE);
            if (telephonyManager == null) return;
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
                            managers.add(
                                    telephonyManager.createForSubscriptionId(
                                            si.getSubscriptionId()));
                        } catch (Exception ignored) {
                        }
                    }
                }
            } catch (Exception ignored) {
            }
            if (managers.isEmpty()) managers.add(telephonyManager);
            for (android.telephony.TelephonyManager tm : managers) {
                try {
                    if (Build.VERSION.SDK_INT >= 31) {
                        CallStateCb cb = new CallStateCb(this);
                        telephonyCallbacks.add(cb);
                        tm.registerTelephonyCallback(ctx.getMainExecutor(), cb);
                    } else {
                        android.telephony.PhoneStateListener l =
                                new android.telephony.PhoneStateListener() {
                                    @Override
                                    public void onCallStateChanged(
                                            int state, String incomingNumber) {
                                        handleDirectState(state, incomingNumber);
                                    }
                                };
                        phoneStateListeners.add(l);
                        tm.listen(
                                l, android.telephony.PhoneStateListener.LISTEN_CALL_STATE);
                    }
                } catch (Exception ignored) {
                }
            }
        } catch (Exception ignored) {
        }
    }

    private void handleDirectState(int state, String incomingNumber) {
        if (state == TelephonyManager.CALL_STATE_RINGING) {
            emitRinging(incomingNumber);
        } else {
            emitStateChanged(state, incomingNumber);
        }
    }

    private void emitRinging(String number) {
        String n = number != null ? number : "";
        // منع التكرار المشترك مع مسارات الخلفية (خدمة/مستقبل manifest)
        if (!CallListenCore.checkAndMark(n.isEmpty() ? "__lookup__" : n)) return;
        if (n.isEmpty()) n = queryLastIncomingNumber();
        emitRingingToJs(n);
        // النافذة العائمة فوق شاشة الاتصال (إن مُنح الإذن) — وإلا تكتفي نافذة التطبيق
        showCallOverlay(n);
        // إشعار مكالمة بملء الشاشة: يوقظ الشاشة المقفلة/المطفأة (العائمة لا تُرى هناك)
        showRingNotification(n);
    }

    // تبليغ طبقة الويب فقط (يستخدمه مسار الخلفية عبر النواة — بلا عائمة/إشعار مكرر)
    void emitRingingToJs(String number) {
        try {
            String n = number != null ? number : "";
            JSObject data = new JSObject();
            data.put("state", TelephonyManager.EXTRA_STATE_RINGING);
            data.put("number", n);
            notifyListeners("incomingCall", data);
        } catch (Exception ignored) {
        }
    }

    private void emitStateChanged(int state, String number) {
        // انتهت المكالمة (IDLE) → إخفاء العائمة إن بقيت
        if (state == TelephonyManager.CALL_STATE_IDLE) {
            hideCallOverlay();
        }
        JSObject data = new JSObject();
        data.put("state", String.valueOf(state));
        data.put("number", number != null ? number : "");
        notifyListeners("callStateChanged", data);
    }

    // رد API 31+ — صنف مستقل يُحمّل فقط على الأجهزة الحديثة (تحميل الأصناف كسول)
    private static class CallStateCb extends android.telephony.TelephonyCallback
            implements android.telephony.TelephonyCallback.CallStateListener {
        private final java.lang.ref.WeakReference<CallStatePlugin> ref;

        CallStateCb(CallStatePlugin p) {
            ref = new java.lang.ref.WeakReference<>(p);
        }

        @Override
        public void onCallStateChanged(int state) {
            CallStatePlugin p = ref.get();
            if (p == null) return;
            // النسخة أحادية المعامل (رقم فارغ → fallback سجل المكالمات داخل emitRinging)
            p.handleDirectState(state, "");
        }
    }

    private void unregister() {
        if (!listening) return;
        try {
            getContext().unregisterReceiver(receiver);
        } catch (Exception ignored) {
        }
        try {
            if (telephonyManager != null) {
                if (Build.VERSION.SDK_INT >= 31) {
                    for (android.telephony.TelephonyCallback cb : telephonyCallbacks) {
                        try {
                            telephonyManager.unregisterTelephonyCallback(cb);
                        } catch (Exception ignored) {
                        }
                    }
                } else {
                    for (android.telephony.PhoneStateListener l : phoneStateListeners) {
                        try {
                            telephonyManager.listen(
                                    l, android.telephony.PhoneStateListener.LISTEN_NONE);
                        } catch (Exception ignored) {
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        telephonyCallbacks.clear();
        phoneStateListeners.clear();
        telephonyManager = null;
        hideCallOverlay();
        listening = false;
    }

    @Override
    protected void handleOnDestroy() {
        // إلغاء تسجيل السياق فقط — الخدمة الأمامية تبقى (هي التي تحمي بعد القتل).
        // إيقاف الميزة من المفتاح (stopListening) هو ما يوقف الخدمة.
        unregister();
        CallListenCore.setLive(null);
    }

    class CallReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            if (!TelephonyManager.ACTION_PHONE_STATE_CHANGED.equals(intent.getAction())) return;
            String state = intent.getStringExtra(TelephonyManager.EXTRA_STATE);
            String number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER);
            // بعض الأجهزة تُفرغ الرقم من البث — احتياط: آخر وارد من سجل المكالمات (20 ثانية)
            if ((number == null || number.isEmpty()) && TelephonyManager.EXTRA_STATE_RINGING.equals(state)) {
                number = queryLastIncomingNumber();
            }
            JSObject data = new JSObject();
            data.put("state", state != null ? state : "");
            data.put("number", number != null ? number : "");
            if (TelephonyManager.EXTRA_STATE_RINGING.equals(state)) {
                // عبر الموحّد لمنع التكرار مع القناة المباشرة (نفس الرقم/10 ثوانٍ)
                emitRinging(number);
            } else {
                notifyListeners("callStateChanged", data);
            }
        }
    }

    // ── النافذة العائمة فوق شاشة الاتصال (TYPE_APPLICATION_OVERLAY من 26، TYPE_PHONE قبلها) ──
    private int dp(int v) {
        try {
            float d = getContext().getResources().getDisplayMetrics().density;
            return Math.round(v * d);
        } catch (Exception e) {
            return v;
        }
    }

    private void showCallOverlay(String number) {
        try {
            final Context ctx = getContext();
            if (Build.VERSION.SDK_INT >= 23
                    && !android.provider.Settings.canDrawOverlays(ctx)) {
                return;
            }
            hideCallOverlay();
            final String n = number != null ? number : "";
            android.widget.LinearLayout root = new android.widget.LinearLayout(ctx);
            root.setOrientation(android.widget.LinearLayout.VERTICAL);
            root.setLayoutDirection(android.view.View.LAYOUT_DIRECTION_RTL);
            int pad = dp(16);
            root.setPadding(pad, pad, pad, pad);
            android.graphics.drawable.GradientDrawable bg =
                    new android.graphics.drawable.GradientDrawable();
            bg.setColor(0xFF1F2937);
            bg.setCornerRadius(dp(16));
            bg.setStroke(dp(1), 0xFF10B981);
            root.setBackground(bg);

            android.widget.TextView title = new android.widget.TextView(ctx);
            title.setText("\uD83D\uDCDE \u0645\u0643\u0627\u0644\u0645\u0629 \u0648\u0627\u0631\u062F\u0629 — MTE");
            title.setTextColor(0xFFFFFFFF);
            title.setTextSize(15);
            title.setTypeface(null, android.graphics.Typeface.BOLD);
            root.addView(title);

            android.widget.TextView num = new android.widget.TextView(ctx);
            num.setText(n.isEmpty() ? "???" : n);
            num.setTextColor(0xFFFFFFFF);
            num.setTextSize(24);
            num.setTypeface(null, android.graphics.Typeface.BOLD);
            num.setPadding(0, dp(4), 0, dp(10));
            root.addView(num);

            android.widget.LinearLayout row = new android.widget.LinearLayout(ctx);
            row.setOrientation(android.widget.LinearLayout.HORIZONTAL);
            row.setLayoutDirection(android.view.View.LAYOUT_DIRECTION_RTL);

            android.widget.Button create = new android.widget.Button(ctx);
            create.setText("\uD83D\uDEF5 \u0625\u0646\u0634\u0627\u0621 \u062F\u0644\u064A\u0641\u0631\u064A");
            create.setTextColor(0xFFFFFFFF);
            create.setBackgroundColor(0xFF059669);
            android.widget.LinearLayout.LayoutParams cp =
                    new android.widget.LinearLayout.LayoutParams(
                            0,
                            android.widget.LinearLayout.LayoutParams.WRAP_CONTENT,
                            1f);
            cp.setMargins(0, 0, dp(8), 0);
            create.setLayoutParams(cp);
            create.setOnClickListener(
                    new android.view.View.OnClickListener() {
                        @Override
                        public void onClick(android.view.View v) {
                            // الرد أولًا ثم فتح الطلب — تجربة المطعم: "أهلًا، طلبك؟"
                            tryAnswerCall();
                            pendingDeliveryNumber = n;
                            launchAppForDelivery(n);
                            hideCallOverlay();
                        }
                    });

            android.widget.Button ignore = new android.widget.Button(ctx);
            ignore.setText("\u2715");
            ignore.setTextColor(0xFFFFFFFF);
            ignore.setBackgroundColor(0xFF4B5563);
            ignore.setOnClickListener(
                    new android.view.View.OnClickListener() {
                        @Override
                        public void onClick(android.view.View v) {
                            hideCallOverlay();
                        }
                    });

            row.addView(create);
            row.addView(ignore);
            root.addView(row);

            int type =
                    Build.VERSION.SDK_INT >= 26
                            ? android.view.WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                            : android.view.WindowManager.LayoutParams.TYPE_PHONE;
            android.view.WindowManager.LayoutParams params =
                    new android.view.WindowManager.LayoutParams(
                            android.view.WindowManager.LayoutParams.MATCH_PARENT,
                            android.view.WindowManager.LayoutParams.WRAP_CONTENT,
                            type,
                            android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                                    | android.view.WindowManager.LayoutParams
                                            .FLAG_NOT_TOUCH_MODAL,
                            android.graphics.PixelFormat.TRANSLUCENT);
            params.gravity =
                    android.view.Gravity.TOP | android.view.Gravity.CENTER_HORIZONTAL;
            params.y = dp(90);
            try {
                params.setTitle("MTE Incoming Call");
            } catch (Exception ignored) {
            }
            overlayWindowManager =
                    (android.view.WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
            overlayView = root;
            overlayWindowManager.addView(root, params);
            // أمان: إخفاء تلقائي بعد دقيقة مهما حدث
            root.postDelayed(
                    new Runnable() {
                        @Override
                        public void run() {
                            try {
                                hideCallOverlay();
                            } catch (Exception ignored) {
                            }
                        }
                    },
                    60000);
        } catch (Exception ignored) {
        }
    }

    private void hideCallOverlay() {
        try {
            if (overlayWindowManager != null && overlayView != null) {
                try {
                    overlayWindowManager.removeView(overlayView);
                } catch (Exception ignored) {
                }
            }
        } catch (Exception ignored) {
        }
        overlayView = null;
        cancelRingNotification();
    }

    // ── إشعار مكالمة واردة بملء الشاشة (للشاشة المقفلة/المطفأة) ──
    private static final int CALL_NOTIFY_ID = 1001;

    private void showRingNotification(String number) {
        try {
            final Context ctx = getContext();
            // أندرويد 13+: بلا إذن الإشعارات يُتجاهل — يُطلب من الواجهة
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
            android.content.Intent intent =
                    new android.content.Intent(ctx, com.mte.systems.MainActivity.class);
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
            // الرقم المعلق أيضًا: الضغط يفتح التطبيق فيجده المسار المعتاد
            pendingDeliveryNumber = n;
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

    private void cancelRingNotification() {
        try {
            android.app.NotificationManager nm =
                    (android.app.NotificationManager)
                            getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(CALL_NOTIFY_ID);
        } catch (Exception ignored) {
        }
    }

    // زر العائمة: إحضار التطبيق وتمرير الرقم عبر Intent يُستقبل في handleOnNewIntent
    private void launchAppForDelivery(String number) {
        try {
            Context ctx = getContext();
            android.content.Intent intent =
                    ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
            if (intent == null) {
                intent = new android.content.Intent(ctx, com.mte.systems.MainActivity.class);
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

    @Override
    protected void handleOnNewIntent(android.content.Intent intent) {
        super.handleOnNewIntent(intent);
        try {
            if (intent != null && "com.mte.DELIVERY_CALL".equals(intent.getAction())) {
                String n = intent.getStringExtra("mte_delivery_number");
                pendingDeliveryNumber = n != null ? n : "";
                JSObject data = new JSObject();
                data.put("number", pendingDeliveryNumber);
                notifyListeners("pendingDelivery", data);
            }
        } catch (Exception ignored) {
        }
    }

    @PluginMethod
    public void getPendingDelivery(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("number", pendingDeliveryNumber != null ? pendingDeliveryNumber : "");
        call.resolve(ret);
    }

    @PluginMethod
    public void clearPendingDelivery(PluginCall call) {
        pendingDeliveryNumber = null;
        try {
            call.resolve(new JSObject());
        } catch (Exception ignored) {
        }
    }

    // إخفاء العائمة من طبقة الويب (زر الإنشاء داخل التطبيق يخفي الاثنين معًا)
    @PluginMethod
    public void dismissOverlay(PluginCall call) {
        try {
            hideCallOverlay();
            call.resolve(new JSObject());
        } catch (Exception e) {
            call.reject("DISMISS_FAILED", e.getMessage());
        }
    }

    // الرد التلقائي على الرنين (أندرويد 8+ عبر TelecomManager — يتطلب ANSWER_PHONE_CALLS)
    private boolean tryAnswerCall() {
        boolean ok = false;
        try {
            if (Build.VERSION.SDK_INT < 26) return false;
            android.telecom.TelecomManager tm =
                    (android.telecom.TelecomManager)
                            getContext().getSystemService(Context.TELECOM_SERVICE);
            if (tm == null) return false;
            tm.acceptRingingCall();
            ok = true;
        } catch (Exception e) {
            ok = false;
        }
        if (ok) cancelRingNotification();
        return ok;
    }

    @PluginMethod
    public void answerCall(PluginCall call) {
        try {
            if (tryAnswerCall()) {
                call.resolve(new JSObject());
            } else {
                call.reject("ANSWER_FAILED", "تعذر الرد التلقائي (أندرويد 8+ وإذن الرد)");
            }
        } catch (Exception e) {
            call.reject("ANSWER_FAILED", e.getMessage());
        }
    }

    // أفضل جهد: رقم آخر مكالمة واردة خلال 20 ثانية (يتطلب READ_CALL_LOG الممنوح)
    private String queryLastIncomingNumber() {
        android.database.Cursor c = null;
        try {
            c = getContext().getContentResolver().query(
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
}

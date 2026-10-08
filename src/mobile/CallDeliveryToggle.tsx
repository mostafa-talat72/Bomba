import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { isNativeAndroid } from './isNative';
import { isCallDeliveryEnabled, setCallDeliveryEnabled } from './callDelivery';
import {
  isCallStateAvailable,
  startCallListeningDetailed,
  stopCallListening,
  getCallPermissions,
  openAppSettings,
  getSystemExtras,
  requestOverlayPermission,
  requestBatteryUnrestricted,
  requestPerms,
} from './callState';
import { safeGet, safeSet } from '../utils/safeStorage';

const RATIONALE_KEY = 'mte.permRationaleDone';

/**
 * مفتاح "تنبيه مكالمة الدليفري" — التدفق الاحترافي الكامل:
 * 1) شرح سبب كل إذن (rationale) قبل أول طلب.
 * 2) طلب النظام ثم عرض حالة كل إذن (ممنوح/مرفوض).
 * 3) عند الرفض الدائم: زر يفتح إعدادات التطبيق مباشرة.
 * 4) تحديث الحالات تلقائيًا عند العودة من الإعدادات.
 * + زر تجربة + سجل تشخيص حي.
 */
const CallDeliveryToggle: React.FC<{ userId: string }> = ({ userId }) => {
  const { t } = useTranslation();
  const [on, setOn] = useState(() => isCallDeliveryEnabled(userId));
  const [status, setStatus] = useState('');
  const [testing, setTesting] = useState(false);
  const [diag, setDiag] = useState('');
  const [perms, setPerms] = useState<{ phoneState: string; callLog: string; answerCalls?: string; notifications?: string } | null>(null);
  const [extras, setExtras] = useState<{ overlay: boolean; batteryUnrestricted: boolean } | null>(null);
  const [needRationale, setNeedRationale] = useState(() => {
    try {
      return safeGet(RATIONALE_KEY) !== '1';
    } catch {
      return true;
    }
  });

  const refreshPerms = useCallback(async () => {
    try {
      const p = await getCallPermissions();
      if (p) setPerms(p);
    } catch {}
    try {
      const e = await getSystemExtras();
      if (e) setExtras(e);
    } catch {}
  }, []);

  // بدء تلقائي: مُنح الإذنان والمفتاح مفعّل والتفعيل السابق فاشل/غائب
  // (يغني عن إعادة التشغيل بعد المنح اليدوي من الإعدادات)
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (!on) {
      autoStartedRef.current = false;
      return;
    }
    if (!perms) return;
    if (perms.phoneState !== 'GRANTED' || perms.callLog !== 'GRANTED') {
      autoStartedRef.current = false;
      return;
    }
    if (autoStartedRef.current) return;
    let wasOk = false;
    try {
      const a = safeGet('mte.lastActivation');
      if (a) wasOk = !!JSON.parse(a)?.ok;
    } catch {}
    if (wasOk) {
      autoStartedRef.current = true;
      return;
    }
    autoStartedRef.current = true;
    void activate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, perms]);

  useEffect(() => {
    void refreshPerms();
    const onVis = () => {
      // العودة من الإعدادات/المهام → أعد قراءة الأذونات فورًا
      try {
        if (document.visibilityState === 'visible') void refreshPerms();
      } catch {}
    };
    document.addEventListener('visibilitychange', onVis);
    const read = () => {
      try {
        const ev = safeGet('mte.lastSysEvent');
        const act = safeGet('mte.lastActivation');
        const sock = safeGet('mte.lastSockEmit');
        const sockErr = safeGet('mte.sockErr');
        let s = '';
        if (sockErr) {
          try {
            const e = JSON.parse(sockErr);
            const when = e?.at ? new Date(e.at).toLocaleTimeString('ar-EG') : '';
            s += e?.ok ? `القناة: 🟢 متصلة ${when}\n` : `القناة: 🔴 ${String(e?.msg || 'فشل')} ${when}\n`;
          } catch {}
        }
        if (act) {
          try {
            const a = JSON.parse(act);
            const when = a?.at ? new Date(a.at).toLocaleTimeString('ar-EG') : '';
            s += `آخر تفعيل: ${a?.ok ? '✅' : '❌'} ${String(a?.reason || '')} ${when}\n`;
          } catch {}
        }
        if (sock) {
          try {
            const e = JSON.parse(sock);
            const when = e?.at ? new Date(e.at).toLocaleTimeString('ar-EG') : '';
            s += `آخر إرسال: ${String(e?.type || '?')} ${e?.connected ? '✅ متصل' : '❌ غير متصل'} ${when}\n`;
          } catch {}
        }
        if (ev) {
          try {
            const e = JSON.parse(ev);
            const when = e?.at ? new Date(e.at).toLocaleTimeString('ar-EG') : '';
            s += `آخر حدث نظام: ${String(e?.state || '?')} ${String(e?.number || '')} ${when}`;
          } catch {}
        }
        if (!s) s = 'لا أحداث بعد — فعّل المفتاح ثم اتصل بالهاتف';
        setDiag(s);
      } catch {}
    };
    read();
    const id = setInterval(read, 2000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      clearInterval(id);
    };
  }, [refreshPerms]);

  if (!isNativeAndroid() || !userId) return null;

  const activate = async () => {
    if (!isCallStateAvailable()) {
      setStatus('❌ الإضافة الأصلية غير موجودة — أعد تثبيت التطبيق من أحدث APK');
      return;
    }
    setStatus('⏳ جارٍ تفعيل مستمع المكالمات...');
    const r = await startCallListeningDetailed();
    // إذن الرد يُطلب منفصلًا (الدفعة الثلاثية تفشل ذريًا على بعض الأجهزة)
    // ثم إذن الإشعارات (للشاشة المقفلة) — كل على حدة
    try {
      const g = await getCallPermissions();
      if (g && g.answerCalls !== 'GRANTED' && g.answerCalls !== 'UNSUPPORTED') {
        await requestPerms(['answer-calls']);
      }
      const g2 = await getCallPermissions();
      if (g2 && g2.notifications !== 'GRANTED') {
        await requestPerms(['notifications']);
      }
    } catch {}
    try {
      safeSet('mte.lastActivation', JSON.stringify({ ok: r.ok, reason: r.reason, at: Date.now() }));
    } catch {}
    setStatus(r.ok ? '✅ مستمع المكالمات نشط' : `❌ فشل التفعيل: ${r.reason}`);
    await refreshPerms();
  };

  // طلب إذن واحد بالاسم من داخل التطبيق (زر "طلب" بجانب كل إذن مرفوض)
  const requestOne = async (alias: string) => {
    setStatus(`⏳ طلب الإذن (${alias})...`);
    try {
      await requestPerms([alias]);
    } catch {}
    await refreshPerms();
    try {
      const g = await getCallPermissions();
      const key =
        alias === 'phone-state'
          ? 'phoneState'
          : alias === 'call-log'
            ? 'callLog'
            : alias === 'answer-calls'
              ? 'answerCalls'
              : 'notifications';
      const granted = g && (g as any)[key] === 'GRANTED';
      setStatus(
        granted
          ? `✅ تم منح الإذن (${alias})`
          : '⚠️ لم يظهر حوار النظام أو رُفض — الإذن مرفوض نهائيًا: استخدم زر الإعدادات بالأسفل'
      );
    } catch {}
  };

  const toggle = async () => {
    const next = !on;
    setOn(next);
    setCallDeliveryEnabled(userId, next);
    setStatus('');
    if (next) {
      await activate();
    } else {
      try {
        await stopCallListening();
      } catch {}
    }
  };

  // أول تفعيل: اشرح أولًا (المعيار الاحترافي)، ثم اطلب — لا تفاجئ المستخدم بحوار النظام
  const acceptRationale = async () => {
    try {
      safeSet(RATIONALE_KEY, '1');
    } catch {}
    setNeedRationale(false);
    if (!on) {
      setOn(true);
      setCallDeliveryEnabled(userId, true);
    }
    await activate();
  };

  const testAlert = () => {
    setTesting(true);
    setStatus('');
    try {
      window.dispatchEvent(
        new CustomEvent('mte:test-incoming-call', { detail: { number: '01012345678' } })
      );
      setStatus('📞 أُرسلت مكالمة تجريبية — إن ظهرت النافذة فالسلسلة سليمة والمشكلة في استقبال الشبكة الأصلية');
    } catch {
      setStatus('❌ تعذر إرسال التجربة');
    } finally {
      setTimeout(() => setTesting(false), 1000);
    }
  };

  const permRow = (label: string, value: string | undefined, alias?: string) => {
    const v = String(value || 'UNKNOWN');
    const ok = v === 'GRANTED';
    const unsupported = v === 'UNSUPPORTED';
    const notAsked = v === 'PROMPT' || v === 'PROMPT_WITH_RATIONALE' || v === 'UNKNOWN';
    return (
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-white dark:bg-gray-800 mt-1">
        <span className="text-xs text-gray-700 dark:text-gray-200 flex-1">{label}</span>
        {!ok && !unsupported && alias ? (
          <button
            type="button"
            onClick={() => void requestOne(alias)}
            className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
          >
            طلب
          </button>
        ) : null}
        <span className={`text-xs font-bold ${ok ? 'text-emerald-600' : unsupported ? 'text-gray-400' : notAsked ? 'text-amber-600' : 'text-red-600'}`}>
          {ok ? '✅ ممنوح' : unsupported ? '📵 غير مدعوم (أقل من أندرويد 8)' : notAsked ? '⏳ لم يُطلب' : '❌ مرفوض'}
        </span>
      </div>
    );
  };

  const anyDenied =
    perms &&
    (perms.phoneState === 'DENIED' ||
      perms.callLog === 'DENIED' ||
      perms.answerCalls === 'DENIED' ||
      perms.notifications === 'DENIED');

  return (
    <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded-lg mt-4">
      <div className="text-xs font-bold text-gray-500 dark:text-gray-400 mb-2">
        {t('mobile.callDelivery.section', 'مكالمات الدليفري (تطبيق الهاتف فقط)')}
      </div>
      <button
        type="button"
        onClick={toggle}
        className="w-full flex items-center justify-between px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
      >
        <span className="text-sm font-medium text-gray-700 dark:text-gray-200">
          {t('mobile.callDelivery.toggle', 'تنبيه إنشاء دليفري عند ورود مكالمة')}
        </span>
        <span
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
            on ? 'bg-emerald-500' : 'bg-gray-300 dark:bg-gray-600'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
              on ? 'translate-x-4 rtl:-translate-x-4' : 'translate-x-0.5 rtl:-translate-x-0.5'
            }`}
          />
        </span>
      </button>
      <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
        {t('mobile.callDelivery.hint', 'عند رنين الهاتف والتطبيق مفتوح سيُقترح إنشاء طلب دليفري برقم المتصل — وأنت تكمل الباقي.')}
      </p>
      <p className="text-[11px] text-emerald-700 dark:text-emerald-300 mt-1 font-bold">
        🛡️ الحماية الدائمة: تعمل الميزة حتى بعد إغلاق التطبيق بالسحب (خدمة أمامية + تنبيه ملء الشاشة) — الإيقاف من هذا المفتاح فقط.
      </p>

      {needRationale && (
        <div className="mt-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-3">
          <p className="text-xs font-bold text-amber-800 dark:text-amber-200 mb-1">📋 لماذا يحتاج التطبيق هذين الإذنين؟</p>
          <p className="text-xs text-amber-700 dark:text-amber-300">• <b>الهاتف</b>: ليشعر بلحظة الرنين فقط.</p>
          <p className="text-xs text-amber-700 dark:text-amber-300">• <b>سجل المكالمات</b>: لقراءة رقم المتصل واقتراحه في طلب الدليفري.</p>
          <p className="text-xs text-amber-700 dark:text-amber-300">• <b>الرد على المكالمات</b>: للرد التلقائي لحظة ضغط "إنشاء دليفري".</p>
          <p className="text-xs text-amber-700 dark:text-amber-300">• <b>الإشعارات</b>: لتنبيه ملء الشاشة وإيقاظ الشاشة المقفلة.</p>
          <p className="text-xs text-amber-700 dark:text-amber-300">لا تسجيل ولا تنصت — الرقم يُستخدم لملء الطلب فقط.</p>
          <button
            type="button"
            onClick={acceptRationale}
            className="mt-2 w-full px-3 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-sm font-bold transition-colors"
          >
            فهمت — اطلب الأذونات وفعّل التنبيه
          </button>
        </div>
      )}

      {perms && (
        <div className="mt-2">
          {permRow('📞 إذن الهاتف (رصد الرنين)', perms.phoneState, 'phone-state')}
          {permRow('📒 إذن سجل المكالمات (رقم المتصل)', perms.callLog, 'call-log')}
          {permRow('📲 إذن الرد التلقائي (الرد عند الإنشاء)', perms.answerCalls, 'answer-calls')}
          {permRow('🔔 إذن الإشعارات (التنبيه والشاشة المقفلة)', perms.notifications, 'notifications')}
        </div>
      )}

      {extras && (
        <div className="mt-2 rounded-lg border border-blue-200 dark:border-blue-800 p-2">
          <p className="text-xs font-bold text-blue-700 dark:text-blue-300 mb-1">⚙️ إعدادات مساعدة (اختيارية)</p>
          <div className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-white dark:bg-gray-800">
            <span className="text-xs text-gray-700 dark:text-gray-200">🔋 بطارية غير مقيدة</span>
            <span className={`text-xs font-bold ${extras.batteryUnrestricted ? 'text-emerald-600' : 'text-amber-600'}`}>
              {extras.batteryUnrestricted ? '✅ مفعّلة' : '⏳ مقيدة'}
            </span>
          </div>
          {!extras.batteryUnrestricted && (
            <button
              type="button"
              onClick={() => void requestBatteryUnrestricted().then(() => refreshPerms())}
              className="mt-1 w-full px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
            >
              طلب عدم تقييد البطارية
            </button>
          )}
          <div className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-white dark:bg-gray-800 mt-1">
            <span className="text-xs text-gray-700 dark:text-gray-200">🪟 الظهور فوق التطبيقات</span>
            <span className={`text-xs font-bold ${extras.overlay ? 'text-emerald-600' : 'text-amber-600'}`}>
              {extras.overlay ? '✅ ممنوح' : '⏳ غير ممنوح'}
            </span>
          </div>
          {!extras.overlay && (
            <button
              type="button"
              onClick={() => void requestOverlayPermission().then(() => refreshPerms())}
              className="mt-1 w-full px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
            >
              منح الظهور فوق التطبيقات
            </button>
          )}
        </div>
      )}

      {anyDenied && (
        <button
          type="button"
          onClick={() => void openAppSettings()}
          className="mt-2 w-full px-3 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-bold transition-colors"
        >
          ⚙️ فتح إعدادات التطبيق لمنح الإذن المرفوض
        </button>
      )}

      {status ? (
        <p className="text-xs font-bold mt-2 text-gray-700 dark:text-gray-200">{status}</p>
      ) : null}
      <pre
        dir="ltr"
        className="text-[11px] mt-2 whitespace-pre-wrap text-gray-600 dark:text-gray-300 bg-white dark:bg-gray-800 rounded-lg px-2 py-1.5"
      >
        {diag}
      </pre>
      {on ? (
        <button
          type="button"
          onClick={testAlert}
          disabled={testing}
          className="mt-2 w-full px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-bold transition-colors"
        >
          {testing ? '...' : '📞 تجربة التنبيه الآن'}
        </button>
      ) : null}
    </div>
  );
};

export default CallDeliveryToggle;

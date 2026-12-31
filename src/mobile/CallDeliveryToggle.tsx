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
import { getLocaleFromLanguage } from '../utils/localeMapper';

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
  const { t, i18n } = useTranslation();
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
        const loc = getLocaleFromLanguage(i18n.language);
        let s = '';
        if (sockErr) {
          try {
            const e = JSON.parse(sockErr);
            const when = e?.at ? new Date(e.at).toLocaleTimeString(loc) : '';
            s += e?.ok
              ? t('mobile.callDelivery.diag.channelOk', { when })
              : t('mobile.callDelivery.diag.channelFail', {
                  msg: String(e?.msg || t('mobile.callDelivery.diag.failed')),
                  when,
                });
          } catch {}
        }
        if (act) {
          try {
            const a = JSON.parse(act);
            const when = a?.at ? new Date(a.at).toLocaleTimeString(loc) : '';
            s += t('mobile.callDelivery.diag.lastActivation', {
              status: a?.ok ? '✅' : '❌',
              reason: String(a?.reason || ''),
              when,
            });
          } catch {}
        }
        if (sock) {
          try {
            const e = JSON.parse(sock);
            const when = e?.at ? new Date(e.at).toLocaleTimeString(loc) : '';
            s += t('mobile.callDelivery.diag.lastSend', {
              type: String(e?.type || '?'),
              state: e?.connected ? t('mobile.callDelivery.diag.connected') : t('mobile.callDelivery.diag.disconnected'),
              when,
            });
          } catch {}
        }
        if (ev) {
          try {
            const e = JSON.parse(ev);
            const when = e?.at ? new Date(e.at).toLocaleTimeString(loc) : '';
            s += t('mobile.callDelivery.diag.lastSystemEvent', {
              state: String(e?.state || '?'),
              number: String(e?.number || ''),
              when,
            });
          } catch {}
        }
        if (!s) s = t('mobile.callDelivery.diag.noEvents');
        setDiag(s);
      } catch {}
    };
    read();
    const id = setInterval(read, 2000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      clearInterval(id);
    };
  }, [refreshPerms, t, i18n]);

  if (!isNativeAndroid() || !userId) return null;

  const activate = async () => {
    if (!isCallStateAvailable()) {
      setStatus(t('mobile.callDelivery.status.nativeMissing'));
      return;
    }
    setStatus(t('mobile.callDelivery.status.activating'));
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
    setStatus(r.ok ? t('mobile.callDelivery.status.active') : t('mobile.callDelivery.status.failed', { reason: r.reason }));
    await refreshPerms();
  };

  // طلب إذن واحد بالاسم من داخل التطبيق (زر "طلب" بجانب كل إذن مرفوض)
  const requestOne = async (alias: string) => {
    setStatus(t('mobile.callDelivery.status.requestingPermission', { alias }));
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
          ? t('mobile.callDelivery.status.permissionGranted', { alias })
          : t('mobile.callDelivery.status.permissionDenied')
      );
    } catch {}
  };

  const toggle = async () => {
    const next = !on;
    setOn(next);
    setCallDeliveryEnabled(userId, next);
    setStatus('');
    // إيقاظ المراقب ليعيد التهيئة فورًا (بلا إعادة تشغيل التطبيق)
    try {
      window.dispatchEvent(new CustomEvent('mte:call-toggle-changed', { detail: { on: next } }));
    } catch {}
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
      setStatus(t('mobile.callDelivery.status.testSent'));
    } catch {
      setStatus(t('mobile.callDelivery.status.testFailed'));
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
            {t('mobile.callDelivery.request')}
          </button>
        ) : null}
        <span className={`text-xs font-bold ${ok ? 'text-emerald-600' : unsupported ? 'text-gray-400' : notAsked ? 'text-amber-600' : 'text-red-600'}`}>
          {ok
            ? t('mobile.callDelivery.granted')
            : unsupported
              ? t('mobile.callDelivery.unsupportedVersion')
              : notAsked
                ? t('mobile.callDelivery.notRequested')
                : t('mobile.callDelivery.denied')}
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
        {t('mobile.callDelivery.persistentProtection')}
      </p>

      {needRationale && (
        <div className="mt-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-3">
          <p className="text-xs font-bold text-amber-800 dark:text-amber-200 mb-1">{t('mobile.callDelivery.rationaleTitle')}</p>
          <p className="text-xs text-amber-700 dark:text-amber-300">{t('mobile.callDelivery.rationalePhone')}</p>
          <p className="text-xs text-amber-700 dark:text-amber-300">{t('mobile.callDelivery.rationaleCallLog')}</p>
          <p className="text-xs text-amber-700 dark:text-amber-300">{t('mobile.callDelivery.rationaleAnswer')}</p>
          <p className="text-xs text-amber-700 dark:text-amber-300">{t('mobile.callDelivery.rationaleNotifications')}</p>
          <p className="text-xs text-amber-700 dark:text-amber-300">{t('mobile.callDelivery.rationaleNoRecording')}</p>
          <button
            type="button"
            onClick={acceptRationale}
            className="mt-2 w-full px-3 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-sm font-bold transition-colors"
          >
            {t('mobile.callDelivery.acceptRationale')}
          </button>
        </div>
      )}

      {perms && (
        <div className="mt-2">
          {permRow(t('mobile.callDelivery.permPhone'), perms.phoneState, 'phone-state')}
          {permRow(t('mobile.callDelivery.permCallLog'), perms.callLog, 'call-log')}
          {permRow(t('mobile.callDelivery.permAnswer'), perms.answerCalls, 'answer-calls')}
          {permRow(t('mobile.callDelivery.permNotifications'), perms.notifications, 'notifications')}
        </div>
      )}

      {extras && (
        <div className="mt-2 rounded-lg border border-blue-200 dark:border-blue-800 p-2">
          <p className="text-xs font-bold text-blue-700 dark:text-blue-300 mb-1">{t('mobile.callDelivery.extrasTitle')}</p>
          <div className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-white dark:bg-gray-800">
            <span className="text-xs text-gray-700 dark:text-gray-200">{t('mobile.callDelivery.batteryLabel')}</span>
            <span className={`text-xs font-bold ${extras.batteryUnrestricted ? 'text-emerald-600' : 'text-amber-600'}`}>
              {extras.batteryUnrestricted ? t('mobile.callDelivery.batteryUnrestricted') : t('mobile.callDelivery.batteryRestricted')}
            </span>
          </div>
          {!extras.batteryUnrestricted && (
            <button
              type="button"
              onClick={() => void requestBatteryUnrestricted().then(() => refreshPerms())}
              className="mt-1 w-full px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
            >
              {t('mobile.callDelivery.requestBattery')}
            </button>
          )}
          <div className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-white dark:bg-gray-800 mt-1">
            <span className="text-xs text-gray-700 dark:text-gray-200">{t('mobile.callDelivery.overlayLabel')}</span>
            <span className={`text-xs font-bold ${extras.overlay ? 'text-emerald-600' : 'text-amber-600'}`}>
              {extras.overlay ? t('mobile.callDelivery.overlayGranted') : t('mobile.callDelivery.overlayNotGranted')}
            </span>
          </div>
          {!extras.overlay && (
            <button
              type="button"
              onClick={() => void requestOverlayPermission().then(() => refreshPerms())}
              className="mt-1 w-full px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
            >
              {t('mobile.callDelivery.grantOverlay')}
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
          {t('mobile.callDelivery.openSettings')}
        </button>
      )}

      {status ? (
        <p className="text-xs font-bold mt-2 text-gray-700 dark:text-gray-200">{status}</p>
      ) : null}
      <pre
        dir="auto"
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
          {testing ? '...' : t('mobile.callDelivery.testNow')}
        </button>
      ) : null}
    </div>
  );
};

export default CallDeliveryToggle;

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { safeSet } from '../utils/safeStorage';
import { isNativeAndroid } from './isNative';
import JsQrScanner from './JsQrScanner';

/**
 * شاشة الاقتران الأولى لتطبيق الهاتف: مسح باركود الجهاز الرئيسي
 * (أو إدخال العنوان يدويًا) ثم إعادة التحميل للاتصال بالسيرفر.
 * تظهر فقط داخل التطبيق الأصلي عند غياب عنوان السيرفر المحفوظ.
 */
const PairingScreen: React.FC = () => {
  const { t } = useTranslation();
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [jsScan, setJsScan] = useState(false);

  if (!isNativeAndroid()) return null;

  const saveAndReload = async (url: string) => {
    let clean = String(url || '').trim().replace(/\/+$/, '');
    // تساهل: IP بلا بروتوكول → http تلقائيًا
    if (clean && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(clean)) {
      clean = `http://${clean}`;
    }
    if (!/^https?:\/\/.+/.test(clean)) {
      setError(t('mobile.pair.invalid', 'رابط غير صالح — مثال: http://192.168.1.50:5000'));
      return;
    }
    // فحص الاستجابة قبل الحفظ: عنوان لا يرد = دخول مستحيل لاحقًا
    // مرحلتان: قراءة كاملة (cors) ثم إثبات وجود (no-cors) لتشخيص سبب الرفض
    setBusy(true);
    setError('');
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      let mode: 'ok' | 'opaque' | 'dead' = 'dead';
      try {
        const r = await fetch(`${clean}/health`, { signal: ctrl.signal });
        if (r.ok) {
          try { await r.json(); } catch { /* نص عادي يكفي */ }
          mode = 'ok';
        }
      } catch {
        mode = 'dead';
      }
      if (mode === 'dead') {
        // المحاولة الثانية بلا قراءة: opaque تُثبت أن شيئًا يستمع على البورت
        try {
          const ctrl2 = new AbortController();
          const timer2 = setTimeout(() => ctrl2.abort(), 8000);
          await fetch(`${clean}/health`, { mode: 'no-cors', signal: ctrl2.signal });
          clearTimeout(timer2);
          mode = 'opaque';
        } catch {
          mode = 'dead';
        }
      }
      clearTimeout(timer);
      if (mode === 'dead') {
        setError(t('mobile.pair.unreachable', 'السيرفر لا يرد على هذا العنوان — تأكد من نفس الواي فاي وأن البورت 5000 وأن البرنامج يعمل على الرئيسي'));
        return;
      }
      if (mode === 'opaque') {
        setError(t('mobile.pair.blocked', 'السيرفر موجود لكنه يرفض اتصال التطبيق — أعد تشغيل برنامج الرئيسي (تحديث أمني) ثم أعد المحاولة'));
        return;
      }
      try {
        safeSet('bomba_server_url', clean);
      } catch {}
      try {
        window.location.reload();
      } catch {}
    } finally {
      setBusy(false);
    }
  };

  const scan = async () => {
    setError('');
    setBusy(true);
    let playReady = true;
    try {
      const mod: any = await import('@capacitor-mlkit/barcode-scanning');
      const Scanner: any = mod.BarcodeScanner || mod.default?.BarcodeScanner || mod.default;
      if (!Scanner || typeof Scanner.scanBarcode !== 'function') {
        throw new Error('scanner-unavailable');
      }
      try {
        if (typeof Scanner.requestPermissions === 'function') {
          const perm: any = await Scanner.requestPermissions();
          const cam = perm?.camera;
          if (cam && cam !== 'granted' && cam !== 'limited') {
            throw new Error('camera-denied');
          }
        } else if (typeof Scanner.checkPermissions === 'function') {
          const chk: any = await Scanner.checkPermissions();
          if (chk?.camera && chk.camera !== 'granted' && chk.camera !== 'limited') {
            throw new Error('camera-denied');
          }
        }
      } catch (e: any) {
        if (e && (e.message === 'camera-denied' || e.code === 'camera-denied')) throw e;
        // تجاهل فشل فحص الصلاحية نفسه — المسح سيكشف
      }
      // وحدة باركود جوجل تُحمّل عند أول استخدام (تحتاج إنترنت) — ثبّتها أولًا
      // وإلا رمى الأندرويد UNIMPLEMENTED رغم تسجيل الإضافة
      try {
        if (typeof Scanner.installGoogleBarcodeScannerModule === 'function') {
          await Scanner.installGoogleBarcodeScannerModule();
        }
      } catch {
        playReady = false;
      }
      const res: any = await Scanner.scanBarcode({ camera: 'back' });
      const cancelled = res?.cancelled === true;
      if (cancelled) return;
      const raw = String(res?.ScanResult || res?.content || res || '').trim();
      if (!raw) throw new Error('empty');
      // QR الرئيسي قد يكون رابطًا مباشرًا أو Chrome-Intent — نستخرج http(s)
      const m = raw.match(/https?:\/\/[^;\s]+/);
      await saveAndReload(m ? m[0] : raw);
    } catch (e: any) {
      const code = String((e && (e.code || e.message)) || '');
      if (/camera-denied|permission|denied/i.test(code)) {
        setError(t('mobile.pair.cameraDenied', 'تم رفض إذن الكاميرا — فعّله من إعدادات الهاتف ثم أعد المحاولة'));
      } else if (/cancel/i.test(code)) {
        // ألغى المستخدم — بلا رسالة
      } else if (/UNIMPLEMENTED/i.test(code) || !playReady) {
        // ماسح جوجل غير متاح على هذا الجهاز → الماسح الاحتياطي (JS خالص) تلقائيًا
        setBusy(false);
        setJsScan(true);
        return;
      } else {
        setError(`${t('mobile.pair.scanFailed', 'تعذر المسح — أدخل العنوان يدويًا')}${code && code !== 'empty' && code !== 'scanner-unavailable' ? ` (${code.slice(0, 80)})` : ''}`);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center p-6">
      {jsScan ? (
        <JsQrScanner
          onResult={(text) => {
            setJsScan(false);
            const m = String(text || '').match(/https?:\/\/[^;\s]+/);
            void saveAndReload(m ? m[0] : text);
          }}
          onClose={() => {
            setJsScan(false);
            setError(t('mobile.pair.scanFailed', 'تعذر المسح — أدخل العنوان يدويًا'));
          }}
        />
      ) : null}
      <div className="w-full max-w-sm bg-white dark:bg-gray-800 rounded-2xl shadow-xl border border-gray-200 dark:border-gray-700 p-6 text-center">
        <div className="text-5xl mb-3">📱</div>
        <h1 className="text-xl font-extrabold text-gray-900 dark:text-white mb-1">
          {t('mobile.pair.title', 'ربط الهاتف بالجهاز الرئيسي')}
        </h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-5">
          {t('mobile.pair.desc', 'امسح باركود الربط من شاشة الجهاز الرئيسي (بطاقة ربط الهاتف)')}
        </p>
        <button
          onClick={() => void scan()}
          disabled={busy}
          className="w-full py-3 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white font-bold shadow transition-colors mb-3"
        >
          {busy ? '...' : t('mobile.pair.scan', 'مسح الباركود')}
        </button>
        <div className="flex items-center gap-2 my-3">
          <div className="flex-1 h-px bg-gray-200 dark:bg-gray-700" />
          <span className="text-xs text-gray-400">{t('mobile.pair.or', 'أو')}</span>
          <div className="flex-1 h-px bg-gray-200 dark:bg-gray-700" />
        </div>
        <input
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          placeholder="http://192.168.1.50:5000"
          dir="ltr"
          className="w-full border border-gray-300 dark:border-gray-600 rounded-xl px-3 py-2.5 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 outline-none focus:ring-2 focus:ring-orange-400 mb-3 text-center"
        />
        <button
          onClick={() => saveAndReload(manual)}
          className="w-full py-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-100 font-bold transition-colors"
        >
          {t('mobile.pair.save', 'حفظ واتصال')}
        </button>
        {error ? <p className="text-xs text-red-500 font-bold mt-3">{error}</p> : null}
      </div>
    </div>
  );
};

export default PairingScreen;

/** هل يحتاج التطبيق الأصلي شاشة اقتران؟ (بلا عنوان محفوظ) */
export function needsPairing(): boolean {
  try {
    if (!isNativeAndroid()) return false;
    const v = localStorage.getItem('bomba_server_url');
    return !(v && v.trim());
  } catch {
    return false;
  }
}

/** بوابة: تعرض شاشة الاقتران بدل التطبيق عند الحاجة (تطبيق الهاتف فقط). */
export const MobilePairingGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [paired] = React.useState(() => !needsPairing());
  if (!paired) return <PairingScreen />;
  return <>{children}</>;
};

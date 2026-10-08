import React, { useState, useEffect } from 'react';
import { getCallDeliveryTarget, setCallDeliveryTarget, onCallTargetChanged, CallDeliveryTarget } from './callTarget';
import { getSharedSocket, sharedSocketStatus } from '../services/realtime';

/**
 * اختيار وجهة إنشاء دليفري المكالمة — حصري (واحد فقط):
 * 📱 على هذا الهاتف | 🖥️ على الجهاز الرئيسي (تاب جديد).
 * يعمل على كل المنصات (رئيسي + هاتف) ويقرأ/يكتب نفس حقل السيرفر — متزامن دائمًا.
 */
// سطر الاستقبال الأخير (للرئيسي أساسًا: يثبت وصول بث الهاتف من عدمه)
const RxLine: React.FC = () => {
  const [txt, setTxt] = useState('');
  useEffect(() => {
    const read = () => {
      try {
        const raw = localStorage.getItem('mte.lastSockRx');
        if (!raw) {
          setTxt('');
          return;
        }
        const e = JSON.parse(raw);
        const when = e?.at ? new Date(e.at).toLocaleTimeString('ar-EG') : '';
        setTxt(`📥 آخر استقبال: ${String(e?.type || '?')} ${when}`);
      } catch {}
    };
    read();
    const id = setInterval(read, 3000);
    return () => clearInterval(id);
  }, []);
  if (!txt) return null;
  return <div className="text-[11px] font-bold mt-1 text-blue-600 dark:text-blue-300">{txt}</div>;
};

const CallTargetSelect: React.FC = () => {
  const [target, setTarget] = useState<CallDeliveryTarget>('phone');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [sockOk, setSockOk] = useState<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    void getCallDeliveryTarget().then((t) => {
      if (alive) setTarget(t);
    });
    const off = onCallTargetChanged((t) => setTarget(t));
    // نبض حالة الاتصال المشترك (تشخيص المسار اللحظي هاتف↔رئيسي)
    const probe = () => {
      try {
        getSharedSocket();
      } catch {}
      try {
        if (alive) setSockOk(sharedSocketStatus() === 'connected');
      } catch {}
    };
    probe();
    const id = setInterval(probe, 3000);
    const onVis = () => {
      try {
        if (document.visibilityState === 'visible') probe();
      } catch {}
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      try {
        off();
      } catch {}
      try {
        clearInterval(id);
      } catch {}
      try {
        document.removeEventListener('visibilitychange', onVis);
      } catch {}
    };
  }, []);

  const pick = async (t: CallDeliveryTarget) => {
    if (t === target || busy) return;
    setBusy(true);
    setErr('');
    const ok = await setCallDeliveryTarget(t);
    setBusy(false);
    if (ok) {
      setTarget(t);
    } else {
      setErr('تعذر الحفظ — تحقق من الاتصال بالسيرفر');
    }
  };

  const opt = (t: CallDeliveryTarget, icon: string, label: string, hint: string) => (
    <button
      key={t}
      type="button"
      onClick={() => void pick(t)}
      disabled={busy}
      className={`flex-1 px-3 py-2.5 rounded-xl border-2 text-right transition-colors disabled:opacity-50 ${
        target === t
          ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-900/20'
          : 'border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 hover:border-gray-300'
      }`}
    >
      <span className="block text-sm font-bold text-gray-800 dark:text-gray-100">
        {icon} {label} {target === t ? '✅' : ''}
      </span>
      <span className="block text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">{hint}</span>
    </button>
  );

  return (
    <div className="bg-gray-50 dark:bg-gray-700 p-4 rounded-lg">
      <div className="text-xs font-bold text-gray-500 dark:text-gray-400 mb-2">
        🎯 أين يُنشأ دليفري المكالمة؟ (اختيار واحد فقط)
      </div>
      <div className="flex gap-2">
        {opt('phone', '📱', 'على هذا الهاتف', 'النافذة/العائمة ثم صفحة الدليفري هنا')}
        {opt('desktop', '🖥️', 'على الجهاز الرئيسي', 'يفتح تاب دليفري جديد هناك بالبيانات')}
      </div>
      <div className="text-[11px] font-bold mt-2 text-gray-500 dark:text-gray-400">
        القناة اللحظية: {sockOk === null ? '…' : sockOk ? '🟢 متصلة' : '🔴 غير متصلة'}
      </div>
      <RxLine />
      <div className="text-[10px] mt-1 text-gray-400 dark:text-gray-500" dir="ltr">
        build: {(() => { try { return typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : '?'; } catch { return '?'; } })()}
      </div>
      {err ? <p className="text-xs text-red-500 font-bold mt-2">{err}</p> : null}
    </div>
  );
};

export default CallTargetSelect;

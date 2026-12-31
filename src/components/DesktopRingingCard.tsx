import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'react-toastify';
import { isDesktopApp } from '../utils/apiBase';
import { API_BASE_URL } from '../utils/apiBase';
import { useTabs } from '../context/TabsContext';
import { getSharedSocket, noteSockRx } from '../services/realtime';
import { safeSet } from '../utils/safeStorage';

interface RingCall {
  number: string;
  callId: string;
  name: string;
  address: string;
  at: number;
}

// بطاقة جانبية على الرئيسي لحظة رنين هاتف الكاشير (وضع desktop):
// صوت رنين متكرر + الرقم/الاسم + زر إنشاء (يفتح التاب ويأمر الهاتف بالرد) + تجاهل.
// الهاتف يستمر كما هو (عائمة/نافذة) — هذه مساعدة إضافية فقط.
export default function DesktopRingingCard() {
  const { t } = useTranslation();
  const { openTab } = useTabs();
  const [ring, setRing] = useState<RingCall | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  const audioRef = useRef<{ ctx: AudioContext | null; timer: any }>({ ctx: null, timer: null });

  const stopSound = () => {
    try {
      if (audioRef.current.timer) clearInterval(audioRef.current.timer);
    } catch {}
    audioRef.current.timer = null;
    try {
      audioRef.current.ctx?.close?.().catch(() => {});
    } catch {}
    audioRef.current.ctx = null;
  };

  // رنين هاتفي كلاسيكي: نبضتان كل 1.4 ثانية حتى الإيقاف
  const startSound = () => {
    stopSound();
    try {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      if (!AC) return;
      const ctx: AudioContext = new AC();
      audioRef.current.ctx = ctx;
      const beep = (freq: number, at: number, dur = 0.22) => {
        try {
          const o = ctx.createOscillator();
          const g = ctx.createGain();
          o.type = 'sine';
          o.frequency.value = freq;
          const t0 = ctx.currentTime + at;
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.exponentialRampToValueAtTime(0.25, t0 + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
          o.connect(g);
          g.connect(ctx.destination);
          o.start(t0);
          o.stop(t0 + dur + 0.05);
        } catch {}
      };
      const ringOnce = () => {
        beep(950, 0);
        beep(950, 0.32);
      };
      ringOnce();
      audioRef.current.timer = setInterval(() => {
        try {
          if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
          ringOnce();
        } catch {}
      }, 1400);
    } catch {}
  };

  useEffect(() => {
    if (!isDesktopApp) return;
    // إخفاء من فاتح التاب (إنشاء الهاتف → تاب مفتوح = البطاقة أدت دورها)
    const onHide = () => {
      stopSound();
      setRing(null);
    };
    window.addEventListener('mte:hide-ringing-card', onHide);
    let off: (() => void) | null = null;
    let timer: any = null;
    try {
      const s = getSharedSocket();
      if (!s) return;
      const handler = async (d: any) => {
        try {
          noteSockRx('phone-ringing');
          const number = String((d && (d as any).number) || '').replace(/\D/g, '');
          if (!number) return;
          const callId = String((d as any)?.callId || `${number}-${Date.now()}`);
          setRing({ number, callId, name: '', address: '', at: Date.now() });
          setLookingUp(true);
          startSound();
          // إيقاف تلقائي بعد 45 ثانية إن لم يُرد
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            setRing(null);
            stopSound();
          }, 45000);
          // بحث بيانات المتصل بتوكن الرئيسي
          try {
            const token = localStorage.getItem('token') || '';
            const res = await fetch(`${API_BASE_URL}/api/delivery-customers/search?q=${encodeURIComponent(number)}`, {
              headers: { Authorization: `Bearer ${token}` },
            });
            const j: any = await res.json().catch(() => null);
            const hit = j?.success && Array.isArray(j.data) && j.data.length > 0 ? j.data[0] : null;
            if (hit) {
              setRing((r) =>
                r && r.callId === callId
                  ? {
                      ...r,
                      name: String((hit as any).customerName || (hit as any).name || ''),
                      address: String((hit as any).address || ''),
                    }
                  : r
              );
            }
          } catch {}
          setLookingUp(false);
        } catch {}
      };
      s.on('delivery:phone-ringing', handler);
      off = () => {
        try {
          s.off('delivery:phone-ringing', handler);
        } catch {}
      };
    } catch {}
    return () => {
      try {
        window.removeEventListener('mte:hide-ringing-card', onHide);
      } catch {}
      try {
        off && off();
      } catch {}
      if (timer) clearTimeout(timer);
      stopSound();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!ring) return null;

  const create = () => {
    try {
      safeSet(
        'mte.pendingDeliveryTab',
        JSON.stringify({ phone: ring.number, customerName: ring.name, address: ring.address, at: Date.now() })
      );
    } catch {}
    try {
      openTab('/delivery');
    } catch {}
    // أمر الهاتف بالرد التلقائي (زر الرئيسي = رد + إنشاء)
    try {
      getSharedSocket()?.emit('delivery:answer-request', { callId: ring.callId, at: Date.now() });
    } catch {}
    // إخفاء نافذة/عائمة الهاتف — الإنشاء تم هنا فلا حاجة لهما هناك
    try {
      getSharedSocket()?.emit('delivery:phone-dismiss', { callId: ring.callId, at: Date.now() });
    } catch {}
    try {
      toast.success(t('toast.callDelivery.answerOpening', { number: ring.number }));
    } catch {}
    stopSound();
    setRing(null);
  };

  const dismiss = () => {
    stopSound();
    setRing(null);
  };

  return (
    <div dir="rtl" className="fixed bottom-4 start-4 z-[2100] w-[320px] max-w-[calc(100vw-2rem)]">
      <div className="rounded-2xl shadow-2xl border-2 border-emerald-500 bg-gray-900 text-white p-4 animate-pulse">
        <div className="text-xs font-bold text-emerald-300 mb-1">📞 مكالمة واردة على هاتف الكاشير</div>
        <div className="text-2xl font-extrabold tracking-wide" dir="ltr" style={{ textAlign: 'right' }}>
          {ring.number}
        </div>
        {lookingUp ? (
          <div className="text-xs text-gray-300 mt-1">{t('callDelivery.searchingCustomer')}</div>
        ) : ring.name || ring.address ? (
          <div className="text-xs text-gray-200 mt-1">
            {ring.name ? <div className="font-bold">{ring.name}</div> : null}
            {ring.address ? <div className="text-gray-300">{ring.address}</div> : null}
          </div>
        ) : (
          <div className="text-xs text-gray-400 mt-1">رقم جديد — سيُسجل كعميل جديد</div>
        )}
        <div className="flex gap-2 mt-3">
          <button
            type="button"
            onClick={create}
            className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-extrabold transition-colors"
          >
            🛵 إنشاء دليفري + رد
          </button>
          <button
            type="button"
            onClick={dismiss}
            className="px-4 py-2.5 rounded-xl bg-gray-700 hover:bg-gray-600 text-white text-sm font-bold transition-colors"
          >
            ✕
          </button>
        </div>
      </div>
    </div>
  );
}

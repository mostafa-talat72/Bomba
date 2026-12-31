import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'react-toastify';
import { useApp } from '../context/AppContext';
import { isNativeAndroid } from './isNative';
import { initCallDeliveryWatcher, isCallDeliveryEnabled } from './callDelivery';
import { getCallDeliveryTarget } from './callTarget';
import { getSharedSocket, noteSockEmit } from '../services/realtime';
import { onAnyCallState, onPendingDelivery, getPendingDelivery, clearPendingDelivery, answerIncomingCall, dismissCallOverlay } from './callState';
import { safeSet } from '../utils/safeStorage';
import { digitsOf } from '../utils/customerLookup';
import { API_BASE_URL } from '../utils/apiBase';
import IncomingCallModal, { useIncomingCaller } from './IncomingCallModal';

/**
 * مراقب مكالمات الدليفري — يعمل فقط داخل تطبيق الهاتف والمفتاح مفعّل للمستخدم.
 * عند الرنين: يجلب بيانات المتصل (بحث العملاء) ويعرض مطالبة إنشاء دليفري —
 * والمستخدم يكمل الباقي بنفسه في صفحة الدليفري.
 */
const CallDeliveryWatcher: React.FC = () => {
  const { t } = useTranslation();
  const { user } = useApp() as any;
  const navigate = useNavigate();
  const userId = String((user as any)?._id || (user as any)?.id || '');
  const { call, setCall, caller, setCaller, lookingUp, setLookingUp } = useIncomingCaller();
  // نبضة إعادة التهيئة عند تبديل المفتاح (تفعيل لاحق بلا إعادة تشغيل)
  const [toggleTick, setToggleTick] = useState(0);

  // بحث العميل برقم المتصل — مشترك بين نافذة التطبيق وزر النافذة العائمة
  const lookupCaller = async (digits: string) => {
    try {
      const token = localStorage.getItem('token') || '';
      const res = await fetch(`${API_BASE_URL}/api/delivery-customers/search?q=${encodeURIComponent(digits)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const j: any = await res.json().catch(() => null);
      const hit = j?.success && Array.isArray(j.data) && j.data.length > 0 ? j.data[0] : null;
      if (hit) {
        return {
          phone: String((hit as any).phone || digits),
          name: String((hit as any).customerName || (hit as any).name || ''),
          address: String((hit as any).address || ''),
        };
      }
    } catch {}
    return { phone: digits, name: '', address: '' };
  };

  // انتقال مباشر لصفحة الدليفري (زر 🛵 في العائمة — المستخدم اختار الإنشاء already)
  const goDelivery = (phone: string, name: string, address: string) => {
    try {
      navigate('/delivery', {
        state: { newDeliveryCall: { phone, customerName: name, address } },
      });
    } catch {}
  };

  // إرسال المكالمة للجهاز الرئيسي (وضع desktop): الرد يبقى، والإنشاء هناك.
  // مع انتظار إيصال السيرفر (6 ثوانٍ): "استلم ✅" تعني الترحيل تم فعلًا.
  const sendToDesktop = (phone: string, name: string, address: string) => {
    try {
      const s = getSharedSocket();
      if (s) {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          noteSockEmit('call-create-NOACK');
          toast.warning(t('toast.callDelivery.noAck'));
        }, 6000);
        try {
          s.emit(
            'delivery:call-create',
            { number: phone, name, address, at: Date.now() },
            (ack: any) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              if (ack && (ack as any).ok) {
                noteSockEmit('call-create-ACK');
                toast.success(t('toast.callDelivery.received'));
              } else {
                noteSockEmit('call-create-NOACK');
                toast.warning(t('toast.callDelivery.noAck'));
              }
            }
          );
          toast.info(t('toast.callDelivery.sending'));
        } catch {
          clearTimeout(timer);
          noteSockEmit('call-create-NOSOCK');
          toast.error(t('toast.callDelivery.serverUnreachable'));
        }
      } else {
        noteSockEmit('call-create-NOSOCK');
        toast.error(t('toast.callDelivery.serverUnreachable'));
      }
    } catch {
      toast.error(t('toast.callDelivery.sendFailed'));
    }
  };

  // قرار الوجهة لحظة الضغط (مقروء من الكاش الفوري بعد أول جلب)
  const routeDelivery = async (phone: string, name: string, address: string) => {
    const t = await getCallDeliveryTarget();
    if (t === 'desktop') sendToDesktop(phone, name, address);
    else goDelivery(phone, name, address);
  };

  useEffect(() => {
    const h = () => setToggleTick((t) => t + 1);
    window.addEventListener('mte:call-toggle-changed', h);
    return () => {
      try {
        window.removeEventListener('mte:call-toggle-changed', h);
      } catch {}
    };
  }, []);

  useEffect(() => {
    if (!isNativeAndroid() || !userId || !isCallDeliveryEnabled(userId)) return;
    const handleIncoming = async (info: { number: string }, opts?: { announce?: boolean }) => {
      try {
        setCaller(null);
        setCall({ number: info.number || '' });
        const digits = digitsOf(info.number || '');
        if (!digits) { setLookingUp(false); return; }
        // وضع الرئيسي: إعلان الرنين لحظيًا (بطاقة جانبية + صوت هناك) — بلا انتظار الضغط
        if (opts?.announce) {
          try {
            const t = await getCallDeliveryTarget();
            if (t === 'desktop') {
              const s = getSharedSocket();
              if (s) {
                s.emit('delivery:ringing', { number: digits, callId: `${digits}-${Date.now()}`, at: Date.now() });
                noteSockEmit('ringing');
              } else {
                noteSockEmit('ringing-NOSOCK');
              }
            }
          } catch {}
        }
        setLookingUp(true);
        try {
          setCaller(await lookupCaller(digits));
        } finally {
          setLookingUp(false);
        }
      } catch {}
    };
    // زر العائمة: بحث سريع ثم التوجيه حسب الوجهة (محلي أو رئيسي) + إخفاء نافذة التطبيق إن ظهرت
    const handlePending = async (number: string) => {
      try {
        const digits = digitsOf(number || '');
        if (!digits) return;
        await clearPendingDelivery();
        setCall(null);
        setCaller(null);
        const c = await lookupCaller(digits);
        await routeDelivery(c.phone || digits, c.name, c.address);
      } catch {}
    };
    // تدفئة كاش الوجهة + الاشتراك بتغييرها (من الهاتف أو الرئيسي)
    void getCallDeliveryTarget();
    const cleanup = initCallDeliveryWatcher(userId, (info) => void handleIncoming(info, { announce: true }));
    // أمر الرد من الرئيسي (زر الإنشاء في البطاقة الجانبية): رد نار وانسَ — لا ضرر إن لم ترن
    // + أمر الإخفاء بعد إنشاء الرئيسي: إخفاء النافذة والعائمة معًا
    const offAnswer = (() => {
      try {
        const s = getSharedSocket();
        if (!s) return null;
        const h = () => {
          try {
            void answerIncomingCall();
          } catch {}
        };
        const hd = () => {
          try {
            setCall(null);
            setCaller(null);
            void dismissCallOverlay();
            void clearPendingDelivery();
          } catch {}
        };
        s.on('delivery:answer-now', h);
        s.on('delivery:dismiss-now', hd);
        return () => {
          try {
            s.off('delivery:answer-now', h);
          } catch {}
          try {
            s.off('delivery:dismiss-now', hd);
          } catch {}
        };
      } catch {
        return null;
      }
    })();
    // حدث زر العائمة + سحب احتياطي عند التركيب (حدث فائت أثناء غياب المستمع)
    const offPending = onPendingDelivery((number) => void handlePending(number));
    void (async () => {
      try {
        const missed = await getPendingDelivery();
        if (missed && missed.trim()) void handlePending(missed);
      } catch {}
    })();
    // سجل التشخيص: أي حدث نظام (رنين/رد/إنهاء) يُحفظ لحظيًا لعرضه في الإعدادات
    const offDiag = onAnyCallState((state, number) => {
      try {
        safeSet('mte.lastSysEvent', JSON.stringify({ state, number, at: Date.now() }));
      } catch {}
    });
    // زر "تجربة التنبيه" من الإعدادات: يحقن مكالمة وهمية بنفس المسار الكامل
    // (بحث + نافذة + إنشاء) لعزل عطل الشبكة الأصلية عن عطل السلسلة — بلا إعلان للرئيسي.
    const onTest = (ev: any) => {
      const n = String((ev as any)?.detail?.number || '01012345678');
      void handleIncoming({ number: n }, { announce: false });
    };
    window.addEventListener('mte:test-incoming-call', onTest);
    return () => {
      try {
        window.removeEventListener('mte:test-incoming-call', onTest);
      } catch {}
      try {
        offAnswer && (offAnswer as any)();
      } catch {}
      try {
        (cleanup as any)?.();
      } catch {}
      try {
        offDiag();
      } catch {}
      try {
        offPending();
      } catch {}
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, toggleTick]);

  const ignore = () => {
    setCall(null);
    setCaller(null);
  };

  const create = () => {
    const phone = digitsOf(call?.number || '') || '';
    const c = caller;
    setCall(null);
    setCaller(null);
    // إخفاء العائمة النظامية أيضًا — الضغط من أي جهة يخفي الاثنين معًا
    try {
      void dismissCallOverlay();
    } catch {}
    // الرد التلقائي أولًا (نار وانسَ — التنقل لا ينتظره)، ثم التوجيه حسب الوجهة
    try {
      void answerIncomingCall();
    } catch {}
    void routeDelivery(phone, c?.name || '', c?.address || '');
  };

  if (!call) return null;
  return (
    <IncomingCallModal
      call={call}
      caller={caller}
      lookingUp={lookingUp}
      onCreate={create}
      onIgnore={ignore}
    />
  );
};

export default CallDeliveryWatcher;

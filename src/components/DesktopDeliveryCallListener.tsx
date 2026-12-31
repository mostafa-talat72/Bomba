import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'react-toastify';
import { isDesktopApp } from '../utils/apiBase';
import { useTabs } from '../context/TabsContext';
import { getSharedSocket, noteSockRx } from '../services/realtime';
import { safeSet } from '../utils/safeStorage';

// مستقبل مكالمات الهاتف على برنامج الديسكتوب (الرئيسي فقط):
// عند وصول مكالمة موجهة للرئيسي → تاب دليفري جديد + نموذج معبأ ببيانات المتصل.
export default function DesktopDeliveryCallListener() {
  const { t } = useTranslation();
  const { openTab } = useTabs();

  useEffect(() => {
    if (!isDesktopApp) return;
    let off: (() => void) | null = null;
    try {
      const s = getSharedSocket();
      if (!s) return;
      const handler = (d: any) => {
        try {
          noteSockRx('incoming-call');
          const number = String((d && (d as any).number) || '').replace(/\D/g, '');
          if (!number) return;
          const payload = {
            phone: number,
            customerName: String((d as any)?.name || ''),
            address: String((d as any)?.address || ''),
            at: Date.now(),
          };
          safeSet('mte.pendingDeliveryTab', JSON.stringify(payload));
          try {
            (openTab as (p: string) => void)('/delivery');
          } catch {}
          // التاب فُتح بالبيانات — أخفت بطاقة الرنين الجانبية (أدت دورها)
          try {
            window.dispatchEvent(new Event('mte:hide-ringing-card'));
          } catch {}
          try {
            toast.info(t('toast.callDelivery.incomingCall', { number }));
          } catch {}
        } catch {}
      };
      s.on('delivery:incoming-call', handler);
      off = () => {
        try {
          s.off('delivery:incoming-call', handler);
        } catch {}
      };
    } catch {}
    return () => {
      try {
        off && off();
      } catch {}
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}

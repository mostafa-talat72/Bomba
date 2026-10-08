import { useEffect } from 'react';
import { isNativeApp } from './isNative';

// جسر الشبكة الأصلية (التطبيق فقط):
// WebView لا يطلق حدثي online/offline بموثوقية عند انقطاع الواي فاي لحظيًا،
// بينما إضافة الشبكة الأصلية ترصد وصول الشبكة فعليًا من النظام.
// نترجم حالتها لأحداث النافذة القياسية فيلتقطها useConnectionMonitor
// (فحص /health فوري) وsocket.io (إعادة اتصال + جلب شامل) بلا أي تغيير فيهما.
export default function NetworkBridge() {
  useEffect(() => {
    if (!isNativeApp()) return;
    let remove: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      try {
        const mod: any = await import('@capacitor/network');
        const Network: any = mod.Network || mod.default?.Network || mod.default;
        if (!Network || typeof Network.addListener !== 'function') return;
        const push = (connected: boolean) => {
          try {
            window.dispatchEvent(new Event(connected ? 'online' : 'offline'));
          } catch {}
        };
        try {
          const cur: any = typeof Network.getStatus === 'function' ? await Network.getStatus() : null;
          if (!cancelled && cur && cur.connected === false) push(false);
        } catch {}
        if (cancelled) return;
        const h: any = await Network.addListener('networkStatusChange', (s: any) => {
          push(!!s?.connected);
        });
        remove = () => {
          try {
            h?.remove();
          } catch {}
        };
      } catch {}
    })();
    return () => {
      cancelled = true;
      try {
        remove?.();
      } catch {}
    };
  }, []);
  return null;
}

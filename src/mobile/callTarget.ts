import { api } from '../services/api';

// وجهة إنشاء دليفري المكالمة للمستخدم الحالي — حصري (phone أو desktop)، مخزن سيرفرًا.
// يُقرأ مرة ويُحفظ محليًا؛ أي تغيير (من الهاتف أو الرئيسي) يُبث لحدث نافذة فيلتقطه الكل.
export type CallDeliveryTarget = 'phone' | 'desktop';

let cache: CallDeliveryTarget | null = null;

const readCache = (): CallDeliveryTarget | null => {
  if (cache) return cache;
  try {
    const v = localStorage.getItem('mte.callTarget');
    if (v === 'phone' || v === 'desktop') cache = v;
  } catch {}
  return cache;
};

export async function getCallDeliveryTarget(force = false): Promise<CallDeliveryTarget> {
  if (!force) {
    const c = readCache();
    if (c) return c;
  }
  try {
    const r: any = await api.get('/users/me/call-settings');
    const t = r?.data?.callDeliveryTarget;
    cache = t === 'desktop' ? 'desktop' : 'phone';
  } catch {
    cache = readCache() || 'phone';
  }
  try {
    localStorage.setItem('mte.callTarget', cache || 'phone');
  } catch {}
  return cache || 'phone';
}

export async function setCallDeliveryTarget(target: CallDeliveryTarget): Promise<boolean> {
  if (target !== 'phone' && target !== 'desktop') return false;
  try {
    const r: any = await api.put('/users/me/call-settings', { callDeliveryTarget: target });
    if (r && (r as any).success === false) return false;
  } catch {
    return false;
  }
  cache = target;
  try {
    localStorage.setItem('mte.callTarget', target);
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent('mte:call-target-changed', { detail: { target } }));
  } catch {}
  return true;
}

export function onCallTargetChanged(cb: (target: CallDeliveryTarget) => void): () => void {
  const h = (ev: any) => {
    const t = (ev as any)?.detail?.target;
    if (t === 'phone' || t === 'desktop') {
      cache = t;
      try {
        cb(t);
      } catch {}
    }
  };
  window.addEventListener('mte:call-target-changed', h);
  return () => {
    try {
      window.removeEventListener('mte:call-target-changed', h);
    } catch {}
  };
}

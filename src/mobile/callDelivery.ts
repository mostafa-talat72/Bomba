import { safeGet, safeSet } from '../utils/safeStorage';
import { startCallListening, stopCallListening, onIncomingCall } from './callState';

const keyFor = (userId: string) => `mte.callDelivery.${userId || 'anon'}`;

/** مفتاح الميزة لكل مستخدم (محلي على الجهاز). */
export const isCallDeliveryEnabled = (userId?: string | null): boolean => {
  try {
    if (!userId) return false;
    return safeGet(keyFor(String(userId))) === '1';
  } catch {
    return false;
  }
};

export const setCallDeliveryEnabled = (userId: string, on: boolean): void => {
  try {
    safeSet(keyFor(String(userId || 'anon')), on ? '1' : '0');
  } catch {}
};

export interface IncomingCallInfo {
  number: string;
  at: number;
}

/**
 * بدء مراقبة المكالمات للمستخدم الحالي — يُستدعى مرة واحدة.
 * يُرجع دالة تنظيف. يعمل فقط داخل التطبيق الأصلي والمفتاح مفعّل.
 */
export function initCallDeliveryWatcher(
  userId: string | null | undefined,
  onCall: (info: IncomingCallInfo) => void
): () => void {
  if (!userId || !isCallDeliveryEnabled(userId)) return () => {};
  let off: (() => void) | null = null;
  let cancelled = false;
  (async () => {
    try {
      const ok = await startCallListening();
      if (cancelled) { await stopCallListening().catch(() => {}); return; }
      if (!ok) return;
      off = onIncomingCall((number) => {
        try { onCall({ number, at: Date.now() }); } catch {}
      });
    } catch {}
  })();
  return () => {
    cancelled = true;
    try { off && off(); } catch {}
    void stopCallListening().catch(() => {});
  };
}

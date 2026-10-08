/**
 * غلاف إضافة CallState الأصلية (mobile/plugins-src + install-plugin.js).
 * كل الدوال آمنة خارج التطبيق الأصلي (تُرجع false/no-op).
 */

const plugin = (): any | null => {
  try {
    return (window as any)?.Capacitor?.Plugins?.CallState || null;
  } catch {
    return null;
  }
};

export const isCallStateAvailable = (): boolean => plugin() != null;

/** بدء الاستماع (يطلب أذونات الهاتف أول مرة). يُرجع true عند التفعيل. */
export async function startCallListening(): Promise<boolean> {
  const r = await startCallListeningDetailed();
  return r.ok;
}

/** بدء الاستماع مع سبب الفشل — للتشخيص المرئي في شاشة الإعدادات. */
export async function startCallListeningDetailed(): Promise<{ ok: boolean; reason: string }> {
  try {
    const p = plugin();
    if (!p) return { ok: false, reason: 'الإضافة الأصلية غير موجودة (أعد تثبيت التطبيق)' };
    if (typeof p.startListening !== 'function') return { ok: false, reason: 'دالة الاستماع غير متاحة' };
    const r: any = await p.startListening();
    if (r && (r as any).listening !== false) return { ok: true, reason: '' };
    return { ok: false, reason: 'رفض التسجيل الأصلي' };
  } catch (e: any) {
    return { ok: false, reason: String((e && (e.message || e.code)) || 'خطأ غير معروف') };
  }
}

export async function stopCallListening(): Promise<void> {
  try {
    const p = plugin();
    if (p && typeof p.stopListening === 'function') await p.stopListening();
  } catch {}
}

/** طلب إذن (أو أذونات) بالاسم داخل التطبيق — يُرجع خريطة المنح. */
export async function requestPerms(aliases: string[]): Promise<Record<string, boolean>> {
  try {
    const p = plugin();
    if (!p || typeof p.requestPerms !== 'function') return {};
    const r: any = await p.requestPerms({ aliases });
    const g = (r && (r as any).granted) || {};
    const out: Record<string, boolean> = {};
    for (const a of aliases) out[a] = !!(g as any)[a];
    return out;
  } catch {
    return {};
  }
}
/** اشتراك حدث مكالمة واردة — يُرجع دالة إلغاء الاشتراك. */
export function onIncomingCall(cb: (number: string) => void): () => void {
  try {
    const p = plugin();
    if (!p || typeof p.addListener !== 'function') return () => {};
    const h: any = p.addListener('incomingCall', (e: any) => {
      try { cb(String((e && (e as any).number) || '')); } catch {}
    });
    return () => { try { h && h.remove && h.remove(); } catch {} };
  } catch {
    return () => {};
  }
}

/** اشتراك أي تغير حالة (رنين/رد/إنهاء) — للتشخيص: يثبت وصول أحداث النظام من عدمه. */
export function onAnyCallState(cb: (state: string, number: string) => void): () => void {
  try {
    const p = plugin();
    if (!p || typeof p.addListener !== 'function') return () => {};
    const handlers: any[] = [];
    try {
      handlers.push(p.addListener('incomingCall', (e: any) => {
        try { cb('RINGING', String((e && (e as any).number) || '')); } catch {}
      }));
    } catch {}
    try {
      handlers.push(p.addListener('callStateChanged', (e: any) => {
        try { cb(String((e && (e as any).state) || '?'), String((e && (e as any).number) || '')); } catch {}
      }));
    } catch {}
    return () => {
      for (const h of handlers) {
        try { h && h.remove && h.remove(); } catch {}
      }
    };
  } catch {
    return () => {};
  }
}

export interface CallPermStatus {
  phoneState: string;
  callLog: string;
  answerCalls?: string;
  notifications?: string;
}

/** حالة الأذونات الحالية (GRANTED/DENIED/PROMPT/...) — تُقرأ عند العرض والعودة من الإعدادات. */
export async function getCallPermissions(): Promise<CallPermStatus | null> {
  try {
    const p = plugin();
    if (!p || typeof p.checkStatus !== 'function') return null;
    const r: any = await p.checkStatus();
    return {
      phoneState: String((r && (r as any).phoneState) || 'UNKNOWN'),
      callLog: String((r && (r as any).callLog) || 'UNKNOWN'),
      answerCalls: String((r && (r as any).answerCalls) || 'UNKNOWN'),
      notifications: String((r && (r as any).notifications) || 'UNKNOWN'),
    };
  } catch {
    return null;
  }
}

/** فتح صفحة التطبيق في إعدادات النظام (للرفض الدائم). */
export async function openAppSettings(): Promise<boolean> {
  try {
    const p = plugin();
    if (!p || typeof p.openSettings !== 'function') return false;
    await p.openSettings();
    return true;
  } catch {
    return false;
  }
}

export interface SystemExtras {
  overlay: boolean;
  batteryUnrestricted: boolean;
}

/** الإعدادان الاختياريان: الظهور فوق التطبيقات + بطارية غير مقيدة. */
export async function getSystemExtras(): Promise<SystemExtras | null> {
  try {
    const p = plugin();
    if (!p || typeof p.checkExtras !== 'function') return null;
    const r: any = await p.checkExtras();
    return {
      overlay: !!(r && (r as any).overlay),
      batteryUnrestricted: !!(r && (r as any).batteryUnrestricted),
    };
  } catch {
    return null;
  }
}

/** فتح شاشة منح الظهور فوق التطبيقات. */
export async function requestOverlayPermission(): Promise<boolean> {
  try {
    const p = plugin();
    if (!p || typeof p.requestOverlay !== 'function') return false;
    await p.requestOverlay();
    return true;
  } catch {
    return false;
  }
}

/** طلب عدم تقييد البطارية (حوار النظام). */
export async function requestBatteryUnrestricted(): Promise<boolean> {
  try {
    const p = plugin();
    if (!p || typeof p.requestBattery !== 'function') return false;
    await p.requestBattery();
    return true;
  } catch {
    return false;
  }
}

/** اشتراك حدث "إنشاء دليفري من النافذة العائمة" (زر 🛵 فوق شاشة الاتصال). */
export function onPendingDelivery(cb: (number: string) => void): () => void {
  try {
    const p = plugin();
    if (!p || typeof p.addListener !== 'function') return () => {};
    const h: any = p.addListener('pendingDelivery', (e: any) => {
      try { cb(String((e && (e as any).number) || '')); } catch {}
    });
    return () => { try { h && h.remove && h.remove(); } catch {} };
  } catch {
    return () => {};
  }
}

/** قراءة الرقم المعلق (احتياط: حدث فائت والتطبيق كان مغلق الشاشة). */
export async function getPendingDelivery(): Promise<string> {
  try {
    const p = plugin();
    if (!p || typeof p.getPendingDelivery !== 'function') return '';
    const r: any = await p.getPendingDelivery();
    return String((r && (r as any).number) || '');
  } catch {
    return '';
  }
}

/** مسح الرقم المعلق بعد استهلاكه. */
export async function clearPendingDelivery(): Promise<void> {
  try {
    const p = plugin();
    if (p && typeof p.clearPendingDelivery === 'function') await p.clearPendingDelivery();
  } catch {}
}

/** إخفاء النافذة العائمة النظامية (من زر الإنشاء داخل التطبيق — فيختفي الاثنان معًا). */
export async function dismissCallOverlay(): Promise<void> {
  try {
    const p = plugin();
    if (p && typeof p.dismissOverlay === 'function') await p.dismissOverlay();
  } catch {}
}

/** الرد التلقائي على المكالمة الجارية (أندرويد 8+ وإذن الرد) — نار وانسَ. */
export async function answerIncomingCall(): Promise<boolean> {
  try {
    const p = plugin();
    if (!p || typeof p.answerCall !== 'function') return false;
    await p.answerCall();
    return true;
  } catch {
    return false;
  }
}

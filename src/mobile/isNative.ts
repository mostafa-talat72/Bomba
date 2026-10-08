/**
 * كشف بيئة التشغيل الأصلية (تطبيق الهاتف) — بلا اعتماد بناء جديد.
 * يعمل داخل Capacitor فقط؛ على الويب/الديسكتوب يُرجع false دائمًا.
 */
export const isNativeApp = (): boolean => {
  try {
    const cap = (window as any)?.Capacitor;
    if (!cap) return false;
    if (typeof cap.isNativePlatform === 'function') return cap.isNativePlatform() === true;
    if (typeof cap.getPlatform === 'function') return cap.getPlatform() !== 'web';
    return false;
  } catch {
    return false;
  }
};

export const isNativeAndroid = (): boolean => {
  try {
    const cap = (window as any)?.Capacitor;
    if (!cap || typeof cap.getPlatform !== 'function') return isNativeApp();
    return cap.getPlatform() === 'android';
  } catch {
    return false;
  }
};

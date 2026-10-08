import { useState } from 'react';
import { isNativeAndroid } from './isNative';

// حارس نسخة WebView (التطبيق فقط):
// الواجهة وجسر Capacitor يحتاجان Chromium حديثًا (60+). على أندرويد 5–6 بمحرك
// النظام القديم تظهر شاشة بيضاء صامتة — نعرض التوجيه الصحيح بدل الصمت:
// تحديث "Android System WebView" من المتجر (لا يحتاج تغيير الهاتف).
function webviewMajor(): number {
  try {
    const m = String(navigator.userAgent || '').match(/Chrome\/(\d+)/);
    return m ? parseInt(m[1], 10) : 0;
  } catch {
    return 0;
  }
}

export default function WebViewGuard() {
  const [v] = useState(() => (isNativeAndroid() ? webviewMajor() : 99));
  if (v === 0 || v >= 60) return null;
  return (
    <div
      dir="rtl"
      className="fixed top-0 inset-x-0 z-[10000] bg-red-700 text-white text-xs font-bold px-4 py-2 text-center shadow-lg"
    >
      ⚠️ محرك العرض قديم (Chrome {v}) — حدّث "Android System WebView" من متجر Play ليعمل التطبيق كاملًا
    </div>
  );
}

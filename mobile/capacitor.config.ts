import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.mte.systems',
  appName: 'MTE Systems',
  webDir: '../dist',
  backgroundColor: '#ffffff',
  android: {
    allowMixedContent: false,
    // WebView يعمل على http (LAN) — مسموح لأنه داخل التطبيق فقط
    mixedContentMode: 'never-allow',
  },
  plugins: {
    CallState: {
      // لا إعدادات مطلوبة — الأذونات تُطلب عند أول تشغيل للميزة
    },
    // كل fetch/XHR داخل WebView يمر عبر الشبكة الأصلية — يتجاوز CORS/CORP/PNA
    // (متصفح الهاتف يعمل لأن :3000 نفس المصدر؛ التطبيق أصله http://localhost)
    CapacitorHttp: {
      enabled: true,
    },
  },
};

export default config;

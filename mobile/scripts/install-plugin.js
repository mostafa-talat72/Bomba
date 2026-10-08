/**
 * MTE mobile — تثبيت إضافة CallState الأصلية داخل مشروع الأندرويد.
 *
 * ينسخ CallStatePlugin.java إلى app/src/main/java/com/mte/callstate/
 * ويضيف أذونات المكالمات إلى AndroidManifest.xml
 * ويسجل الإضافة في MainActivity (registerPlugin).
 *
 * الاستخدام: node scripts/install-plugin.js  (بعد npx cap add android)
 */
const fs = require("fs");
const path = require("path");

const mobileDir = path.resolve(__dirname, "..");
const androidDir = path.join(mobileDir, "android");
const appJavaDir = path.join(androidDir, "app", "src", "main", "java", "com", "mte", "callstate");

function log(m) { console.log(`[install-plugin] ${m}`); }
function fail(m) { console.error(`[install-plugin] FAILED: ${m}`); process.exit(1); }

if (!fs.existsSync(androidDir)) {
  fail("android/ غير موجود — نفذ: npm run add:android أولاً");
}

// 1) نسخ ملفات الجافا (الإضافة + النواة + الخدمة + المستقبلان)
const JAVA_FILES = [
  "CallStatePlugin.java",
  "CallListenCore.java",
  "CallListenService.java",
  "CallRingReceiver.java",
  "BootReceiver.java",
];
fs.mkdirSync(appJavaDir, { recursive: true });
for (const f of JAVA_FILES) {
  fs.copyFileSync(
    path.join(mobileDir, "plugins-src", "callstate", f),
    path.join(appJavaDir, f)
  );
}
log("copied CallState java files");

// 2) أذونات AndroidManifest.xml + السماح بـ http المحلي (السيرفر LAN بدون https)
const manifestPath = path.join(androidDir, "app", "src", "main", "AndroidManifest.xml");
let manifest = fs.readFileSync(manifestPath, "utf8");
const perms = [
  '<uses-permission android:name="android.permission.READ_PHONE_STATE" />',
  '<uses-permission android:name="android.permission.READ_CALL_LOG" />',
  '<uses-permission android:name="android.permission.CAMERA" />',
  '<uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />',
  '<uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />',
  '<uses-permission android:name="android.permission.ANSWER_PHONE_CALLS" />',
  '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
  '<uses-permission android:name="android.permission.USE_FULL_SCREEN_INTENT" />',
  '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
  '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_PHONE_CALL" />',
  '<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />',
];
let touched = false;
for (const p of perms) {
  if (!manifest.includes(p.split('"')[1])) {
    manifest = manifest.replace(/<manifest[^>]*>/, (m) => `${m}\n    ${p}`);
    touched = true;
  }
}
if (touched) {
  fs.writeFileSync(manifestPath, manifest);
  log("patched AndroidManifest.xml (permissions)");
} else {
  log("AndroidManifest.xml already patched");
}
if (!/usesCleartextTraffic\s*=\s*"true"/.test(manifest)) {
  manifest = manifest.replace(/<application\b/, '<application\n        android:usesCleartextTraffic="true"');
  fs.writeFileSync(manifestPath, manifest);
  log("patched AndroidManifest.xml (usesCleartextTraffic)");
}

// 2ب) الخدمة الأمامية + مستقبل الرنين (يعمل مقتولًا) + مستقبل الإقلاع
const componentsBlock = `        <service
            android:name="com.mte.callstate.CallListenService"
            android:exported="false"
            android:foregroundServiceType="phoneCall" />
        <receiver
            android:name="com.mte.callstate.CallRingReceiver"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.PHONE_STATE" />
            </intent-filter>
        </receiver>
        <receiver
            android:name="com.mte.callstate.BootReceiver"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
            </intent-filter>
        </receiver>`;
if (!manifest.includes("com.mte.callstate.CallListenService")) {
  if (/<\/application>/.test(manifest)) {
    manifest = manifest.replace(/<\/application>/, `${componentsBlock}\n    </application>`);
    fs.writeFileSync(manifestPath, manifest);
    log("patched AndroidManifest.xml (service + receivers)");
  } else {
    fail("تعذر حقن الخدمة والمستقبلين في AndroidManifest.xml");
  }
} else {
  log("AndroidManifest.xml service already present");
}

// 3) تسجيل الإضافة في MainActivity
const mainPath = path.join(androidDir, "app", "src", "main", "java", "com", "mte", "systems", "MainActivity.java");
if (!fs.existsSync(mainPath)) fail(`MainActivity غير موجود: ${mainPath}`);
let main = fs.readFileSync(mainPath, "utf8");
if (!main.includes("CallStatePlugin")) {
  main = main.replace(
    /package com\.mte\.systems;/,
    "package com.mte.systems;\n\nimport com.mte.callstate.CallStatePlugin;"
  );
  // داخل onCreate بعد super.onCreate — وإن لم توجد onCreate نضيفها
  if (/void onCreate\(/.test(main)) {
    main = main.replace(
      /(void onCreate\([^)]*\)\s*\{)(\s*super\.onCreate\([^)]*\);)/,
      "$1\n        registerPlugin(CallStatePlugin.class);$2"
    );
  } else {
    main = main.replace(
      /(public class MainActivity[^{]*\{)/,
      "$1\n    @Override\n    protected void onCreate(android.os.Bundle savedInstanceState) {\n        registerPlugin(CallStatePlugin.class);\n        super.onCreate(savedInstanceState);\n    }"
    );
  }
  if (!main.includes("registerPlugin(CallStatePlugin.class)")) {
    fail("تعذر حقن registerPlugin في MainActivity — راجع الملف يدويًا");
  }
  fs.writeFileSync(mainPath, main);
  log("patched MainActivity.java (registerPlugin)");
} else if (/super\.onCreate\([^)]*\);\s*\n\s*registerPlugin\(CallStatePlugin\.class\)/.test(main)) {
  main = main.replace(
    /(\s*)super\.onCreate\(([^)]*)\);\s*\n\s*registerPlugin\(CallStatePlugin\.class\);/,
    "$1registerPlugin(CallStatePlugin.class);\n$1super.onCreate($2);"
  );
  fs.writeFileSync(mainPath, main);
  log("fixed MainActivity.java (registerPlugin moved before super.onCreate)");
} else {
  log("MainActivity already patched");
}

log("done — نفذ: npx cap sync android");

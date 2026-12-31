/**
 * MTE mobile — تقليم أصول الأندرويد بعد كل `npm run sync`:
 *  1) ملفات الضغط المسبق (.gz/.br): مكررة/غير مستخدمة داخل APK (Duplicate resources).
 *  2) الملفات المهجورة: المزامنة تنسخ بلا تنظيف، فيتراكم قديم بـ hash مختلف.
 *     القاعدة الصحيحة: أي ملف في أصول الأندرويد غير موجود في dist الحالية
 *     (بنفس المسار النسبي) يُحذف — هذا يبقي الـ chunks الكسولة (محملة ديناميكيًا)
 *     لأنها موجودة في dist، ويحذف النسخ القديمة فقط.
 *     (درس مستفاد: الحذف حسب المرجع في index.html كسر الماسح — ملفه كسول.)
 */
const fs = require("fs");
const path = require("path");

const mobileDir = path.resolve(__dirname, "..");
const distDir = path.join(mobileDir, "..", "dist");
const publicDir = path.join(mobileDir, "android", "app", "src", "main", "assets", "public");

let removed = 0;
let kept = 0;

function walk(dir, fn) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p, fn); continue; }
    fn(p);
  }
}

if (!fs.existsSync(publicDir)) {
  console.log("[prune-assets] public/ غير موجود — نفذ cap sync أولاً");
  process.exit(0);
}

// 1) الضغط المسبق
walk(publicDir, (p) => {
  if (p.endsWith(".gz") || p.endsWith(".br")) {
    fs.unlinkSync(p);
    removed++;
  } else {
    kept++;
  }
});

// 2) المهجور = غير موجود في dist الحالية (حماية شرطية إن غابت dist)
if (fs.existsSync(distDir)) {
  walk(publicDir, (p) => {
    const rel = path.relative(publicDir, p);
    const mirror = path.join(distDir, rel);
    if (!fs.existsSync(mirror)) {
      try {
        fs.unlinkSync(p);
        removed++;
        kept--;
      } catch (err) {
        console.log(`[prune-assets] skip ${rel}: ${err.message}`);
      }
    }
  });
} else {
  console.log("[prune-assets] dist/ غائبة — تُخطي تنظيف المهجور (حماية من مسح كل شيء)");
}

console.log(`[prune-assets] removed=${removed} kept=${kept}`);

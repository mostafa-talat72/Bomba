/**
 * MTE mobile — تقليم أصول الأندرويد بعد كل `npm run sync`:
 *  1) ملفات الضغط المسبق (.gz/.br): مكررة/غير مستخدمة داخل APK (Duplicate resources).
 *  2) الحزم المهجورة: vite يسمي الملفات بـ hash جديد كل بناء، وcap sync ينسخ بلا
 *     تنظيف — فتتراكم نسخ قديمة (مثل index-*.js) تكبر الحزمة. نحذف كل ملف
 *     `assets/index-*` (وما يطابقه .gz/.br) غير المشار إليه في index.html الحالي.
 */
const fs = require("fs");
const path = require("path");

const publicDir = path.join(__dirname, "..", "android", "app", "src", "main", "assets", "public");

let removed = 0;
let kept = 0;

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (p.endsWith(".gz") || p.endsWith(".br")) {
      fs.unlinkSync(p);
      removed++;
    } else {
      kept++;
    }
  }
}

function pruneStaleBundles() {
  try {
    const htmlPath = path.join(publicDir, "index.html");
    const assetsDir = path.join(publicDir, "assets");
    if (!fs.existsSync(htmlPath) || !fs.existsSync(assetsDir)) return;
    const html = fs.readFileSync(htmlPath, "utf8");
    for (const e of fs.readdirSync(assetsDir)) {
      // حزم الدخول المهجورة فقط (index-HASH.js) — لا نمس الشرائح المقسمة الأخرى
      if (!/^index-[A-Za-z0-9_-]+\.js$/.test(e)) continue;
      if (html.includes(`/assets/${e}`) || html.includes(`assets/${e}`)) continue;
      for (const suffix of ["", ".gz", ".br"]) {
        const p = path.join(assetsDir, e + suffix);
        if (fs.existsSync(p)) {
          fs.unlinkSync(p);
          removed++;
        }
      }
    }
  } catch (err) {
    console.log(`[prune-assets] stale skip: ${err.message}`);
  }
}

if (!fs.existsSync(publicDir)) {
  console.log("[prune-assets] public/ غير موجود — نفذ cap sync أولاً");
  process.exit(0);
}
walk(publicDir);
pruneStaleBundles();
console.log(`[prune-assets] removed=${removed} kept=${kept}`);

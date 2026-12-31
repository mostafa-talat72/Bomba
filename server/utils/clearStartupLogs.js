import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// تنظيف ملفات لوج السيرفر عند كل تشغيل:
// - <project>/logs/*.log        (ملفات PM2: err.log / out.log / combined.log)
// - <server>/logs/*.log         (إن وُجدت)
// - <server>/server.log         (يُنشأ فارغًا إن لم يوجد)
// أي فشل في ملف لا يوقف الإقلاع أبدًا. للتعطيل: MTE_KEEP_LOGS=1
export function clearStartupLogs(baseDir) {
    if (process.env.MTE_KEEP_LOGS === "1") return [];
    const serverDir = baseDir || path.dirname(path.dirname(fileURLToPath(import.meta.url)));
    const projectRoot = path.dirname(serverDir);
    const cleared = [];

    const targets = [];
    const collectDir = (dir) => {
        try {
            if (!fs.existsSync(dir)) return;
            for (const f of fs.readdirSync(dir)) {
                if (f.toLowerCase().endsWith(".log")) targets.push(path.join(dir, f));
            }
        } catch { /* تجاهل */ }
    };
    collectDir(path.join(projectRoot, "logs"));
    collectDir(path.join(serverDir, "logs"));
    targets.push(path.join(serverDir, "server.log"));

    for (const file of targets) {
        try {
            fs.writeFileSync(file, "");
            cleared.push(file);
        } catch { /* ملف مفتوح بقفل/صلاحية — الإقلاع أولى */ }
    }
    return cleared;
}

export default clearStartupLogs;

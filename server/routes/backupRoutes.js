import express from "express";
import {
    createBackup,
    getBackups,
    restoreBackup,
    removeBackup,
    getBackupSettings,
    saveBackupSettings,
    importBackup,
    verifyBackupFile,
    downloadBackup,
    getBackupHealth,
    getBackupCatalogEndpoint,
    saveSecondaryBackupSettings,
    getSecondaryBackupSettings,
    getBackupProgressEndpoint,
    localRunBackup,
    localBackupProgress,
} from "../controllers/backupController.js";
import { protect, authorize } from "../middleware/auth.js";

const router = express.Router();

// حارس loopback فقط (عنوان السوكت نفسه — لا يُزوَّر عبر الهيدرات).
// لمسار الخروج/تسجيل الخروج بلا توكن: الوصول الفيزيائي للجهاز = صلاحية النسخ.
const allowLoopbackOnly = (req, res, next) => {
    try {
        const addr = String((req.socket && req.socket.remoteAddress) || "");
        if (addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1") return next();
    } catch {}
    return res.status(403).json({ success: false, message: "Local only" });
};

// All backup routes require authentication.
// NOTE: protect MUST run before authorize — authorize alone sees no req.user
// and rejects everything with 401.
router.use(protect);

// إنشاء نسخة: أي مستخدم مسجل بالمنشأة — عملية أمان خالصة (تكتب ملفًا على
// السيرفر بلا كشف بيانات ولا تدمير)، فيجب أن يستطيعها الكاشير الذي يغلق
// البرنامج. التنزيل/الاسترجاع/الحذف/الإعدادات تبقى إدارية (كشف/تدمير).
router.post("/create", createBackup);

// تقدم النسخة الجارية (لشريط النسبة) — أي مسجل دخول.
router.get("/progress", getBackupProgressEndpoint);

// مسارا loopback بلا توكن (الخروج/تسجيل الخروج من نفس الجهاز فقط).
router.post("/local/run", allowLoopbackOnly, localRunBackup);
router.get("/local/progress", allowLoopbackOnly, localBackupProgress);

// كل ما عداها إداري (settings/all): كشف أو تدمير أو إعدادات.
router.use(authorize("settings", "all"));
router.post("/import", importBackup);
router.post("/verify/:fileName", verifyBackupFile);
router.get("/download/:fileName", downloadBackup);
router.get("/health", getBackupHealth);
router.get("/catalog", getBackupCatalogEndpoint);
router.get("/settings/secondary", getSecondaryBackupSettings);
router.put("/settings/secondary", saveSecondaryBackupSettings);
router.get("/", getBackups);
router.get("/settings", getBackupSettings);
router.put("/settings", saveBackupSettings);
router.post("/restore/:fileName", restoreBackup);
router.delete("/:fileName", removeBackup);

export default router;

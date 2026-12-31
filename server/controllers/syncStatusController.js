import mongoose from "mongoose";
import syncQueueManager from "../services/sync/syncQueueManager.js";
import syncWorker from "../services/sync/syncWorker.js";
import dualDatabaseManager from "../config/dualDatabaseManager.js";
import lanMeshDiscovery from "../utils/lanDiscovery.js";
import { getLastBackupStatus, checkBackupHealth } from "../utils/backup.js";
import performanceMetrics from "../utils/performanceMetrics.js";

// @desc    Get node-level sync status (queue, worker, atlas, lan peers, last backup)
// @route   GET /api/sync-status
// @access  Private (Admin only — authorize("settings", "all") in routes)
export const getSyncStatus = async (req, res) => {
    try {
        // Queue stats — never let one source break the response
        let queue = { size: 0, maxSize: 0, byType: {}, byCollection: {} };
        try {
            const stats = syncQueueManager.getStats();
            queue = {
                size: stats?.size ?? syncQueueManager.size(),
                maxSize: stats?.maxSize ?? 0,
                byType: stats?.byType || {},
                byCollection: stats?.byCollection || {},
            };
        } catch {}

        // Worker stats
        let worker = { isRunning: false, successCount: 0, failureCount: 0, lastProcessTime: null };
        try {
            const stats = syncWorker.getStats();
            worker = {
                isRunning: Boolean(stats?.isRunning),
                successCount: stats?.successCount ?? 0,
                failureCount: stats?.failureCount ?? 0,
                lastProcessTime: stats?.lastProcessTime ?? null,
            };
        } catch {}

        // Atlas availability
        let atlas = { available: false };
        try {
            atlas = { available: Boolean(dualDatabaseManager.isAtlasAvailable()) };
        } catch {}

        // LAN mesh peers
        let lan = { peers: [] };
        try {
            const peers = lanMeshDiscovery.getPeers() || [];
            lan = {
                peers: peers.map((p) => ({
                    deviceId: p.deviceId,
                    name: p.name,
                    ip: p.ip,
                    port: p.port,
                })),
            };
        } catch {}

        // Last backup status
        let backup = { at: null, success: null, fileName: null, error: null };
        try {
            backup = getLastBackupStatus() || backup;
        } catch {}

        res.json({
            success: true,
            data: { queue, worker, atlas, lan, backup },
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "فشل في جلب حالة المزامنة",
            error: error.message,
        });
    }
};

// الفهارس المتوقعة (فلتر المنيو + دليل العملاء) — للتحقق من بنائها فعليًا في القاعدة
const EXPECTED_INDEXES = [
    { collection: "bills", label: "bills: منظمة+هاتف عميل+تاريخ", keys: { organization: 1, customerPhone: 1, createdAt: -1 } },
    { collection: "bills", label: "bills: منظمة+هاتف توصيل+تاريخ", keys: { organization: 1, "deliveryInfo.phone": 1, createdAt: -1 } },
    { collection: "bills", label: "bills: منظمة+أصناف مدفوعة", keys: { organization: 1, "itemPayments.menuItemId": 1 } },
    { collection: "orders", label: "orders: منظمة+أصناف الطلب", keys: { organization: 1, "items.menuItem": 1 } },
    { collection: "orders", label: "orders: منظمة+هاتف عميل+تاريخ", keys: { organization: 1, customerPhone: 1, createdAt: -1 } },
];

const indexMatches = (actualKey, expectedKey) => {
    const ak = Object.keys(actualKey || {});
    const ek = Object.keys(expectedKey);
    return ak.length === ek.length && ek.every((k) => actualKey[k] === expectedKey[k]);
};

// @desc    System health: expected indexes built?, slowest recent requests, backup health
// @route   GET /api/sync-status/system-health
// @access  Private (Admin only — authorize("settings", "all") in routes)
export const getSystemHealth = async (req, res) => {
    try {
        // 1) الفهارس الفعلية في القاعدة
        let indexes = [];
        try {
            const db = mongoose.connection.db;
            if (db) {
                for (const exp of EXPECTED_INDEXES) {
                    const list = await db.collection(exp.collection).indexes();
                    const found = list.find((ix) => indexMatches(ix.key, exp.keys));
                    indexes.push({ collection: exp.collection, label: exp.label, exists: Boolean(found), name: found?.name || null });
                }
            }
        } catch {}

        // 2) الأداء: أبطأ الطلبات الأخيرة (آخر ساعة) من مقاييس الذاكرة الحية
        let performance = null;
        let slowRequests = [];
        try {
            const stats = performanceMetrics.getStats(3600000);
            performance = {
                totalApiCalls: stats.totalApiCalls,
                totalQueries: stats.totalQueries,
                apiP95Ms: stats.apiPerformance?.p95 ?? null,
                apiMaxMs: stats.apiPerformance?.max ?? null,
                queryP95Ms: stats.queryPerformance?.p95 ?? null,
                queryMaxMs: stats.queryPerformance?.max ?? null,
            };
            slowRequests = (stats.slowRequests || [])
                .slice()
                .sort((a, b) => (b.duration || 0) - (a.duration || 0))
                .slice(0, 5)
                .map((m) => ({
                    endpoint: m.endpoint || m.url || m.path || "?",
                    method: m.method || null,
                    durationMs: Math.round(m.duration || 0),
                    at: m.timestamp,
                }));
        } catch {}

        // 3) صحة النسخ الاحتياطي (آخر نسخة ناجحة + التقادم)
        let backupHealth = null;
        try {
            backupHealth = await checkBackupHealth();
        } catch {}

        res.json({
            success: true,
            data: { indexes, performance, slowRequests, backupHealth, checkedAt: new Date().toISOString() },
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "فشل في فحص صحة النظام",
            error: error.message,
        });
    }
};

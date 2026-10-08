// ✅ CRITICAL: Load environment variables FIRST!
// This import executes dotenv.config() before any other code
import './config/env-loader.js';

import express from "express";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import { createServer, request as httpRequest } from "http";
import net from "net";
import { Server } from "socket.io";
import mongoose from "mongoose";
import connectDB from "./config/database.js";
import { errorHandler, notFound } from "./middleware/errorMiddleware.js";
import { requestLogger, errorLogger } from "./middleware/logger.js";
import { apiLimiter, authLimiter } from "./middleware/rateLimiter.js";
import { performanceMonitor } from "./middleware/performanceMonitor.js";
import { setupSocketIO } from "./socket/socketHandler.js";
import { setNotificationIO } from "./services/notificationService.js";
import { startAutoOrderCompleter } from "./services/autoOrderCompleter.js";
import { initializeScheduler } from "./utils/scheduler.js";
import { fixAllTableStatuses } from "./utils/tableUtils.js";
import "./utils/organization.js";
import Logger from "./middleware/logger.js";
import jwt from "jsonwebtoken";
import Bill from "./models/Bill.js";
import User from "./models/User.js";
import { validateEnv } from "./config/envValidator.js";

// Sync system imports
import syncConfig, { validateSyncConfig, getSafeConfig } from "./config/syncConfig.js";
import applySyncToAllModels from "./config/applySync.js";
import syncWorker from "./services/sync/syncWorker.js";
import syncQueueManager from "./services/sync/syncQueueManager.js";
import syncMonitor from "./services/sync/syncMonitor.js";
import lanSyncService from "./services/sync/lanSyncService.js";
import lanDiscovery from "./services/sync/lanDiscovery.js";
import { primaryRedirect, startPrimaryProbe } from "./utils/primaryRedirect.js";

// Bidirectional sync imports
import OriginTracker from "./services/sync/originTracker.js";
import ConflictResolver from "./services/sync/conflictResolver.js";
import ChangeProcessor from "./services/sync/changeProcessor.js";
import AtlasChangeListener from "./services/sync/atlasChangeListener.js";
import InitialSyncService from "./services/sync/initialSyncService.js";
import BidirectionalInitialSync from "./services/sync/bidirectionalInitialSync.js";
import bidirectionalSyncMonitor from "./services/sync/bidirectionalSyncMonitor.js";
import dualDatabaseManager from "./config/dualDatabaseManager.js";
import syncStatusMonitor from "./services/sync/syncStatusMonitor.js";
import pollingService from "./services/sync/pollingService.js";

// Routes
import authRoutes from "./routes/authRoutes.js";
import userRoutes from "./routes/userRoutes.js";
import sessionRoutes from "./routes/sessionRoutes.js";
import orderRoutes from "./routes/orderRoutes.js";
import inventoryRoutes from "./routes/inventoryRoutes.js";
import billingRoutes from "./routes/billingRoutes.js";
import billsRoutes from "./routes/billsRoutes.js";
import reportRoutes from "./routes/reportRoutes.js";
import costRoutes from "./routes/costRoutes.js";
import costCategoryRoutes from "./routes/costCategoryRoutes.js";
import settingsRoutes from "./routes/settingsRoutes.js";
import deviceRoutes from "./routes/deviceRoutes.js";
import menuRoutes from "./routes/menuRoutes.js";
import notificationRoutes from "./routes/notificationRoutes.js";
import upgradeRoutes from "./routes/upgradeRoutes.js";
import tableRoutes from "./routes/tableRoutes.js";
import reservationRoutes from "./routes/reservationRoutes.js";
import performanceRoutes from "./routes/performanceRoutes.js";
import syncRoutes from "./routes/syncRoutes.js";
import lanRoutes from "./routes/lanRoutes.js";
import lanMeshDiscovery from "./utils/lanDiscovery.js";
import { wirePeerCatchUp } from "./utils/lanPeerSync.js";
import { ensureLanFirewall } from "./utils/lanAutoSetup.js";
import organizationRoutes from "./routes/organizationRoutes.js";
import publicRoutes from "./routes/publicRoutes.js";
import payrollRoutes from "./routes/payroll.js";
import warehouseRoutes from "./routes/warehouseRoutes.js";
import inviteRoutes from "./routes/inviteRoutes.js";
import printRoutes from "./routes/printRoutes.js";
import connectedDevicesRoutes from "./routes/connectedDevicesRoutes.js";
import backupRoutes from "./routes/backupRoutes.js";
import deliveryZoneRoutes from "./routes/deliveryZoneRoutes.js";
import deliveryCustomerRoutes from "./routes/deliveryCustomerRoutes.js";
import auditRoutes from "./routes/auditRoutes.js";
import shiftRoutes from "./routes/shiftRoutes.js";

// Environment variables already loaded at the top of the file

// Validate sync configuration on startup
const configValidation = validateSyncConfig();
if (!configValidation.isValid) {
    Logger.warn("⚠️ Sync configuration validation failed:");
    configValidation.errors.forEach((error) => Logger.warn(`  - ${error}`));
    Logger.warn("⚠️ Sync system will be disabled due to invalid configuration");
} else {
    Logger.info("✅ Sync configuration validated successfully");
    
    // Log warnings if any
    if (configValidation.warnings && configValidation.warnings.length > 0) {
        Logger.warn("⚠️ Sync configuration warnings:");
        configValidation.warnings.forEach((warning) => Logger.warn(`  - ${warning}`));
    }
    
    // Log bidirectional sync status
    if (syncConfig.bidirectionalSync.enabled) {
        Logger.info("🔄 Bidirectional sync is ENABLED");
        Logger.info(`  - Conflict resolution: ${syncConfig.bidirectionalSync.conflictResolution.strategy}`);
        Logger.info(`  - Change Stream batch size: ${syncConfig.bidirectionalSync.changeStream.batchSize}`);
        if (syncConfig.bidirectionalSync.excludedCollections.length > 0) {
            Logger.info(`  - Excluded collections: ${syncConfig.bidirectionalSync.excludedCollections.join(', ')}`);
        }
    } else {
        Logger.info("ℹ️  Bidirectional sync is DISABLED (one-way sync only: Local → Atlas)");
    }
}

// Validate critical env secrets before connecting (fail fast on weak/missing JWT or Mongo URIs)
validateEnv();

// Connect to database
connectDB();

// Fix username index issue on startup
const fixUsernameIndex = async () => {
    try {
        const db = mongoose.connection.db;

        try {
            // Try to drop the username index if it exists
            await db.collection("users").dropIndex("username_1");
        } catch (indexError) {
            if (indexError.code === 26) {
            } else {
                Logger.warn(
                    "⚠️ Error removing username index:",
                    indexError.message
                );
            }
        }
    } catch (error) {
        Logger.error("❌ Error fixing username index:", error);
    }
};

// Bidirectional sync components (initialized after database connection)
let originTracker = null;
let conflictResolver = null;
let changeProcessor = null;
let atlasChangeListener = null;

// Run the fix after database connection
mongoose.connection.once("open", async () => {
    fixUsernameIndex();

    // ترحيل الصلاحيات القديمة: أي مستخدم يملك cafe أو billing يحصل على tables
    // (صفحة الطاولات الموحدة حلت محل صفحتي الطلبات والفواتير)
    try {
        const { default: User } = await import('./models/User.js');
        const migRes = await User.updateMany(
            {
                $and: [
                    { permissions: { $in: ["cafe", "billing"] } },
                    { permissions: { $ne: "tables" } },
                ],
            },
            { $addToSet: { permissions: "tables" } }
        );
        if (migRes.modifiedCount > 0) {
            Logger.info(`✅ Granted 'tables' permission to ${migRes.modifiedCount} user(s) with cafe/billing`);
        }
    } catch (migError) {
        Logger.error("❌ Error migrating user permissions:", migError.message);
    }
    
    // Auto-fix paid bills on startup
    try {
        Logger.info("🔧 Running automatic bill calculations fix...");
        
        // Import and run the fix script
        const { default: Bill } = await import('./models/Bill.js');
        
        // Get all bills with status 'paid'
        const paidBills = await Bill.find({ status: 'paid' });
        
        let fixedCount = 0;
        for (const bill of paidBills) {
            const needsFix = (Math.abs(bill.paid - bill.total) > 0.01) || (bill.remaining > 0.01);
            
            if (needsFix) {
                await Bill.updateOne(
                    { _id: bill._id },
                    {
                        $set: {
                            paid: bill.total,
                            remaining: 0
                        }
                    }
                );
                fixedCount++;
            }
        }
        
        if (fixedCount > 0) {
            Logger.info(`✅ Fixed ${fixedCount} paid bills automatically`);
        } else {
            Logger.info("✅ All paid bills are correct");
        }
    } catch (error) {
        Logger.error("❌ Error in automatic bill fix:", error.message);
    }

    // Auto-fix table statuses on startup (one-time, efficient: Bill.exists + bulkWrite)
    try {
        Logger.info("🔧 Running automatic table status fix on startup...");
        const tableFixResult = await fixAllTableStatuses({ logResults: true, silentIfNoFix: false });
        Logger.info(`✅ Table status startup fix completed: fixed ${tableFixResult.fixed}/${tableFixResult.total} (occupied:${tableFixResult.occupied} empty:${tableFixResult.empty})`);
    } catch (tableFixError) {
        Logger.error("❌ Error in automatic table status fix:", tableFixError.message);
    }

    // Auto-heal duplicate payments (نفس المبلغ+الطريقة مكررًا على فاتورة مدفوعة)
    try {
        const { healDuplicatePayments } = await import("./utils/duplicatePaymentHeal.js");
        const healRes = await healDuplicatePayments();
        if (healRes.fixed > 0) {
            console.log(`[PaymentHeal] fixed ${healRes.fixed} bill(s), removed ${healRes.removed} duplicate payment(s)`);
        }
        if (healRes.skipped.length > 0) {
            Logger.warn(`[PaymentHeal] skipped (would break full payment): ${healRes.skipped.join(", ")}`);
        }
    } catch (healError) {
        Logger.error("❌ Error in duplicate payment heal:", healError.message);
    }

    // Auto-repair bill ↔ order linkage (يصلح bill.orders المدمجة + الطلبات اليتيمة تلقائياً)
    try {
        Logger.info("🔧 Running automatic bill-orders linkage repair...");
        const { runBillOrdersAutoRepair, scheduleBillOrdersRepair } = await import("./utils/billOrdersRepair.js");
        const repairRes = await runBillOrdersAutoRepair({ silent: false });
        if (repairRes) Logger.info(`✅ Bill-orders repair: linked ${repairRes.linked||0}, normalized ${repairRes.normalized||0}, deduped ${repairRes.deduped||0}`);
        scheduleBillOrdersRepair(60 * 60 * 1000); // كل ساعة
    } catch (billRepairError) {
        Logger.error("❌ Error in bill-orders linkage repair:", billRepairError.message);
    }

    // Initialize sync system (Atlas and/or LAN) — MUST run before BSON audit
    // so that syncWorker starts processing the queue immediately.
    const shouldInitSync = syncConfig.enabled || syncConfig.lanSync?.enabled;
    if (shouldInitSync) {
        Logger.info("🔄 Initializing sync system...");
        
        // Apply sync middleware to all models (works for Atlas, LAN, or both)
        if (!global.__syncApplied) { applySyncToAllModels(); global.__syncApplied = true; }

        // Atlas-specific queue/worker (only if Atlas sync enabled)
        if (syncConfig.enabled) {
            // Load persisted queue if exists
            try {
                const loadedCount = await syncQueueManager.loadFromDisk();
                if (loadedCount > 0) {
                    Logger.info(`📂 Loaded ${loadedCount} operations from persisted queue`);
                }
            } catch (error) {
                Logger.error("❌ Failed to load persisted queue:", error.message);
            }
            
            // Start sync worker
            syncWorker.start();
            
            // Log initial status
            syncMonitor.logStatus();
            
            Logger.info("✅ Sync system initialized successfully");
            
            // Run BSON type audit in background (non-blocking) AFTER sync worker starts
            // so the worker can process the queue immediately without waiting for audit
            (async () => {
                try {
                    Logger.info("🔍 Running automatic BSON type audit in background...");
                    const { runStartupTypeAudit } = await import("./utils/startupTypeAudit.js");
                    await runStartupTypeAudit({ fix: true });
                    Logger.info("✅ BSON type audit completed");
                } catch (typeAuditError) {
                    Logger.error("❌ Error in automatic BSON type audit:", typeAuditError.message);
                }
            })();
        } else {
            Logger.info("✅ Sync middleware applied for LAN sync");
        }
        
        // Atlas-specific monitors and full sync (only if Atlas enabled)
        if (syncConfig.enabled) {
        // بدء مراقب المزامنة اللحظية
        // المراقب يطبع فقط عند حدوث تغييرات في المزامنة
        // checkInterval: كم مرة يفحص التغييرات (بالميلي ثانية)
        // 1000 = يفحص كل ثانية
        // 500 = يفحص كل نصف ثانية (أسرع)
        setTimeout(() => {
            syncStatusMonitor.start(1000); // يفحص كل ثانية
            
            // إضافة المراقب إلى global scope ليستطيع syncWorker استدعاءه
            global.syncStatusMonitor = syncStatusMonitor;
        }, 3000); // انتظر 3 ثواني بعد بدء السيرفر
        
        // Perform FULL bidirectional sync on startup (always enabled)
        Logger.info("🔄 Starting automatic full bidirectional sync...");
        
        // Import full sync service
        const { default: fullSyncService } = await import('./services/sync/fullSyncService.js');
        
        // Wait for Atlas to connect
        setTimeout(async () => {
            try {
                Logger.info("\n═══════════════════════════════════════════════════════════");
                Logger.info("🚀 AUTOMATIC FULL SYNC - Starting...");
                Logger.info("═══════════════════════════════════════════════════════════\n");
                
                // Check if Atlas is available
                if (!dualDatabaseManager.isAtlasAvailable()) {
                    Logger.warn("⚠️  Atlas not available yet, will retry...");
                    
                    // Retry mechanism
                    const retryInterval = setInterval(async () => {
                        if (dualDatabaseManager.isAtlasAvailable()) {
                            clearInterval(retryInterval);
                            await performFullSync();
                        }
                    }, 10000); // Retry every 10 seconds
                    
                    return;
                }
                
                await performFullSync();
                
                async function performFullSync() {
                    try {
                        // Perform full sync from Local to Atlas
                        Logger.info("📤 Step 1/2: Syncing Local → Atlas...");
                        const syncResult = await fullSyncService.startFullSync();
                        
                        Logger.info("\n✅ Full sync completed successfully!");
                        Logger.info(`   Collections synced: ${syncResult.collectionsProcessed}`);
                        Logger.info(`   Documents synced: ${syncResult.documentsSynced}`);
                        Logger.info(`   Duration: ${syncResult.durationSeconds}s`);
                        
                        // Now perform bidirectional sync for ongoing changes
                        Logger.info("\n📥 Step 2/2: Starting bidirectional sync (Atlas ⇄ Local)...");
                        const bidirectionalSync = new BidirectionalInitialSync(dualDatabaseManager);
                        const bidirResult = await bidirectionalSync.performBidirectionalSync();
                        
                        if (bidirResult.success) {
                            Logger.info("✅ Bidirectional sync initialized");
                        }
                        
                        Logger.info("\n═══════════════════════════════════════════════════════════");
                        Logger.info("✅ AUTOMATIC FULL SYNC - Completed Successfully!");
                        Logger.info("🔄 Continuous bidirectional sync is now active");
                        Logger.info("═══════════════════════════════════════════════════════════\n");
                        
                        // Start periodic full sync if configured
                        const initialSyncInterval = parseInt(process.env.INITIAL_SYNC_INTERVAL || '0', 10);
                        if (initialSyncInterval > 0) {
                            Logger.info(`⏰ Periodic full sync every ${initialSyncInterval}ms (${initialSyncInterval/1000}s)`);
                            
                            setInterval(async () => {
                                try {
                                    Logger.info("\n🔄 Periodic full sync starting...");
                                    await fullSyncService.startFullSync();
                                    Logger.info("✅ Periodic full sync completed");
                                } catch (error) {
                                    Logger.error("❌ Periodic full sync failed:", error.message);
                                }
                            }, initialSyncInterval);
                        }
                        
                    } catch (error) {
                        Logger.error("\n❌ Full sync failed:", error.message);
                        Logger.warn("⚠️  Will retry on next server restart");
                        Logger.warn("💡 One-way sync (Local → Atlas) will continue for new data");
                    }
                }
                
            } catch (error) {
                Logger.error("❌ Error in automatic sync:", error.message);
            }
        }, 5000); // Wait 5 seconds for Atlas to connect
        
        // Initialize bidirectional sync if enabled (with delay to allow Atlas to connect)
        if (syncConfig.bidirectionalSync.enabled) {
            Logger.info("🔄 Bidirectional sync is enabled");
            Logger.info("   Will initialize after Atlas connection is established...");
            
            // Wait a bit for Atlas to connect, then try to initialize
            setTimeout(async () => {
                try {
                    await initializeBidirectionalSync();
                } catch (error) {
                    Logger.warn("⚠️  Bidirectional sync not available on first attempt");
                    Logger.info("   Reason: " + (error.message || 'Atlas connection not ready'));
                    Logger.info("   Will retry when Atlas connection is available");
                    
                    // Set up retry mechanism
                    const retryInterval = setInterval(async () => {
                        if (dualDatabaseManager.isAtlasAvailable()) {
                            clearInterval(retryInterval);
                            try {
                                await initializeBidirectionalSync();
                            } catch (retryError) {
                                Logger.error("❌ Bidirectional sync initialization failed:", retryError.message);
                            }
                        }
                    }, 10000); // Retry every 10 seconds
                }
            }, 3000); // Wait 3 seconds for Atlas to connect
        }
        } // end if (syncConfig.enabled) for Atlas monitors
    } else {
        Logger.info("ℹ️  Sync system is disabled");
    }

        // تعبئة نوع التنفيذ للوثائق القديمة — خلفية لمرة واحدة (marker داخل القاعدة نفسها)
        setTimeout(() => {
            import("./utils/backfillFulfillment.js")
                .then((m) => { try { return (m.backfillFulfillmentType || m.default)(); } catch {} })
                .catch(() => {});
            // مالك ناقص للمنشأة + مصروفات يتيمة بلا organization (مرة واحدة فقط)
            import("./utils/backfillOwnerCostOrg.js")
                .then((m) => { try { return (m.backfillOwnerAndCostOrg || m.default)(); } catch {} })
                .catch(() => {});
            // تنظيف قيم الصلاحيات المجهولة من المستخدمين (مرة واحدة فقط)
            import("./utils/backfillOwnerCostOrg.js")
                .then((m) => { try { return (m.backfillPermissionSanitize || (() => {}))(); } catch {} })
                .catch(() => {});
        }, 25000);
}); // End of mongoose.connection.once callback

// Function to initialize bidirectional sync (via polling for M0 Free)
async function initializeBidirectionalSync() {
    Logger.info("🔄 Initializing bidirectional sync (polling mode for M0 Free)...");
    
    try {
        // Check Atlas availability
        if (!dualDatabaseManager.isAtlasAvailable()) {
            Logger.warn("⚠️  Atlas connection not available yet");
            Logger.warn("   Polling will start when Atlas connection is established");
            Logger.warn("   One-way sync (Local → Atlas) will continue working");
            throw new Error("Atlas connection not available");
        }
        
        const atlasConnection = dualDatabaseManager.getAtlasConnection();
        if (!atlasConnection) {
            throw new Error("Atlas connection is null");
        }
        
        // Verify Atlas connection is ready
        if (atlasConnection.readyState !== 1) {
            throw new Error(`Atlas connection not ready (readyState: ${atlasConnection.readyState})`);
        }
        
        Logger.info("✅ Atlas connection is available for polling");
        Logger.info(`   - Atlas host: ${atlasConnection.host}`);
        Logger.info(`   - Atlas database: ${atlasConnection.name}`);
        
        // Start polling service (replaces Change Stream for M0 Free)
        pollingService.start();
        
        // Log bidirectional sync status
        const pollingMs = pollingService.getStatus().pollingMs;
        Logger.info("\n📊 Bidirectional Sync Status (Polling Mode):");
        Logger.info("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        Logger.info(`✅ Status: ACTIVE`);
        Logger.info(`🔄 Direction: Local ⇄ Atlas (bidirectional via polling)`);
        Logger.info(`📡 Mode: Polling (every ${pollingMs}ms) — M0 Free compatible`);
        Logger.info(`ℹ️  Note: Change Streams require M10+ cluster`);
        Logger.info("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        
        Logger.info("✅ Bidirectional sync initialized successfully (polling mode)");
        
    } catch (error) {
        Logger.warn("⚠️  Bidirectional sync not available:", error.message);
        Logger.info("📝 Falling back to one-way sync (Local → Atlas)");
        Logger.info("💡 One-way sync will continue working for all new data");
        
        // Update Change Stream status to disconnected
        if (bidirectionalSyncMonitor) {
            bidirectionalSyncMonitor.updateChangeStreamStatus('disconnected');
        }
        
        // Log fallback status
        Logger.info("\n📊 Sync Status:");
        Logger.info("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        Logger.info(`✅ Status: ONE-WAY SYNC MODE`);
        Logger.info(`🔄 Direction: Local → Atlas (one-way only)`);
        Logger.info(`ℹ️  Bidirectional sync: Not available (atlas connection needed)`);
        Logger.info("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        
        throw error; // Re-throw to be caught by caller
    }
}

const app = express();
const server = createServer(app);

// Reject API requests until the local database is connected.
// Prevents Mongoose "buffering timed out" errors on startup when
// the Electron client (or any client) hits the server before MongoDB is ready.
app.use("/api", (req, res, next) => {
    if (req.path === "/health") return next();
    if (mongoose.connection.readyState !== 1) {
        return res.status(503).json({ error: "Database not ready, please wait..." });
    }
    next();
});

// API responses are always read from the database; do not allow browser,
// Electron, proxy, or service-worker caches to serve stale data.
app.use("/api", (req, res, next) => {
    res.set({
        "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
        Pragma: "no-cache",
        Expires: "0",
        "Surrogate-Control": "no-store",
    });
    next();
});
const isLanOrigin = (origin) => {
    if (!origin) return true;
    try {
        const url = new URL(origin);
        const host = url.hostname;
        // Allow localhost, private LAN ranges, and vercel
        if (host === "localhost" || host === "127.0.0.1") return true;
        if (/^192\.168\.\d+\.\d+$/.test(host)) return true;
        if (/^10\.\d+\.\d+\.\d+$/.test(host)) return true;
        if (/^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host)) return true;
    } catch {}
    return false;
};

const io = new Server(server, {
    cors: {
        origin: (origin, callback) => {
            if (!origin) return callback(null, true);
            if (isLanOrigin(origin)) return callback(null, true);
            const allowed = [
                "http://localhost:3000",
                "https://localhost:3000",
                process.env.FRONTEND_URL || "http://localhost:3000",
            ];
            if (allowed.includes(origin) || /\.vercel\.app$/.test(origin)) return callback(null, true);
            return callback(null, true); // Allow all for LAN sync namespace (device auth handles security)
        },
        methods: ["GET", "POST", "PUT", "DELETE"],
        credentials: true,
    },
});

// [SECURITY] Socket.IO authentication middleware
// NOTE: JWT carries {id} only — role/organization are resolved from DB here.
// Without this, sockets join NO org room and receive ZERO room events
// (notifications/activity/data realtime silently dead while HTTP keeps working).
io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (!token) {
        return next(new Error("Authentication required"));
    }
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        socket.data.userId = decoded.id;
        let role = decoded.role || null;
        let organization = decoded.organization || null;
        try {
            const dbUser = await User.findById(decoded.id).select("role organization status").lean();
            if (dbUser) {
                if (dbUser.status && dbUser.status !== "active") {
                    return next(new Error("Account inactive"));
                }
                role = dbUser.role || role;
                const org = dbUser.organization;
                if (org) organization = org._id ? String(org._id) : String(org);
            }
        } catch {}
        socket.data.role = role;
        socket.data.organization = organization;
        console.log(`[socket] auth ${socket.id} role=${role || "?"} org=${organization || "none"}`);
        next();
    } catch (err) {
        next(new Error("Invalid token"));
    }
});

// إعدادات CORS مبسطة
const corsOptions = {
    origin: function (origin, callback) {
        // السماح بالـ LAN دائما (للأجهزة على نفس الشبكة)
        if (isLanOrigin(origin)) return callback(null, true);
        // السماح بجميع المنشآت في وضع التطوير
        if (process.env.NODE_ENV === "development") {
            return callback(null, true);
        }

        // قائمة بالمنشآت المسموح بها في الإنتاج
        const allowedOrigins = [
            "http://localhost:3000",
            "http://localhost:5173",
            "https://bomba-iota.vercel.app",
            /\.vercel\.app$/, // يسمح بجميع النطاقات الفرعية من vercel.app
            process.env.FRONTEND_URL, // desktop mode (127.0.0.1)
        ].filter(Boolean);

        // السماح بالطلبات بدون origin (مثل فحص الصحة من سطح المكتب)
        // في وضع سطح المكتب يرسل Electron طلبات health بدون Origin header
        if (!origin) return callback(null, true);

        // التحقق مما إذا كان origin مسموحاً به
        if (
            allowedOrigins.some((allowedOrigin) => {
                if (typeof allowedOrigin === "string") {
                    return origin === allowedOrigin;
                } else if (allowedOrigin instanceof RegExp) {
                    return allowedOrigin.test(origin);
                }
                return false;
            })
        ) {
            return callback(null, true);
        }

        // إذا لم يتم العثور على origin مسموح به
        return callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
    exposedHeaders: ["Content-Range", "X-Total-Count"],
};

// Private Network Access (Chrome 130+ / WebView الحديث):
// صفحة http://localhost داخل التطبيق تطلب IP خاص (192.168.x) فيُطلب preflight
// يحمل Access-Control-Request-Private-Network — بدونه تُحجب الاستجابة.
// نضيف السماح قبل cors ليبقى على رد preflight والردود الفعلية معًا.
app.use((req, res, next) => {
    try {
        if (req.headers["access-control-request-private-network"]) {
            res.setHeader("Access-Control-Allow-Private-Network", "true");
        }
    } catch {}
    next();
});

// تطبيق إعدادات CORS
app.use(cors(corsOptions));

// معالجة تلقائية لطلبات preflight OPTIONS
app.options("*", cors(corsOptions));

// Compression - مستوى 4 + threshold 10KB لتقليل CPU بلا قص بيانات
app.use(compression({
    filter: (req, res) => {
        if (req.headers['x-no-compression']) return false;
        return compression.filter(req, res);
    },
    level: 4,
    threshold: 10240
}));

// Security middleware
const desktopMode = !!process.env.DESKTOP_DIST_PATH;
app.use(
    helmet({
        crossOriginEmbedderPolicy: false,
        // التطبيق الأصلي يتصل من http://localhost إلى IP الشبكة — cross-origin شرعي
        // (الأمان عبر JWT/الأجهزة لا عبر CORP)؛ بدونه تُحجب كل استجابات :5000 داخل التطبيق
        crossOriginResourcePolicy: false,
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                connectSrc: ["'self'", "http://127.0.0.1:9100", "http://localhost:9100"],
                styleSrc: [
                    "'self'",
                    "'unsafe-inline'",
                    ...(desktopMode ? ["https://fonts.googleapis.com", "https://fonts.gstatic.com"] : []),
                ],
                // Desktop serves a local SPA with an inline bootstrap script
                scriptSrc: ["'self'", ...(desktopMode ? ["'unsafe-inline'"] : [])],
                imgSrc: ["'self'", "data:", "https:"],
            },
        },
    })
);

// Trust proxy (for rate limiting behind reverse proxy)
app.set("trust proxy", 1);

// Health check endpoint (before middleware for fast response)
app.get("/health", (req, res) => {
    const ready = serverReady && mongoose.connection.readyState === 1;
    res.status(ready ? 200 : 503).json({
        app: "mte-systems",
        status: ready ? "success" : "starting",
        message: ready ? "Server is running" : "Server starting up",
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        environment: process.env.NODE_ENV || "development",
        ready,
        dbConnected: mongoose.connection.readyState === 1,
    });
});

// LAN sync health (public, for peer discovery over LAN)
app.get("/api/lan/health", (req, res) => {
    try {
        const lanStatus = global.lanSyncService ? global.lanSyncService.getStatus() : { enabled: !!syncConfig.lanSync?.enabled, isRunning: false };
        const discStatus = global.lanDiscovery ? global.lanDiscovery.getStatus() : null;
        res.json({ success: true, lan: lanStatus, discovery: discStatus, timestamp: new Date().toISOString() });
    } catch (e) {
        res.json({ success: true, lan: { enabled: !!syncConfig.lanSync?.enabled }, error: e.message });
    }
});
app.get("/api/lan/status", (req, res) => {
    try {
        const s = global.lanSyncService ? global.lanSyncService.getStatus() : { enabled: !!syncConfig.lanSync?.enabled };
        // بورت الباكند المباشر (التطبيق يحتاجه؛ واجهة :3000 مجرد وكيل لـ /api)
        res.json({ success: true, ...s, apiPort: Number(process.env.PORT || 5000) });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// Request logging
app.use(requestLogger);

// Performance monitoring
app.use(performanceMonitor);

// Rate limiting
app.use("/api/", apiLimiter);
app.use("/api/auth/login", authLimiter);
app.use("/api/auth/register", authLimiter);

// Body parser
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// Static files
app.use("/uploads", express.static("uploads"));
app.use("/temp", express.static("temp"));
app.use("/public", express.static("public"));
app.use("/organizations", express.static("public/organizations"));

// Socket.IO setup
setupSocketIO(io);
// حقن مرجع البث في خدمة الإشعارات (إشعارات لحظية لكل إجراء)
setNotificationIO(io);
// جعل io متاحاً للخدمات الخلفية (pollingService, changeProcessor)
global.__socketIO = io;
app.use((req, res, next) => {
    req.io = io;
    next();
});

// متصفحات LAN على جهاز ثانوي -> الرئيس لحظيًا (صفحات فقط؛ API محلي كاحتياطي)
app.use(primaryRedirect);
startPrimaryProbe();

// Auto-complete stale kitchen orders (runs even with the kitchen screen closed)
startAutoOrderCompleter(io);

// Root route
app.get("/", (req, res) => {
    if (process.env.DESKTOP_DIST_PATH) {
        // Desktop mode: redirect to the SPA (served by the static block below)
        return res.redirect("/login");
    }
    res.status(200).json({
        message: "Bomba API is running",
        status: "success",
        timestamp: new Date().toISOString(),
        version: "1.0.0",
    });
});

// API Routes
app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/sessions", sessionRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/billing", billingRoutes);
app.use("/api/bills", billsRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/costs", costRoutes);
app.use("/api/cost-categories", costCategoryRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/devices", deviceRoutes);
app.use("/api/menu", menuRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/upgrades", upgradeRoutes);
app.use("/api/tables", tableRoutes);
app.use("/api/reservations", reservationRoutes);
app.use("/api/performance", performanceRoutes);
app.use("/api/sync", syncRoutes);
app.use("/api/lan", lanRoutes); // mesh peer-sync: /peers, /receive, /sync-missing (no auth, LAN-trusted)
app.use("/api/organization", organizationRoutes);
app.use("/api/payroll", payrollRoutes);
app.use("/api/warehouse", warehouseRoutes);
app.use("/api/invites", inviteRoutes);
app.use("/api/print", printRoutes);
app.use("/api/connected-devices", connectedDevicesRoutes);
app.use("/api/backup", backupRoutes);
app.use("/api/delivery-zones", deliveryZoneRoutes);
app.use("/api/delivery-customers", deliveryCustomerRoutes);
app.use("/api/audit", auditRoutes);
app.use("/api/shifts", shiftRoutes);
app.use("/public", publicRoutes);

// Desktop app static serving (enabled only when DESKTOP_DIST_PATH is set)
if (process.env.DESKTOP_DIST_PATH) {
    const pathModule = await import("path");
    const fsModule = await import("fs");
    const distDir = pathModule.resolve(process.env.DESKTOP_DIST_PATH);
    const backendPort = () => Number(process.env.PORT || 5000);

    // Mounts the built frontend (dist/) on any express app with identical
    // rules: precompressed .br/.gz first, immutable cache for hashed
    // /assets/*, never cache index.html, SPA fallback (missing /assets/*
    // 404s instead of returning HTML). With proxyBackend set, /api/*,
    // /socket.io/* and /health are reverse-proxied to the main backend so
    // the frontend entry (e.g. :3000) talks to the backend (e.g. :5000)
    // same-origin - exactly like vite dev.
    const compressedTypes = [
        { ext: ".br", encoding: "br", check: /\bbr\b/ },
        { ext: ".gz", encoding: "gzip", check: /\bgzip\b/ },
    ];
    function mountDist(targetApp, { proxyBackend = false } = {}) {
        if (proxyBackend) {
            // واجهة :3000 على جهاز ثانوي -> صفحات الرئيس (نفس قاعدة الباكند)
            targetApp.use(primaryRedirect);
            const proxyHttp = (req, res) => {
                const port = backendPort();
                const headers = { ...req.headers };
                delete headers.connection;
                delete headers["keep-alive"];
                delete headers["transfer-encoding"];
                try {
                    headers.host = `127.0.0.1:${port}`;
                } catch {}
                // Preserve the real LAN client IP (else every proxied phone
                // looks like 127.0.0.1: breaks device list + loopback trust).
                try {
                    const fwd = String(req.headers["x-forwarded-for"] || "").trim();
                    const peer = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
                    const chain = [fwd, peer].filter(Boolean).join(", ");
                    if (chain) headers["x-forwarded-for"] = chain;
                } catch {}
                // socket.io long-polling hangs requests for tens of seconds by
                // design — never time those out or live events die mid-flight.
                const isSocketIo = (req.originalUrl || '').startsWith('/socket.io');
                let done = false;
                let proxyReq = null;
                try {
                    proxyReq = httpRequest(
                        {
                            hostname: "127.0.0.1",
                            port,
                            path: req.originalUrl,
                            method: req.method,
                            headers,
                            timeout: isSocketIo ? 0 : 30000,
                        },
                        (proxyRes) => {
                            if (done) return;
                            done = true;
                            const outHeaders = { ...proxyRes.headers };
                            delete outHeaders.connection;
                            delete outHeaders["keep-alive"];
                            delete outHeaders["transfer-encoding"];
                            res.writeHead(proxyRes.statusCode || 502, outHeaders);
                            proxyRes.pipe(res);
                        }
                    );
                } catch {
                    if (!done) {
                        done = true;
                        res.status(502).json({ success: false, error: "backend unreachable" });
                    }
                    return;
                }
                proxyReq.on("timeout", () => {
                    try { proxyReq.destroy(); } catch {}
                    if (!done) {
                        done = true;
                        res.status(504).json({ success: false, error: "backend timeout" });
                    }
                });
                proxyReq.on("error", () => {
                    if (!done) {
                        done = true;
                        try {
                            res.status(502).json({ success: false, error: "backend unreachable" });
                        } catch {}
                    }
                });
                req.pipe(proxyReq);
            };
            targetApp.use(["/api", "/socket.io", "/health"], proxyHttp);
        }

        // Serve vite-prebuilt compressed assets (.br/.gz) when the client
        // accepts them. The vendor bundle is ~5MB raw but ~1MB brotli — far
        // more likely to survive a flaky Wi-Fi link to phones. Falls through
        // to plain express.static when no precompressed file matches.
        targetApp.use((req, res, next) => {
            try {
                if (req.method !== "GET") return next();
                if (!/\.(js|css|json|svg|html|txt|xml|map)$/i.test(req.path)) return next();
                const accept = String(req.headers["accept-encoding"] || "");
                const rel = decodeURIComponent(req.path).replace(/^\/+/, "");
                if (!rel || rel.includes("..")) return next();
                const abs = pathModule.normalize(pathModule.join(distDir, rel));
                if (!abs.startsWith(distDir)) return next();
                let stat = null;
                try {
                    stat = fsModule.statSync(abs);
                } catch {
                    return next();
                }
                if (!stat.isFile()) return next();
                for (const t of compressedTypes) {
                    if (!t.check.test(accept)) continue;
                    let cStat = null;
                    try {
                        cStat = fsModule.statSync(abs + t.ext);
                    } catch {
                        continue;
                    }
                    if (!cStat.isFile()) continue;
                    res.setHeader("Content-Encoding", t.encoding);
                    res.setHeader("Vary", "Accept-Encoding");
                    res.type(pathModule.extname(abs));
                    return res.sendFile(abs + t.ext);
                }
                return next();
            } catch {
                return next();
            }
        });

        targetApp.use(express.static(distDir, {
            // Hashed /assets/* files are immutable -> cache a year.
            // index.html (unhashed, references the hashes) must NEVER be
            // cached -> otherwise phones keep a stale copy pointing at
            // deleted builds and the app white-screens after every update.
            setHeaders: (res, filePath) => {
                if (filePath.endsWith("index.html")) {
                    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
                    res.setHeader("Pragma", "no-cache");
                } else if (filePath.includes(`${pathModule.sep}assets${pathModule.sep}`)) {
                    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
                }
            },
        }));

        // SPA fallback - exclude API and socket paths.
        // NOTE: /assets/* must 404 when missing (never fall through to
        // index.html) - otherwise a stale cached page gets HTML instead of
        // JS/CSS and dies with a cryptic MIME failure.
        targetApp.get("*", (req, res, next) => {
            if (
                req.path.startsWith("/api") ||
                req.path.startsWith("/socket.io") ||
                req.path.startsWith("/uploads") ||
                req.path.startsWith("/temp") ||
                req.path.startsWith("/public") ||
                req.path.startsWith("/health") ||
                req.path.startsWith("/assets/")
            ) {
                return next();
            }
            res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
            res.setHeader("Pragma", "no-cache");
            res.sendFile(pathModule.join(distDir, "index.html"));
        });
    }

    if (fsModule.existsSync(distDir)) {
        // Main backend also serves the SPA on its own origin (:5000).
        mountDist(app);

        // Dedicated frontend entry on :3000 (desktop/production): serves the
        // same dist but proxies /api + /socket.io to the backend, so phones
        // open :3000 and the frontend talks to :5000 same-origin (dev-like).
        // Disable with FRONTEND_PORT=0. Skipped automatically when it would
        // collide with the backend port (e.g. vite dev already owns :3000).
        const frontPortRaw = String(process.env.FRONTEND_PORT || "3000").trim().toLowerCase();
        const frontPort = Number(frontPortRaw);
        const frontDisabled = ["0", "off", "false", "no", "disabled"].includes(frontPortRaw) || !frontPort;
        if (!frontDisabled && frontPort !== backendPort()) {
            const frontApp = express();
            frontApp.use(compression({ threshold: 10240 }));
            mountDist(frontApp, { proxyBackend: true });
            const frontServer = createServer(frontApp);
            // WebSocket upgrade (socket.io) -> raw TCP pipe to the backend.
            frontServer.on("upgrade", (req, socket, head) => {
                try {
                    if (!req.url || !req.url.startsWith("/socket.io")) {
                        socket.destroy();
                        return;
                    }
                    const backend = net.connect(backendPort(), "127.0.0.1", () => {
                        try {
                            Logger.info(`🔌 socket.io client bridged :${frontPort} -> :${backendPort()}`);
                            const lines = [
                                `${req.method} ${req.url} HTTP/${req.httpVersion}`,
                                `Host: 127.0.0.1:${backendPort()}`,
                            ];
                            let forwarded = false;
                            for (const [k, v] of Object.entries(req.headers)) {
                                if (["host", "connection"].includes(String(k).toLowerCase())) continue;
                                if (String(k).toLowerCase() === "x-forwarded-for") forwarded = true;
                                lines.push(`${k}: ${v}`);
                            }
                            if (!forwarded) {
                                try {
                                    const peer = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
                                    if (peer) lines.push(`X-Forwarded-For: ${peer}`);
                                } catch {}
                            }
                            lines.push("Connection: Upgrade", "", "");
                            backend.write(lines.join("\r\n"));
                            if (head && head.length) backend.write(head);
                            socket.pipe(backend).pipe(socket);
                        } catch {
                            try { socket.destroy(); } catch {}
                            try { backend.destroy(); } catch {}
                        }
                    });
                    const kill = () => {
                        try { socket.destroy(); } catch {}
                        try { backend.destroy(); } catch {}
                    };
                    backend.on("error", kill);
                    socket.on("error", kill);
                } catch {
                    try { socket.destroy(); } catch {}
                }
            });
            frontServer.listen(frontPort, process.env.HOST || "0.0.0.0", () => {
                Logger.info(`🖥️ Frontend entry listening on :${frontPort} (proxies API to :${backendPort()})`);
            });
            frontServer.on("error", (e) => {
                // Port busy (e.g. vite dev owns :3000) -> non-fatal, :5000 still serves all.
                Logger.warn(`⚠️ Frontend entry :${frontPort} unavailable: ${e.message}`);
            });
        }

        Logger.info(`🖥️ Desktop mode: serving frontend from ${distDir}`);
    } else {
        Logger.warn(
            `⚠️ Desktop mode enabled but dist path not found: ${distDir}`
        );
    }
}

// REMOVED: Public bill viewing route for security reasons
// Bills should only be accessible through authenticated routes

// Error handling middleware
app.use(errorLogger);
app.use(notFound);
app.use(errorHandler);

// Add request debugging for order routes
app.use("/api/orders", (req, res, next) => {
    next();
});

const PORT = process.env.PORT || 5000;
// Bind to all interfaces so a second device on the LAN (Ethernet/WiFi, same
// subnet) can reach this server. Windows Firewall must allow inbound TCP on
// PORT and inbound UDP on LAN_DISCOVERY_PORT (default 41234).
const HOST = process.env.HOST || "0.0.0.0";

// Global readiness flag for /health endpoint
let serverReady = false;

// Zero-config LAN: try to open Windows Firewall silently (fire-and-forget,
// never blocks). Direct Ethernet cable works via APIPA with no manual IP.
ensureLanFirewall();

server.listen(PORT, HOST, async () => {
    Logger.info(`Server started on port ${PORT}`, {
        environment: process.env.NODE_ENV,
        port: PORT,
    });

    Logger.info(
        `🚀 Server running on port ${PORT} in ${process.env.NODE_ENV} mode`
    );
    Logger.info(`📊 Health check: http://localhost:${PORT}/health`);
    Logger.info(
        `🌐 CORS enabled for: ${
            process.env.FRONTEND_URL || "http://localhost:3000"
        }`
    );

    // Mark server as ready for health checks (lightweight)
    serverReady = true;

    // LAN mesh peer-sync (offline-first, works without Atlas): UDP discovery
    // on 224.0.0.1:41234 + direct HTTP push between devices. Disable with
    // LAN_PEER_SYNC_ENABLED=false.
    if (process.env.LAN_PEER_SYNC_ENABLED !== "false") {
        try {
            Logger.info("📡 Starting LAN mesh discovery (offline peer-sync)...");
            await lanMeshDiscovery.start();
            global.lanMeshDiscovery = lanMeshDiscovery;
            wirePeerCatchUp(); // auto-pull missing changes when a peer (re)appears
            // A: change-stream publisher — one observer for ALL local writes
            try {
                const { startLanChangePublisher } = await import("./utils/lanChangePublisher.js");
                await startLanChangePublisher().catch(() => {});
            } catch {}
            // B: catch-up heartbeat every 20s — ceiling on any miss
            try {
                const { startLanHeartbeat } = await import("./utils/lanPeerSync.js");
                startLanHeartbeat(20000);
            } catch {}
            // Instant UI: push peer join/leave to browsers the moment it happens
            // (badge + toast), so the user sees "device connected" immediately.
            try {
                // Auto-converge clocks when a peer appears with clearly wrong time (>10s).
                import("./utils/lanTimeSync.js").then((m) => {
                    try { lanMeshDiscovery.on("peer-up", (peer) => { try { m.maybeAutoTimeSync(peer); } catch {} }); } catch {}
                }).catch(() => {});
                lanMeshDiscovery.on("peer-up", (peer) => {
                    try { io.emit("lan:peer-up", { ...(peer || {}), count: lanMeshDiscovery.getPeers().length }); } catch {}
                });
                lanMeshDiscovery.on("peer-down", (peer) => {
                    try { io.emit("lan:peer-down", { ...(peer || {}), count: lanMeshDiscovery.getPeers().length }); } catch {}
                });
            } catch {}
            Logger.info(`✅ LAN mesh ready — reachable at http://${lanMeshDiscovery.getStatus().localIP}:${PORT}`);
        } catch (e) {
            Logger.warn("⚠️  LAN mesh discovery failed to start:", e.message);
        }
    } else {
        Logger.info("ℹ️  LAN mesh peer-sync disabled (LAN_PEER_SYNC_ENABLED=false)");
    }

    // Initialize scheduled tasks
    if (process.env.NODE_ENV === "production") {
        initializeScheduler();
        Logger.info("✅ Scheduler initialized in production mode");
    } else {
        initializeScheduler();
        Logger.info("✅ Scheduler initialized in development mode");
    }

    // Initialize LAN sync (B+C) after server is listening
    if (syncConfig.lanSync?.enabled) {
        try {
            Logger.info("🔄 Initializing LAN sync (B+C)...");
            const waitForDB = async () => {
                for (let i = 0; i < 10; i++) {
                    if (mongoose.connection.readyState === 1) return true;
                    await new Promise(r => setTimeout(r, 500));
                }
                return false;
            };
            const dbReady = await waitForDB();
            if (!dbReady) Logger.warn("⚠️  LAN sync: DB not ready, starting anyway");
            await lanSyncService.start(server, io);
            global.lanSyncService = lanSyncService;
            global.lanDiscovery = lanDiscovery;
            Logger.info("✅ LAN sync initialized");
        } catch (e) {
            Logger.error("❌ LAN sync failed to start:", e.message);
        }
    } else {
        Logger.info("ℹ️  LAN sync disabled (set LAN_SYNC_ENABLED=true to enable)");
    }

    // 🔧 HEAVY TASKS IN BACKGROUND — لا تحجب أول استجابة /health
    setImmediate(async () => {
        try {
            const { default: Bill } = await import('./models/Bill.js');
            const result = await Bill.updateMany(
                { status: 'paid', $expr: { $or: [{ $ne: ['$paid', '$total'] }, { $gt: ['$remaining', 0.01] }] } },
                [{ $set: { paid: '$total', remaining: 0 } }]
            );
            if (result.modifiedCount > 0) Logger.info(`✅ Fixed ${result.modifiedCount} paid bills (background)`);
        } catch (e) { Logger.error("Background bill fix failed:", e.message); }
    });

    // 🔄 SYNC INIT IN BACKGROUND — يبدأ بعد 30ث لضمان جاهزية Atlas
    setTimeout(async () => {
        if (!syncConfig.enabled && !syncConfig.lanSync?.enabled) return;
        if (global.__syncApplied) return;
        try {
            Logger.info("🔄 Initializing sync system (background)...");
            if (!global.__syncApplied) { applySyncToAllModels(); global.__syncApplied = true; }

            if (syncConfig.enabled) {
                try {
                    const loadedCount = await syncQueueManager.loadFromDisk();
                    if (loadedCount > 0) Logger.info(`📂 Loaded ${loadedCount} ops from queue`);
                } catch (e) { Logger.error("Queue load failed:", e.message); }
                syncWorker.start();
                syncMonitor.logStatus();
            }
            Logger.info("✅ Sync system initialized (background)");
        } catch (e) { Logger.error("Background sync init failed:", e.message); }
    }, 30000); // 30 ثانية بعد الاستماع
});

// Graceful shutdown
const gracefulShutdown = async (signal) => {
    Logger.info(`${signal} received, shutting down gracefully`);
    
    // إيقاف مراقب المزامنة
    if (syncStatusMonitor.isRunning) {
        syncStatusMonitor.stop();
    }
    
    // Stop LAN mesh discovery
    try {
        if (global.lanMeshDiscovery) await global.lanMeshDiscovery.stop();
    } catch (e) {
        Logger.error("❌ Error stopping LAN mesh discovery:", e.message);
    }

    // Stop LAN sync if enabled
    if (syncConfig.lanSync?.enabled) {
        try {
            Logger.info("🛑 Stopping LAN sync...");
            if (global.lanSyncService) await global.lanSyncService.stop();
            else {
                const { default: lanSvc } = await import("./services/sync/lanSyncService.js");
                await lanSvc.stop();
            }
            Logger.info("✅ LAN sync stopped");
        } catch (e) {
            Logger.error("❌ Error stopping LAN sync:", e.message);
        }
    }

    // Stop bidirectional sync components if enabled
    if (syncConfig.enabled && syncConfig.bidirectionalSync.enabled) {
        Logger.info("🛑 Stopping bidirectional sync...");
        
        try {
            // Stop Atlas Change Listener
            if (atlasChangeListener) {
                Logger.info("🛑 Stopping Atlas Change Listener...");
                await atlasChangeListener.stop();
                Logger.info("✅ Atlas Change Listener stopped");
            }
            
            // Stop Origin Tracker cleanup
            if (originTracker) {
                originTracker.stopCleanup();
                Logger.info("✅ Origin Tracker cleanup stopped");
            }
            
            // Log final bidirectional sync stats
            if (bidirectionalSyncMonitor) {
                bidirectionalSyncMonitor.logBidirectionalStatus();
            }
            
            Logger.info("✅ Bidirectional sync stopped successfully");
        } catch (error) {
            Logger.error("❌ Error stopping bidirectional sync:", error.message);
        }
    }
    
    // Stop polling service
    try {
        if (pollingService && pollingService.isRunning) {
            Logger.info("🛑 Stopping polling service...");
            pollingService.stop();
            Logger.info("✅ Polling service stopped");
        }
    } catch (error) {
        Logger.error("❌ Error stopping polling service:", error.message);
    }
    
    // Stop sync worker
    if (syncConfig.enabled) {
        Logger.info("🛑 Stopping sync worker...");
        syncWorker.stop();
        
        // Cleanup sync queue manager (stop auto-save timer)
        syncQueueManager.cleanup();
        
        // Persist queue if enabled
        if (syncConfig.persistQueue && !syncQueueManager.isEmpty()) {
            try {
                Logger.info(`💾 Persisting ${syncQueueManager.size()} operations to disk...`);
                await syncQueueManager.persistToDisk();
                Logger.info("✅ Queue persisted to disk successfully");
            } catch (error) {
                Logger.error("❌ Failed to persist queue:", error.message);
            }
        } else if (syncQueueManager.isEmpty()) {
            Logger.info("ℹ️  Queue is empty, no persistence needed");
        }
        
        // Log final stats
        syncMonitor.logStatus();
    }
    
    // Close database connections
    try {
        Logger.info("🔒 Closing database connections...");
        await dualDatabaseManager.closeConnections();
        Logger.info("✅ Database connections closed");
    } catch (error) {
        Logger.error("❌ Error closing database connections:", error.message);
    }
    
    // Close server
    server.close(() => {
        Logger.info("✅ Server closed");
        process.exit(0);
    });
    
    // Force close after 10 seconds
    setTimeout(() => {
        Logger.error("⚠️ Forced shutdown after timeout");
        process.exit(1);
    }, 10000);
};

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

// Handle uncaught exceptions
process.on("uncaughtException", (err) => {
    Logger.error("Uncaught Exception", {
        error: err.message,
        stack: err.stack,
    });
    process.exit(1);
});

// Handle unhandled promise rejections
process.on("unhandledRejection", (err) => {
    Logger.error("Unhandled Rejection", {
        error: err.message,
        stack: err.stack,
    });
    server.close(() => {
        process.exit(1);
    });
});

export default app;

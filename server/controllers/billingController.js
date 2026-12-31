import { getOrganizationId, organizationFilter } from '../utils/organization.js';
import crypto from "crypto";
import mongoose from "mongoose";
import Bill from "../models/Bill.js";
import Order from "../models/Order.js";
import Session from "../models/Session.js";
import Table from "../models/Table.js";
import Device from "../models/Device.js";
import Organization from "../models/Organization.js";
import Logger from "../middleware/logger.js";
import NotificationService from "../services/notificationService.js";
import Subscription from "../models/Subscription.js";
import User from "../models/User.js";
import { sendSubscriptionNotification } from "./notificationController.js";
import { createFawryPayment } from "../services/fawryService.js";
import performanceMetrics from "../utils/performanceMetrics.js";
import dualDatabaseManager from "../config/dualDatabaseManager.js";
import syncConfig from "../config/syncConfig.js";
import { createTombstone, createTombstones } from "../utils/tombstoneHelper.js";
import { aggregateItemsWithPayments, expandAggregatedItemsForPayment,
createItemKey, orderRateBucket } from "../utils/billAggregation.js";
import { round2 as r2, roundSessionCost, percentAmount, moneyEquals } from "../utils/money.js";
import { planPayment } from "../utils/paymentPolicy.js";
import { recordLedgerEntry, newIdempotencyKey, normalizeIdempotencyKey } from "../services/paymentLedgerService.js";
import { logAudit } from "../utils/auditHelper.js";
import { resolveMenuItemIds, matchingOrderIds, menuBillCondition } from "../utils/menuFilter.js";

// ── توزيع خصم الطلب تناسبيًا على الوحدات (للتحصيل الصافي) ──
const orderDiscountRate = (order) => {
    const sub = (order?.items || []).reduce((s, it) => s + (Number(it.price) || 0) * (Number(it.quantity) || 0), 0);
    if (!(sub > 0)) return 0;
    const d = (Number(order?.fixedDiscount?.amount) || 0) + (Number(order?.discount) || 0);
    return Math.min(1, Math.max(0, d / sub));
};
// خريطة معدل خصم الطلبات لفاتورة (للترحيل الصافي — مستقلة عن populate)
const orderRatesForBill = async (bill) => {
    const map = new Map();
    try {
        const ids = (bill.orders || [])
            .map((o) => String((o && o._id) || o || ''))
            .filter((s) => /^[a-f\d]{24}$/i.test(s));
        if (ids.length === 0) return map;
        const docs = await Order.find({ _id: { $in: ids } })
            .select('items fixedDiscount discount')
            .lean();
        for (const d of docs) map.set(String(d._id), orderDiscountRate(d));
    } catch {}
    return map;
};
// حصة الخصم لسطر مجمع — فقط من طلبات مجموعته (نفس معدل الخصم).
// خصم طلب لا يتسرب أبدًا لأصناف مشابهة في طلب آخر.
const rowDiscountShare = (row, orders) => {
    let share = 0;
    const key = createItemKey(row.name, row.price, row.addons, row.variant);
    const rowOrder = (orders || []).find((o) => String(o._id || o.id) === String(row.orderId));
    const bucket = orderRateBucket(rowOrder);
    for (const o of orders || []) {
        if (orderRateBucket(o) !== bucket) continue;
        const rate = orderDiscountRate(o);
        if (!(rate > 0)) continue;
        for (const it of o?.items || []) {
            if (createItemKey(it.name, it.price, it.addons, it.variant) !== key) continue;
            share += r2((Number(it.price) || 0) * (Number(it.quantity) || 0) * rate);
        }
    }
    return r2(share);
};
import { getUserLanguage } from "../utils/localeHelper.js";
import { getTableName } from "../utils/translations.js";
import { getInstanceId } from "../utils/instanceId.js";
import { actorFromReq } from "../utils/actorInfo.js";
import { writeToAtlas } from "../utils/atlasWrite.js";
import { getId, sameId } from "../utils/idUtils.js";
import cache from "../utils/simpleCache.js";
import { getVersion } from "../utils/cacheVersion.js";
import MenuItem from "../models/MenuItem.js";
import InventoryItem from "../models/InventoryItem.js";
import {
    convertQuantity,
    calculateTotalInventoryNeeded,
    validateInventoryAvailability,
    calculateOrderTotalCost,
} from "../utils/orderUtils.js";

const FAWRY_MERCHANT_CODE = process.env.FAWRY_MERCHANT_CODE || "YOUR_MERCHANT_CODE";
const FAWRY_SECURE_KEY = process.env.FAWRY_SECURE_KEY || "YOUR_SECURE_KEY";
const VALID_SUBSCRIPTION_AMOUNTS = { monthly: 299, yearly: 2999 };

// ── الخصم اليدوي يتطلب صلاحية مستقلة (canApplyManualDiscount أو all) ──
function canApplyManualDiscount(user) {
    try {
        if (user && typeof user.hasPermission === 'function') return user.hasPermission('canApplyManualDiscount') === true;
        const perms = user?.permissions || [];
        return perms.includes('all') || perms.includes('canApplyManualDiscount');
    } catch { return false; }
}
function discountForbidden(res) {
    return res.status(403).json({ success: false, message: 'ليس لديك صلاحية تطبيق خصم يدوي' });
}
// هل التغيير يمس الخصم فعلياً؟ (تجاهل 0→0 حتى لا يُمنع الحفظ العادي)
function discountTouched(newVal, oldVal) {
    const n = Number(newVal) || 0;
    const o = Number(oldVal) || 0;
    return n !== o && (n > 0 || o > 0);
}

// ── مفتاح منع تكرار موحّد لكل مسارات الدفع ──
function requestPaymentKey(req) {
    return normalizeIdempotencyKey(req.body?.idempotencyKey) || newIdempotencyKey();
}

// هل سبق تسجيل نفس المفتاح على الفاتورة؟ (دفعات كاملة أو جزئية)
function findPaymentByKey(bill, key) {
    if (!key) return null;
    return [...(bill.payments || []), ...(bill.paymentHistory || [])]
        .find((p) => p?.idempotencyKey && p.idempotencyKey === key) || null;
}

// ── Helper: instant <100ms emit for bills + table status, keeps DB writes immediate ──
function emitBillUpdated(req, bill, type = "updated", opts) {
    // invalidate getBill cache (<50ms) — fire-and-forget
    try {
        const orgIdInv = getOrganizationId(req.user);
        const bidInv = bill?._id || bill?.id;
        if (orgIdInv && bidInv) {
            cache.delete(`bill:${String(orgIdInv)}:${String(bidInv)}`);
            cache.deleteByPrefix(`bills:${String(orgIdInv)}`);
        }
    } catch {}
    // fire-and-forget Atlas write — local save already done before emit
    try {
        if (bill?._id) writeToAtlas('bills', 'upsert', bill.toObject ? bill.toObject() : bill, { _id: bill._id });
    } catch {}
    if (!req.io || !bill) return;
    try {
        const orgId = getOrganizationId(req.user);
        if (!orgId) return;
        const orgStr = String(orgId);
        // colon + dash rooms, both event names for compatibility
        req.io.to(`org:${orgStr}`).to(`org-${orgStr}`).emit('bill-update', { type, bill });
        try {
            if (typeof req.io.notifyBillUpdate === "function") {
                req.io.notifyBillUpdate(type, bill, req.user.organization, opts);
            } else {
                req.io.to(`org:${orgStr}`).to(`org-${orgStr}`).emit(
                    type === "created" ? "bill:created" : type === "deleted" ? "bill:deleted" : "bill:updated",
                    bill
                );
            }
        } catch {}
        // also emit colon mutation for instant tables/bills sync
        try {
            req.io.to(`org:${orgStr}`).to(`org-${orgStr}`).emit(type === "created" ? 'bill:created' : type === "deleted" ? 'bill:deleted' : 'bill:updated', bill);
        } catch {}
        if (bill.table) {
            try {
                const tbl = bill.table?._id || bill.table;
                req.io.to(`org:${orgStr}`).to(`org-${orgStr}`).emit('table:statusChanged', { tableId: tbl, status: bill.status === 'paid' || bill.status === 'cancelled' ? 'empty' : 'occupied' });
                req.io.to(`org:${orgStr}`).to(`org-${orgStr}`).emit('table-status-update', { tableId: tbl, status: bill.status === 'paid' || bill.status === 'cancelled' ? 'empty' : 'occupied' });
            } catch {}
        }
    } catch (e) { Logger.warn('emitBillUpdated failed', e.message); }
}
function emitBillDeleted(req, billId, tableId, extra) {
    try {
        const orgIdInv = getOrganizationId(req.user);
        if (orgIdInv && billId) {
            cache.delete(`bill:${String(orgIdInv)}:${String(billId)}`);
            cache.deleteByPrefix(`bills:${String(orgIdInv)}`);
        }
    } catch {}
    try { if (billId) writeToAtlas('bills', 'delete', null, { _id: billId }); } catch {}
    if (!req.io) return;
    try {
        const orgId = getOrganizationId(req.user);
        if (!orgId) return;
        const orgStr = String(orgId);
        // حمولة غنية (رقم الفاتورة) لتوست النشاط — واستدعاء واحد فقط لمنع صفّي إشعار (race في الـ dedup)
        const payload = { _id: billId, ...(extra && typeof extra === 'object' ? extra : {}) };
        req.io.to(`org:${orgStr}`).to(`org-${orgStr}`).emit('bill-update', { type: 'deleted', bill: payload });
        try {
            if (typeof req.io.notifyBillUpdate === "function") {
                req.io.notifyBillUpdate("deleted", payload, req.user.organization);
            } else {
                req.io.to(`org:${orgStr}`).to(`org-${orgStr}`).emit('bill:deleted', payload);
            }
        } catch {}
        try { req.io.to(`org:${orgStr}`).to(`org-${orgStr}`).emit('bill:deleted', payload); } catch {}
        if (tableId) {
            try {
                req.io.to(`org:${orgStr}`).to(`org-${orgStr}`).emit('table:statusChanged', { tableId, status: 'empty' });
                req.io.to(`org:${orgStr}`).to(`org-${orgStr}`).emit('table-status-update', { tableId, status: 'empty' });
            } catch {}
        }
    } catch {}
}
function invalidateBillCache(orgId, billId) {
    if (!orgId || !billId) return;
    try { cache.delete(`bill:${String(orgId)}:${String(billId)}`); } catch {}
    try { cache.deleteByPrefix(`bills:${String(orgId)}`); } catch {}
    try { cache.deleteByPrefix(`bill:${String(orgId)}`); } catch {}
}

// دالة لتحويل الأرقام الإنجليزية إلى العربية
const convertToArabicNumbers = (str) => {
    const arabicNumbers = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];
    return str.replace(/[0-9]/g, (match) => arabicNumbers[parseInt(match)]);
};

/**
 * Helper function to update table status based on unpaid bills
 * Requirements: 2.1, 2.2, 2.3, 2.4, 2.5
 * @param {ObjectId|Object} tableId - The table ID or table object to update
 * @param {ObjectId} organizationId - The organization ID for filtering bills
 * @param {Object} io - Socket.IO instance for emitting events (optional)
 * @returns {Promise<string|null>} The new table status or null if no table
 */
async function updateTableStatusIfNeeded(tableId, organizationId, io = null) {
    if (!tableId) {
        return null;
    }

    // Extract the actual ID if tableId is an object
    const actualTableId = tableId._id || tableId;

    try {
        const table = await Table.findOne({
            _id: actualTableId,
            ...organizationFilter(organizationId),
        }).select("number");

        if (!table) {
            return null;
        }

        // Support both the current table reference and legacy tableNumber bills.
        const unpaidBills = await Bill.find({
            $or: [
                { table: actualTableId },
                { tableNumber: table.number },
            ],
            status: { $in: ["draft", "partial", "overdue"] },
            ...organizationFilter(organizationId),
        });

        // Determine new status: occupied if there are unpaid bills, empty otherwise
        const newStatus = unpaidBills.length > 0 ? "occupied" : "empty";

        // Update table status
        await Table.findOneAndUpdate(
            { _id: actualTableId, ...organizationFilter(organizationId) },
            { status: newStatus }
        );

        Logger.info(
            `✓ Table status updated to '${newStatus}' for table: ${actualTableId} (${unpaidBills.length} unpaid bills)`
        );

        // Emit table status update event if io is provided — scoped to org, both dash & colon rooms, both event names
        if (io) {
            try {
                const orgStr = String(organizationId?._id || organizationId);
                const payload = { tableId: actualTableId, status: newStatus };
                io.to(`org:${orgStr}`).to(`org-${orgStr}`).emit("table-status-update", payload);
                io.to(`org:${orgStr}`).to(`org-${orgStr}`).emit("table:statusChanged", payload);
                if (typeof io.notifyTableStatusUpdate === 'function') {
                    io.notifyTableStatusUpdate(payload, organizationId);
                }
            } catch {}
        }

        return newStatus;
    } catch (error) {
        Logger.error("خطأ في تحديث حالة الطاولة", error);
        // Don't throw error - table status update failure shouldn't break bill operations
        return null;
    }
}

// ── مشترك: بناء استعلام قائمة الفواتير من باراميترات الطلب ─────────────────
// يُستخدم في getBills وgetBillsTotals لضمان تطابق الفلاتر حرفيًا.
// أي تعديل على الفلاتر هنا ينعكس على القائمة والإجماليات معًا.
const buildBillsListQuery = async (req) => {
    const {
        status,
        table,
        tableNumber,
        customerName,
        q,
        all,
        fulfillmentType,
        startDate,
        endDate,
        deliveryStatus,
    } = req.query;

    const unpaidStatuses = ['draft', 'partial', 'overdue'];
    const query = {};

    // Support both table ObjectId and legacy tableNumber filtering
    // Priority: table parameter > tableNumber parameter
    if (table) {
        // New table parameter (ObjectId)
        if (mongoose.Types.ObjectId.isValid(table)) {
            query.table = new mongoose.Types.ObjectId(table);
        } else {
            return { invalidTable: true };
        }
    } else if (tableNumber) {
        // Check if tableNumber is a valid ObjectId (for table field filtering)
        if (mongoose.Types.ObjectId.isValid(tableNumber)) {
            query.table = new mongoose.Types.ObjectId(tableNumber);
        } else {
            // Legacy support for tableNumber field
            query.tableNumber = tableNumber;
        }
    }

    if (customerName) {
        query.customerName = { $regex: customerName, $options: "i" };
    }

    // Date range filter on creation time (Bills archive page)
    if (startDate || endDate) {
        query.createdAt = {};
        if (startDate) {
            const sd = new Date(startDate);
            if (!Number.isNaN(sd.getTime())) query.createdAt.$gte = sd;
        }
        if (endDate) {
            const ed = new Date(endDate);
            if (!Number.isNaN(ed.getTime())) query.createdAt.$lte = ed;
        }
        if (Object.keys(query.createdAt).length === 0) delete query.createdAt;
    }

    if (['dine_in', 'takeaway', 'delivery'].includes(fulfillmentType)) {
        query.fulfillmentType = fulfillmentType;
    }

    // Delivery pipeline status (also matches legacy docs without the field as preparing)
    if (['preparing', 'out_for_delivery', 'delivered'].includes(deliveryStatus)) {
        query['deliveryInfo.status'] = deliveryStatus === 'preparing'
            ? { $in: ['preparing', null] }
            : deliveryStatus;
    }

    // Default: fetch ONLY unpaid bills for Tables page logic
    // status: { $in: ['draft','partial','overdue'] }
    // Keep ability to fetch all if query ?all=true or ?status=paid is passed
    const isAll = all === 'true' || all === true;
    // status accepts a single value or a comma-separated list (e.g. draft,partial,overdue)
    const statusList = typeof status === 'string'
        ? status.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
    if (q && q.trim()) {
        const qt = q.trim();
        // توحيد الأرقام العربية/الفارسية (٠١٢٣) إلى ASCII — للبحث المرن بالهاتف
        const normDigits = (s) => String(s || '')
            .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
            .replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
        // هروب رموز الـ regex (مثل + ( ) [ ]) حتى لا يكسر البحث بأرقام الهواتف — يكراش 500 بدونها
        const escQt = qt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const qOr = [
            { billNumber: { $regex: escQt, $options: "i" } },
            { customerName: { $regex: escQt, $options: "i" } },
            { customerPhone: { $regex: escQt, $options: "i" } },
            { notes: { $regex: escQt, $options: "i" } },
            { 'deliveryInfo.customerName': { $regex: escQt, $options: "i" } },
            { 'deliveryInfo.phone': { $regex: escQt, $options: "i" } },
            { 'deliveryInfo.address': { $regex: escQt, $options: "i" } },
        ];
        if (mongoose.Types.ObjectId.isValid(qt)) {
            qOr.push({ _id: qt });
        }
        // لو النص فيه أرقام عربية، ابحث أيضاً بالنسخة المحولة لـ ASCII في حقول الهاتف
        const normQt = normDigits(qt);
        if (normQt !== qt) {
            const escNorm = normQt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            qOr.push({ customerPhone: { $regex: escNorm, $options: "i" } });
            qOr.push({ 'deliveryInfo.phone': { $regex: escNorm, $options: "i" } });
        }
        // بحث مرن برقم الهاتف: تجاهل الفواصل (مسافة/شرطة/أقواس) وتوحيد كود الدولة
        // مثال: "0111 234 5678" تطابق "+2011112345678" والعكس — لأن التخزين والكتابة بصيغ مختلفة
        // جزء من الرقم يكفي (2+ أرقام) — مش شرط الرقم كامل
        const qDigits = normDigits(qt).replace(/\D/g, '');
        if (qDigits.length >= 2) {
            const variants = new Set([qDigits]);
            if (/^01\d{9}$/.test(qDigits)) variants.add('20' + qDigits.slice(1));   // 01xxxxxxxxx → 201xxxxxxxxx
            if (/^20\d{10}$/.test(qDigits)) variants.add('0' + qDigits.slice(2));   // 201xxxxxxxxx → 01xxxxxxxxx
            if (/^0020\d{10}$/.test(qDigits)) variants.add('0' + qDigits.slice(4)); // 00201xxxxxxxxx → 01xxxxxxxxx
            for (const v of variants) {
                // [^0-9]* بين الأرقام = أي فواصل في الرقم المخزن (الأرقام نفسها آمنة للـ regex)
                const flexRx = v.split('').join('[^0-9]*');
                qOr.push({ customerPhone: { $regex: flexRx } });
                qOr.push({ 'deliveryInfo.phone': { $regex: flexRx } });
            }
        }
        // بحث برقم الطلب أو اسم الصنف داخل الطلبات — رقم الطلب يظهر الكارت الخاص به
        // مهم للتيك أوي والدليفري (جزء من الرقم يكفي)
        if (escQt.length >= 2) {
            try {
                const matchingOrders = await Order.find({
                    organization: getOrganizationId(req.user),
                    isDeleted: { $in: [false, null] },
                    $or: [
                        { orderNumber: { $regex: escQt, $options: "i" } },
                        { 'items.name': { $regex: escQt, $options: "i" } },
                    ],
                }).select('_id').limit(200).lean();
                if (matchingOrders.length > 0) {
                    qOr.push({ orders: { $in: matchingOrders.map((o) => o._id) } });
                }
            } catch { /* البحث بالطلبات اختياري — تجاهل عند الفشل */ }
        }
        query.$or = qOr;
        if (statusList.length === 1) query.status = statusList[0];
        else if (statusList.length > 1) query.status = { $in: statusList };
    } else if (statusList.length === 1) {
        query.status = statusList[0];
    } else if (statusList.length > 1) {
        query.status = { $in: statusList };
    } else if (isAll) {
        // no status filter - fetch all
    } else {
        query.status = { $in: unpaidStatuses };
    }

    query.organization = getOrganizationId(req.user);

    // فلتر المنيو (قسم/فئة/صنف): الفواتير التي تحتوي أصنافًا مطابقة فقط.
    // يُضاف كشرط $and مستقل حتى يتعايش مع $or البحث النصي أعلاه.
    const menuItemIds = await resolveMenuItemIds(organizationFilter(req.user), req.query);
    if (menuItemIds !== null) {
        if (menuItemIds.length === 0) {
            query.$and = [...(query.$and || []), { _id: { $in: [] } }];
        } else {
            const orderIds = await matchingOrderIds(organizationFilter(req.user), menuItemIds);
            query.$and = [...(query.$and || []), menuBillCondition(orderIds, menuItemIds)];
        }
    }

    return { query, isAll, statusList, unpaidStatuses };
};

// ── مشترك: الحساب الحي للفواتير غير المدفوعة ذات الجلسات النشطة ───────────
// نفس منطق getBills حرفيًا — أي تعديل هنا ينعكس على القائمة والإجماليات معًا.
const applyBillsLiveTotals = async (bills, unpaidStatuses) => {
    const now = new Date();
    // Batch fetch Device rates only for bills needing liveCost to avoid heavy populate
    const billsNeedingLive = bills.filter(
        (b) => unpaidStatuses.includes(b.status) && Array.isArray(b.sessions) && b.sessions.some((s) => s.status === 'active')
    );
    let deviceMap = new Map();
    if (billsNeedingLive.length > 0) {
        const deviceIds = [
            ...new Set(
                billsNeedingLive
                    .flatMap((b) => b.sessions.filter((s) => s.status === 'active' && s.deviceId).map((s) => String(s.deviceId)))
                    .filter(Boolean)
            ),
        ];
        if (deviceIds.length > 0) {
            try {
                const devices = await Device.find({ _id: { $in: deviceIds } })
                    .select('type hourlyRate playstationRates')
                    .lean();
                devices.forEach((d) => deviceMap.set(String(d._id), d));
            } catch (e) {
                // fallback: no device rates available, live calc will use 0 rates
            }
        }
    }

    for (const bill of bills) {
        if (!unpaidStatuses.includes(bill.status)) continue;
        if (!bill.sessions || !bill.sessions.some((s) => s.status === 'active')) continue;
        let liveSessionsTotal = 0;
        for (const s of bill.sessions) {
            if (s.status !== 'active') {
                liveSessionsTotal += Number(s.finalCost) || Number(s.totalCost) || 0;
            } else {
                // device may be ObjectId (not populated) - lookup from deviceMap
                const device = s.deviceId && typeof s.deviceId === 'object' && s.deviceId.type ? s.deviceId : deviceMap.get(String(s.deviceId)) || null;
                const getRate = (controllers) => {
                    if (device && device.type === 'playstation' && device.playstationRates) {
                        return device.playstationRates[String(controllers)] || 0;
                    } else if (device && device.type === 'computer') {
                        return device.hourlyRate || 0;
                    }
                    return 0;
                };
                let total = 0;
                if (!s.controllersHistory || s.controllersHistory.length === 0) {
                    const startMs = s.startTime ? new Date(s.startTime).getTime() : 0;
                    if (startMs) {
                        const durMin = Math.max(0, (now.getTime() - startMs) / 60000);
                        const rate = getRate(s.controllers || 1);
                        total = (durMin * rate) / 60;
                    }
                } else {
                    for (const period of s.controllersHistory) {
                        const pEnd = period.to ? new Date(period.to).getTime() : now.getTime();
                        const pStart = period.from ? new Date(period.from).getTime() : 0;
                        if (pStart && pEnd > pStart) {
                            const durMin = (pEnd - pStart) / 60000;
                            const rate = getRate(period.controllers || 1);
                            total += (durMin * rate) / 60;
                        }
                    }
                }
                liveSessionsTotal += roundSessionCost(total);
            }
        }
        const ordersTotal = Array.isArray(bill.orders)
            ? bill.orders.reduce((sum, o) => sum + (Number(o.finalAmount) || Number(o.totalAmount) || 0), 0)
            : 0;
        let liveSubtotal;
        // رسوم التوصيل متى وُجدت (دليفري أو وثائق قديمة بلا نوع) — التيك أوي مستثنى.
        // مسارها يبني من الأجزاء + الرسوم متجاوزاً المشتق المخزن الذي قد يفتقدها.
        const liveDeliveryFee = (bill.fulfillmentType !== 'takeaway' ? Number(bill.deliveryInfo?.deliveryFee) || 0 : 0);
        if (liveDeliveryFee > 0) {
            liveSubtotal = ordersTotal + liveSessionsTotal + liveDeliveryFee;
        } else if (ordersTotal > 0 || (Array.isArray(bill.orders) && bill.orders.length > 0 && typeof bill.orders[0] === 'object' && 'totalAmount' in bill.orders[0])) {
            liveSubtotal = ordersTotal + liveSessionsTotal;
        } else {
            const staleSessions = bill.sessions.reduce((sum, s) => sum + (Number(s.totalCost) || Number(s.finalCost) || 0), 0);
            const staleSubtotal = Number(bill.subtotal) || 0;
            const ordersPart = Math.max(0, staleSubtotal - staleSessions);
            liveSubtotal = ordersPart + liveSessionsTotal;
        }
        let discountAmt = 0;
        if (bill.discountPercentage && bill.discountPercentage > 0) {
            discountAmt = percentAmount(liveSubtotal, bill.discountPercentage);
        } else {
            discountAmt = Number(bill.discount) || 0;
        }
        const liveTotal = r2(Math.max(0, liveSubtotal + (Number(bill.tax) || 0) - discountAmt));
        const liveRemaining = r2(Math.max(0, liveTotal - (Number(bill.paid) || 0)));
        bill.subtotal = r2(liveSubtotal);
        bill.total = liveTotal;
        bill.remaining = liveRemaining;
        if (bill.discountPercentage) bill.discount = discountAmt;
        // شفاء قرائي: فواتير الرسوم بلا جلسات نشطة — المشتق المخزن قد يفتقدها
        if ((!bill.sessions || !bill.sessions.some((s) => s.status === 'active')) && bill.fulfillmentType !== 'takeaway' && (Number(bill.deliveryInfo?.deliveryFee) || 0) > 0) {
            const feeOnly = Number(bill.deliveryInfo.deliveryFee) || 0;
            const oOnly = Array.isArray(bill.orders)
                ? bill.orders.reduce((sum, o) => sum + (Number(o.finalAmount) || Number(o.totalAmount) || 0), 0)
                : 0;
            const sOnly = Array.isArray(bill.sessions)
                ? bill.sessions.reduce((sum, s) => sum + (Number(s.finalCost) || Number(s.totalCost) || 0), 0)
                : 0;
            const sub2 = r2(oOnly + sOnly + feeOnly);
            let disc2 = 0;
            if (bill.discountPercentage && bill.discountPercentage > 0) disc2 = percentAmount(sub2, bill.discountPercentage);
            else disc2 = Number(bill.discount) || 0;
            const tot2 = r2(Math.max(0, sub2 + (Number(bill.tax) || 0) - disc2));
            bill.subtotal = sub2;
            bill.total = tot2;
            bill.remaining = r2(Math.max(0, tot2 - (Number(bill.paid) || 0)));
            if (bill.discountPercentage) bill.discount = disc2;
        }
    }
};

// @desc    Get all bills
// @route   GET /api/bills
// @access  Private
export const getBills = async (req, res) => {
    const queryStartTime = Date.now();
    
    try {
        const {
            status,
            tableNumber,
            table,  // Support table parameter (ObjectId)
            page = 1,
            limit = 50,
            startDate,  // ISO date — filters bills by createdAt (Bills archive page)
            endDate,    // ISO date — filters bills by createdAt (Bills archive page)
            customerName,
            q,  // Search by bill number or ID - bypasses the default visibility filter
            all, // if all=true fetch all bills (paginated), otherwise unpaid only
            fulfillmentType, // dine_in | takeaway | delivery — server-side filter for paged views
            sort, // newest (default, createdAt desc) | oldest (createdAt asc) — Bills archive page
            deliveryStatus, // preparing | out_for_delivery | delivered — delivery pipeline filter
            mode, // mode=list → صفوف خفيفة للقوائم (بلا أصناف/مدفوعات مفصلة) — التفاصيل عبر getBill
        } = req.query;

        const __bq = await buildBillsListQuery(req);
        if (__bq.invalidTable) {
            return res.status(400).json({
                success: false,
                message: "معرف الطاولة غير صحيح",
            });
        }
        const { query, isAll, statusList, unpaidStatuses } = __bq;
        // (بناء الاستعلام الكامل في buildBillsListQuery أعلاه)

        // ── SimpleCache 10s TTL for getBills — fast fetch (<50ms) ──
        // Version key: any Bill write bumps getVersion("bills"), so the cache
        // never serves stale data after a change (local or from sync).
        const billsOrgId = String(getOrganizationId(req.user));
        const billsCacheKey = `bills:${billsOrgId}:${getVersion("bills")}:${JSON.stringify({ status, table, tableNumber, customerName, q, all, page, limit, fulfillmentType, deliveryStatus, mode, startDate, endDate, sort, menuSectionIds: req.query.menuSectionIds, menuCategoryIds: req.query.menuCategoryIds, menuItemIds: req.query.menuItemIds })}`;
        const cachedBills = cache.get(billsCacheKey);
        if (cachedBills && !q) {
            return res.json(cachedBills);
        }

        // Pagination: default no limit for unpaid (<200); paginate when all=true
        // OR when the client sends an explicit page (infinite-scroll views).
        // Limit capped at 500 per page (largest legitimate use: table modal fetch).
        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const limitNum = Math.min(500, Math.max(1, parseInt(limit, 10) || 50));
        const shouldPaginate = isAll || req.query.page !== undefined;

        // وضع القوائم: صفوف خفيفة (أرقام/حالات/إجماليات) — الأصناف والمدفوعات
        // المفصلة تُجلب عبر getBill عند فتح الفاتورة/الدفع/الطباعة. يقلص الحمولة ~90%.
        const isListMode = mode === 'list';
        let billQuery = Bill.find(query)
            .select(isListMode
                ? 'billNumber table status total remaining paid subtotal discount discountPercentage tax billType fulfillmentType deliveryInfo customerName customerPhone sessions orders createdAt updatedAt createdBy updatedBy'
                : 'billNumber table status total remaining paid subtotal discount discountPercentage tax billType fulfillmentType deliveryInfo customerName customerPhone sessions orders itemPayments sessionPayments createdAt updatedAt createdBy updatedBy')
            .populate({
                path: "table",
                select: "number name",
            })
            .populate("createdBy", "name")
            .populate("updatedBy", "name")
            .populate({
                path: "sessions",
                select: isListMode
                    ? "_id deviceName deviceNumber deviceType status startTime endTime controllers controllersHistory totalCost finalCost deviceId"
                    : "deviceName deviceNumber deviceType status startTime endTime controllers controllersHistory discount totalCost finalCost deviceId",
                populate: {
                    path: "deviceId",
                    select: "type hourlyRate playstationRates",
                },
            })
            .populate(isListMode
                ? {
                    // الأصناف خاماً للعدّ والعرض — بلا تعبئة menuItem (الأثقل).
                    path: "orders",
                    select: "_id orderNumber status totalAmount finalAmount fixedDiscount discount fulfillmentType createdAt items",
                }
                : {
                    path: "orders",
                    select: "items totalAmount finalAmount fixedDiscount discount status createdAt",
                    populate: {
                        path: "items.menuItem",
                        select: "name arabicName preparationTime price",
                    },
                })
            .sort({ createdAt: sort === 'oldest' ? 1 : -1 })
            .lean();

        if (shouldPaginate) {
            billQuery = billQuery.skip((pageNum - 1) * limitNum).limit(limitNum);
        }

        const bills = await billQuery;

        // ── حساب حي للجلسات النشطة (نفس منطق applyBillsLiveTotals) ──
        await applyBillsLiveTotals(bills, unpaidStatuses);

        // (نُقلت الحلقة إلى applyBillsLiveTotals أعلاه)
        // (نُقل الشفاء إلى applyBillsLiveTotals أعلاه)

        const total = await Bill.countDocuments(query);

        const queryExecutionTime = Date.now() - queryStartTime;

        Logger.queryPerformance('/api/bills', queryExecutionTime, bills.length, {
            filters: { status, table, tableNumber, customerName, all },
            totalRecords: total
        });

        performanceMetrics.recordQuery({
            endpoint: '/api/bills',
            executionTime: queryExecutionTime,
            recordCount: bills.length,
            filters: { status, table, tableNumber, customerName, all },
        });

        let responsePayload;
        if (shouldPaginate) {
            responsePayload = {
                success: true,
                count: bills.length,
                total,
                page: pageNum,
                limit: limitNum,
                totalPages: Math.ceil(total / limitNum),
                hasMore: pageNum * limitNum < total,
                data: bills
            };
        } else {
            responsePayload = {
                success: true,
                count: bills.length,
                total,
                data: bills
            };
        }
        try { cache.set(billsCacheKey, responsePayload, 10); } catch {}
        return res.json(responsePayload);
    } catch (error) {
        Logger.error("خطأ في جلب الفواتير", {
            error: error.message,
            executionTime: `${Date.now() - queryStartTime}ms`
        });
        res.status(500).json({
            success: false,
            message: "خطأ في جلب الفواتير",
            error: error.message,
        });
    }
};

// @desc    Bills totals over the FULL filtered set (no pagination cap)
// @route   GET /api/billing/totals
// @access  Private
// نفس فلاتر getBills حرفيًا عبر buildBillsListQuery + نفس الحساب الحي.
// الملغاة مستبعدة من الإجمالي إلا لو طُلبت صراحة (status=cancelled).
export const getBillsTotals = async (req, res) => {
    try {
        const __bq = await buildBillsListQuery(req);
        if (__bq.invalidTable) {
            return res.status(400).json({
                success: false,
                message: "معرف الطاولة غير صحيح",
            });
        }
        const { query, statusList, unpaidStatuses } = __bq;
        const { q } = req.query;

        // استبعاد الملغاة من الإجمالي — إلا لو طُلبت صراحة
        if (!statusList.includes('cancelled')) {
            if (query.status === undefined) {
                query.status = { $ne: 'cancelled' };
            } else if (query.status && typeof query.status === 'object' && Array.isArray(query.status.$in)) {
                const rest = query.status.$in.filter((s) => s !== 'cancelled');
                query.status = rest.length > 0 ? { $in: rest } : { $in: ['__none__'] };
            }
        }

        // كاش 10 ثوانٍ بنفس نسخة الفواتير — لا بيانات قديمة بعد أي كتابة
        const totalsOrgId = String(getOrganizationId(req.user));
        const { status, fulfillmentType, startDate, endDate } = req.query;
        const totalsCacheKey = `billstotals:${totalsOrgId}:${getVersion("bills")}:${JSON.stringify({ status, q, fulfillmentType, startDate, endDate, menuSectionIds: req.query.menuSectionIds, menuCategoryIds: req.query.menuCategoryIds, menuItemIds: req.query.menuItemIds })}`;
        try {
            const cachedTotals = cache.get(totalsCacheKey);
            if (cachedTotals && !q) return res.json(cachedTotals);
        } catch {}

        // نفس حقول وضع القائمة (الأصناف للخصومات + الجلسات للحساب الحي)
        const bills = await Bill.find(query)
            .select('billNumber table status total remaining paid subtotal discount discountPercentage tax billType fulfillmentType deliveryInfo customerName customerPhone sessions orders createdAt updatedAt')
            .populate({
                path: "sessions",
                select: "_id deviceName deviceNumber deviceType status startTime endTime controllers controllersHistory totalCost finalCost deviceId",
                populate: {
                    path: "deviceId",
                    select: "type hourlyRate playstationRates",
                },
            })
            .populate({
                path: "orders",
                select: "_id orderNumber status totalAmount finalAmount fixedDiscount discount fulfillmentType createdAt items",
            })
            .lean();

        await applyBillsLiveTotals(bills, unpaidStatuses);

        // نفس صيغة sumBills في الواجهة حرفيًا
        let before = 0, disc = 0, tot = 0, paid = 0, rem = 0;
        for (const b of bills) {
            const fd = (b.orders || []).reduce(
                (s, o) => s + (Number(o?.fixedDiscount?.amount) || 0) + (Number(o?.discount) || 0), 0);
            const all = fd + (Number(b.discount) || 0);
            before += (Number(b.total) || 0) + all;
            disc += all;
            tot += Number(b.total) || 0;
            paid += Number(b.paid) || 0;
            rem += Number(b.remaining) || 0;
        }
        const payload = { success: true, totals: { before, disc, tot, paid, rem }, count: bills.length };
        try { cache.set(totalsCacheKey, payload, 10); } catch {}
        return res.json(payload);
    } catch (error) {
        Logger.error("خطأ في إجماليات الفواتير", { error: error.message });
        res.status(500).json({
            success: false,
            message: "خطأ في إجماليات الفواتير",
            error: error.message,
        });
    }
};

// @desc    Get single bill
// @route   GET /api/billing/:id
// @access  Public (for QR code access)
export const getPublicBill = async (req, res) => {
    try {
        if (!req.params.id || !mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({
                success: false,
                message: "معرف الفاتورة غير صحيح",
            });
        }

        const bill = await Bill.findOne({ _id: req.params.id })
            .populate({
                path: "orders",
                populate: {
                    path: "items.menuItem",
                    select: "name arabicName price",
                },
            })
            .populate("organization", "name")
            .populate("table", "number name");

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        const safeItems = [];
        if (bill.orders && bill.orders.length > 0) {
            for (const order of bill.orders) {
                if (order.items && order.items.length > 0) {
                    for (const item of order.items) {
                        safeItems.push({
                            name: item.menuItem?.name || item.menuItem?.arabicName || "Item",
                            quantity: item.quantity || 1,
                            price: item.price || item.menuItem?.price || 0,
                        });
                    }
                }
            }
        }

        return res.json({
            success: true,
            data: {
                billNumber: bill.billNumber,
                items: safeItems,
                subtotal: bill.subtotal,
                discount: bill.discount,
                total: bill.total,
                status: bill.status,
                tableName: bill.table?.name || null,
                tableNumber: bill.table?.number || null,
                organizationName: bill.organization?.name || null,
                createdAt: bill.createdAt,
            },
        });
    } catch (error) {
        Logger.error("Error in getPublicBill:", error);
        return res.status(500).json({
            success: false,
            message: "حدث خطأ أثناء جلب الفاتورة",
        });
    }
};

export const getBill = async (req, res) => {
    try {
        // تحقق من صحة معرف الفاتورة أولاً
        if (!req.params.id || !mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({
                success: false,
                message: "معرف الفاتورة غير صحيح",
            });
        }

        // تحقق من وجود المستخدم والمنشأة للمسار المحمي
        if (!req.user || !getOrganizationId(req.user)) {
            return res.status(401).json({
                success: false,
                message:
                    "المستخدم غير مصرح أو لا يوجد منشأة مرتبطة به. يرجى إعادة تسجيل الدخول.",
            });
        }
        const orgIdForCache = getOrganizationId(req.user);
        const billCacheKey = `bill:${String(orgIdForCache)}:${String(req.params.id)}`;
        // 10s TTL cache for getBill — invalidate on any bill mutation
        if (!req.query.upgrade) {
            const cachedBill = cache.get(billCacheKey);
            if (cachedBill) {
                return res.json({ success: true, data: cachedBill });
            }
        }

        // Background upgrade only if explicitly requested via ?upgrade=1 (non-blocking)
        if (req.query.upgrade === '1') {
            setImmediate(async () => {
                try {
                    const fresh = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) });
                    if (fresh && typeof fresh.upgradeItemPaymentsToNewFormat === 'function') {
                        const r = await fresh.upgradeItemPaymentsToNewFormat();
                        if (r?.upgraded) {
                            await fresh.save();
                            Logger.info(`🔄 [Background Upgrade] Bill ${fresh.billNumber} upgraded`);
                        }
                    }
                } catch (e) {
                    Logger.warn('Background upgrade failed', e);
                }
            });
        }

        // READ-ONLY fetch with lean() and minimal populate - no writes
        const bill = await Bill.findOne({
            _id: req.params.id,
            ...organizationFilter(req.user),
        })
            .populate({
                path: "orders",
                populate: [
                    {
                        path: "items.menuItem",
                        select: "name arabicName preparationTime price",
                    },
                    {
                        path: "createdBy",
                        select: "name",
                    },
                ],
            })
            .populate({
                path: "sessions",
                select: "deviceName deviceNumber deviceType status startTime endTime controllers controllersHistory discount totalCost finalCost deviceId",
                populate: [
                    {
                        path: "deviceId",
                        select: "type hourlyRate playstationRates",
                    },
                ],
            })
            .populate("organization", "name")
            .populate("table", "number name")
            .populate("createdBy", "name")
            .populate("updatedBy", "name")
            .lean();
        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة أو غير مصرح لك بالوصول إليها",
            });
        }

        // ── حساب حي للفاتورة التي بها جلسات نشطة (بدون حفظ) ── READ-ONLY liveCost
        try {
            const hasActive = bill.sessions && bill.sessions.some((s) => s.status === 'active');
            if (hasActive) {
                const now = new Date();
                let liveSessionsTotal = 0;
                for (const s of bill.sessions) {
                    if (s.status !== 'active') {
                        liveSessionsTotal += Number(s.finalCost) || Number(s.totalCost) || 0;
                    } else {
                        const device = s.deviceId;
                        const getRate = (controllers) => {
                            if (device && device.type === 'playstation' && device.playstationRates) {
                                return device.playstationRates[String(controllers)] || 0;
                            } else if (device && device.type === 'computer') {
                                return device.hourlyRate || 0;
                            }
                            return 0;
                        };

                        let total = 0;
                        if (!s.controllersHistory || s.controllersHistory.length === 0) {
                            const startMs = s.startTime ? new Date(s.startTime).getTime() : 0;
                            if (startMs) {
                                const durMin = Math.max(0, (now.getTime() - startMs) / 60000);
                                const rate = getRate(s.controllers || 1);
                                total = (durMin * rate) / 60;
                                // مطابقة calculateCost (فرع no-history): ceil إذا كان كسر الساعات >= 0.5
                                const hours = durMin / 60;
                                const fracPart = hours - Math.floor(hours);
                                liveSessionsTotal += fracPart >= 0.5 ? Math.ceil(total) : Math.round(total);
                            }
                        } else {
                            for (const period of s.controllersHistory) {
                                const pEnd = period.to ? new Date(period.to).getTime() : now.getTime();
                                const pStart = period.from ? new Date(period.from).getTime() : 0;
                                if (pStart && pEnd > pStart) {
                                    const durMin = (pEnd - pStart) / 60000;
                                    const rate = getRate(period.controllers || 1);
                                    total += (durMin * rate) / 60;
                                }
                            }
                            // مطابقة calculateCost (فرع history): ceil/round على الساعات المكافئة بنفس المعدل
                            const equivHours = total / (getRate(s.controllers || 1) || 1);
                            const fracPart = equivHours - Math.floor(equivHours);
                            liveSessionsTotal += fracPart >= 0.5 ? Math.ceil(total) : Math.round(total);
                        }
                    }
                }
                const ordersTotal = Array.isArray(bill.orders)
                    ? bill.orders.reduce((sum, o) => sum + (Number(o.finalAmount) || Number(o.totalAmount) || 0), 0)
                    : 0;
                let liveSubtotal;
                // رسوم التوصيل متى وُجدت (دليفري أو وثائق قديمة بلا نوع) — التيك أوي مستثنى.
                const liveDeliveryFee = (bill.fulfillmentType !== 'takeaway' ? Number(bill.deliveryInfo?.deliveryFee) || 0 : 0);
                if (liveDeliveryFee > 0) {
                    liveSubtotal = ordersTotal + liveSessionsTotal + liveDeliveryFee;
                } else if (ordersTotal > 0 || (Array.isArray(bill.orders) && bill.orders.length > 0)) {
                    liveSubtotal = ordersTotal + liveSessionsTotal;
                } else {
                    const staleSess = bill.sessions.reduce((sum, s) => sum + (Number(s.totalCost) || Number(s.finalCost) || 0), 0);
                    const ordersPart = Math.max(0, (Number(bill.subtotal) || 0) - staleSess);
                    liveSubtotal = ordersPart + liveSessionsTotal;
                }
                let discountAmt = 0;
                if (bill.discountPercentage && bill.discountPercentage > 0) {
                    discountAmt = percentAmount(liveSubtotal, bill.discountPercentage);
                } else {
                    discountAmt = Number(bill.discount) || 0;
                }
                const liveTotal = r2(Math.max(0, liveSubtotal + (Number(bill.tax) || 0) - discountAmt));
                const liveRemaining = r2(Math.max(0, liveTotal - (Number(bill.paid) || 0)));
                bill.subtotal = r2(liveSubtotal);
                bill.total = liveTotal;
                bill.remaining = liveRemaining;
                if (bill.discountPercentage) bill.discount = discountAmt;
            }
        } catch (e) {
            Logger.warn('live calc failed for getBill', e);
        }

        // فواتير التوصيل بلا جلسات نشطة: المجاميع المخزنة قد تسبق إصلاح الرسوم —
        // أعد بناء العرض من الأجزاء + الرسوم (قراءة فقط، بلا حفظ).
        try {
            const hasActiveNow = Array.isArray(bill.sessions) && bill.sessions.some((s) => s.status === 'active');
            const readFee = (bill.fulfillmentType !== 'takeaway' ? Number(bill.deliveryInfo?.deliveryFee) || 0 : 0);
            if (readFee > 0 && !hasActiveNow) {
                const oTotal = Array.isArray(bill.orders)
                    ? bill.orders.reduce((sum, o) => sum + (Number(o.finalAmount) || Number(o.totalAmount) || 0), 0)
                    : 0;
                const sTotal = Array.isArray(bill.sessions)
                    ? bill.sessions.reduce((sum, s) => sum + (Number(s.finalCost) || Number(s.totalCost) || 0), 0)
                    : 0;
                const sub = oTotal + sTotal + readFee;
                let disc = 0;
                if (bill.discountPercentage && bill.discountPercentage > 0) disc = Math.round((sub * bill.discountPercentage) / 100);
                else disc = Number(bill.discount) || 0;
                const tot = Math.max(0, sub + (Number(bill.tax) || 0) - disc);
                bill.subtotal = sub;
                bill.total = tot;
                bill.remaining = Math.max(0, tot - (Number(bill.paid) || 0));
                if (bill.discountPercentage) bill.discount = disc;
            }
        } catch (e) {
            Logger.warn('fee read-heal failed for getBill', e);
        }

        // cache for 10s (fire-and-forget, active bills will be re-calculated on next fetch after TTL)
        try { cache.set(billCacheKey, bill, 10); } catch {}

        return res.json({
            success: true,
            data: bill,
        });
    } catch (error) {
        Logger.error("خطأ في جلب الفاتورة", error);
        res.status(500).json({
            success: false,
            message: "خطأ في جلب الفاتورة",
            error: error.message,
        });
    }
};

// Rebuild totals from the bill's linked orders and sessions.
// This is deliberately admin-only because it changes accounting data.
export const recalculateBillTotals = async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({
                success: false,
                message: "معرف الفاتورة غير صحيح",
            });
        }

        const bill = await Bill.findOne({
            _id: req.params.id,
            ...organizationFilter(req.user),
        });

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        await bill.calculateSubtotal();
        bill.updatedBy = req.user._id;
        await bill.save();
        // فحص صيانة (hover/فتح) — مزامنة بيانات فقط بلا توست ولا صف.
        emitBillUpdated(req, bill, "updated", { silent: true });
        if (bill.table) {
            await updateTableStatusIfNeeded(bill.table, getOrganizationId(req.user), req.io);
        }

        return res.json({
            success: true,
            message: "تم تصحيح إجماليات الفاتورة بنجاح",
            data: {
                billId: bill._id,
                subtotal: bill.subtotal,
                total: bill.total,
                paid: bill.paid,
                remaining: bill.remaining,
                status: bill.status,
            },
        });
    } catch (error) {
        Logger.error("❌ recalculateBillTotals error:", error);
        return res.status(500).json({
            success: false,
            message: "خطأ في تصحيح إجماليات الفاتورة",
            error: error.message,
        });
    }
};

// @desc    Create new bill
// @route   POST /api/bills
// @access  Private
export const createBill = async (req, res) => {
    try {
        const {
            customerName,
            customerPhone,
            orders,
            sessions,
            discount,
            discountPercentage,
            tax,
            notes,
            billType,
            fulfillmentType,
            deliveryInfo,
            dueDate,
        } = req.body;
        const normalizedFulfillmentType = (() => {
            const v = String(fulfillmentType || billType || 'dine_in').trim();
            if (v === 'cafe') return 'dine_in';
            if (['dine_in', 'takeaway', 'delivery'].includes(v)) return v;
            return 'dine_in';
        })();

        // Validate required fields
        if (!req.user || !req.user._id) {
            Logger.error("يجب تسجيل الدخول أولاً", "No user found in request");
            return res.status(401).json({
                success: false,
                message: "يجب تسجيل الدخول أولاً",
            });
        }

        // إنشاء فاتورة بخصم يتطلب صلاحية الخصم اليدوي
        if ((Number(discount) > 0 || Number(discountPercentage) > 0) && !canApplyManualDiscount(req.user)) {
            return discountForbidden(res);
        }

        // Validate sessions if provided
        if (sessions && sessions.length > 0) {
            try {
                const sessionIds = sessions.map(
                    (id) => new mongoose.Types.ObjectId(id)
                );
                const existingSessions = await Session.find({
                    _id: { $in: sessionIds },
                });

                if (existingSessions.length !== sessions.length) {
                    Logger.error(
                        "بعض الجلسات غير موجودة",
                        "Some sessions not found"
                    );
                    return res.status(400).json({
                        success: false,
                        message: "بعض الجلسات غير موجودة",
                    });
                }
            } catch (error) {
                Logger.error(
                    "معرفات الجلسات غير صحيحة",
                    "Invalid session IDs",
                    error
                );
                return res.status(400).json({
                    success: false,
                    message: "معرفات الجلسات غير صحيحة",
                });
            }
        }

        // Get tableNumber from first order if orders are provided
        let tableNumber = req.body.tableNumber || null;
        if (!tableNumber && orders && orders.length > 0) {
            const firstOrder = await Order.findById(orders[0]);
            if (firstOrder && firstOrder.tableNumber) {
                tableNumber = firstOrder.tableNumber;
            }
        }

        // Determine deviceNumber from sessions
        let deviceNumber = 'UNKNOWN';
        if (sessions && sessions.length > 0) {
            // Get deviceNumber from the first session
            const sessionDoc = await Session.findById(sessions[0]).select('deviceNumber deviceId');
            if (sessionDoc && sessionDoc.deviceNumber) {
                deviceNumber = sessionDoc.deviceNumber;
            } else if (sessionDoc && sessionDoc.deviceId) {
                const Device = (await import("../models/Device.js")).default;
                const deviceDoc = await Device.findById(sessionDoc.deviceId).select('number');
                if (deviceDoc && deviceDoc.number) {
                    deviceNumber = deviceDoc.number;
                }
            }
        } else if (orders && orders.length > 0) {
            // If no sessions but there are orders, check if the bill is linked to a table with active session
            const firstOrder = await Order.findById(orders[0]).populate('table').select('table');
            if (firstOrder && firstOrder.table) {
                const Session = (await import("../models/Session.js")).default;
                const activeSession = await Session.findOne({
                    table: firstOrder.table._id,
                    status: 'active',
                    ...organizationFilter(req.user)
                }).select('deviceNumber deviceId');
                if (activeSession && activeSession.deviceNumber) {
                    deviceNumber = activeSession.deviceNumber;
                } else if (activeSession && activeSession.deviceId) {
                    const Device = (await import("../models/Device.js")).default;
                    const deviceDoc = await Device.findById(activeSession.deviceId).select('number');
                    if (deviceDoc && deviceDoc.number) {
                        deviceNumber = deviceDoc.number;
                    }
                }
            }
        }

        // Get instanceId from header (web) or generate (desktop)
        let instanceId = req.headers['x-instance-id'];
        if (!instanceId) {
            instanceId = await getInstanceId();
        }

        let bill;
        for (let attempt = 0; attempt < 10; attempt++) {
            try {
                // لغير الصالة: الاسم والهاتف على مستوى الفاتورة من بيانات التوصيل (للطباعة والبحث)
                const effCustomerName = customerName || (normalizedFulfillmentType !== 'dine_in' ? (deliveryInfo?.customerName || null) : null);
                const effCustomerPhone = customerPhone || (normalizedFulfillmentType !== 'dine_in' ? (deliveryInfo?.phone || null) : null);
                bill = await Bill.create({
                    customerName: effCustomerName,
                    customerPhone: effCustomerPhone,
                    tableNumber: tableNumber,
                    orders: orders || [],
                    sessions: sessions || [],
                    discount: discount || 0,
                    discountPercentage: discountPercentage || 0,
                    tax: tax || 0,
                    notes,
                    billType: billType && ['cafe','playstation','computer'].includes(String(billType)) ? billType : 'cafe',
                    fulfillmentType: normalizedFulfillmentType,
                    deliveryInfo: normalizedFulfillmentType !== 'dine_in' ? {
                        customerName: deliveryInfo?.customerName || customerName || null,
                        phone: deliveryInfo?.phone || customerPhone || null,
                        address: deliveryInfo?.address || null,
                        deliveryFee: Number(deliveryInfo?.deliveryFee) || 0,
                        driver: deliveryInfo?.driver || null,
                        status: 'preparing',
                    } : undefined,
                    dueDate,
                    createdBy: req.user._id,
                    organization: getOrganizationId(req.user),
                    instanceId: instanceId,
                });
                break;
            } catch (billErr) {
                if (billErr.code !== 11000 || attempt === 9) throw billErr;
            }
        }

        // Calculate subtotal from orders and sessions (only if there are orders or sessions)
        if (
            (orders && orders.length > 0) ||
            (sessions && sessions.length > 0)
        ) {
            await bill.calculateSubtotal();
        }

        // Update orders and sessions to reference this bill
        if (orders && orders.length > 0) {
            await Order.updateMany(
                { _id: { $in: orders } },
                { bill: bill._id }
            );
        }

        if (sessions && sessions.length > 0) {
            await Session.updateMany(
                { _id: { $in: sessions } },
                { bill: bill._id }
            );
        }

        // Update table status SYNCHRONOUSLY before response (fix stale status)
        if (bill.table) {
            await updateTableStatusIfNeeded(bill.table, getOrganizationId(req.user), req.io);
        }

        // Fire-and-forget Atlas write
        writeToAtlas('bills', 'upsert', bill.toObject ? bill.toObject() : bill, { _id: bill._id });

        // Prepare minimal response data immediately
        const responseData = {
            _id: bill._id,
            billNumber: bill.billNumber,
            customerName: bill.customerName,
            customerPhone: bill.customerPhone,
            table: bill.table,
            orders: bill.orders,
            sessions: bill.sessions,
            subtotal: bill.subtotal,
            total: bill.total,
            discount: bill.discount,
            tax: bill.tax,
            paid: bill.paid,
            remaining: bill.remaining,
            status: bill.status,
            billType: bill.billType,
            createdBy: bill.createdBy,
            organization: bill.organization,
            createdAt: bill.createdAt,
        };

        // ── Real-time emit (<100ms) — keep DB writes immediate ──
        emitBillUpdated(req, bill, "created");

        // Return response IMMEDIATELY after local save (table status already updated)
        res.status(201).json({
            success: true,
            message: "تم إنشاء الفاتورة بنجاح",
            data: responseData,
        });

        // دليل العملاء الموحد (دليفري): رقم واحد = سجل واحد، آخر كتابة تفوز — خلفية لا تُعطل الرد.
        setImmediate(async () => {
            try {
                const orgId = getOrganizationId(req.user);
                if (normalizedFulfillmentType === 'delivery' && (deliveryInfo?.phone || customerPhone)) {
                    const { upsertDeliveryCustomer } = await import("../utils/deliveryCustomer.js");
                    await upsertDeliveryCustomer({
                        phone: deliveryInfo?.phone || customerPhone,
                        customerName: deliveryInfo?.customerName || customerName,
                        address: deliveryInfo?.address,
                        organization: orgId,
                    });
                }
            } catch {}
        });

        // Background work - only notifications and socket (table status already done)
        setImmediate(async () => {
            try {
                // Notify via Socket.IO
                if (req.io) {
                    req.io.notifyBillUpdate("created", bill, getOrganizationId(req.user));
                }

                // Create notification for new bill
                try {
                    const userLanguage = req.user.preferences?.language || 'ar';
                    const organization = await Organization.findById(getOrganizationId(req.user)).select('currency');
                    const currency = organization?.currency || 'EGP';

                    await NotificationService.createBillingNotification(
                        "created",
                        bill,
                        req.user._id,
                        userLanguage,
                        currency,
                        actorFromReq(req)
                    );
                } catch (notificationError) {
                    Logger.error("Failed to create bill notification:", notificationError);
                }
            } catch (bgError) {
                Logger.error("Background work failed for bill create:", bgError);
            }
        });
    } catch (error) {
        Logger.error("خطأ في إنشاء الفاتورة", error);
        Logger.error("Error stack:", error.stack);
        res.status(500).json({
            success: false,
            message: "خطأ في إنشاء الفاتورة",
            error: error.message,
        });
    }
};

// @desc    Update bill
// @route   PUT /api/bills/:id
// @access  Private
export const updateBill = async (req, res) => {
    try {
        const {
            customerName,
            customerPhone,
            discount,
            discountPercentage,
            tax,
            notes,
            dueDate,
            tableNumber,
            table, // إضافة table (ID)
        } = req.body;

        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) });

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        // تغيير الخصم (مبلغ/نسبة) يتطلب صلاحية الخصم اليدوي
        if ((discountTouched(discount, bill.discount) || discountTouched(discountPercentage, bill.discountPercentage)) && !canApplyManualDiscount(req.user)) {
            return discountForbidden(res);
        }

        // نقل الفاتورة لطاولة يتطلب صلاحية حسب نوعها الحالي (صالة/تيك أوي/دليفري)
        if (table !== undefined) {
            const __oldT = String((bill.table && (bill.table._id || bill.table.id)) || bill.table || '');
            const __newT = String((table && (table._id || table.id)) || table || '');
            if (__newT && __newT !== __oldT) {
                const __ft = String(bill.fulfillmentType || 'dine_in');
                const __need = __ft === 'takeaway' ? 'canMoveBillTakeawayToTable' : __ft === 'delivery' ? 'canMoveBillDeliveryToTable' : 'canMoveBillTableToTable';
                let __canMove = false;
                try {
                    if (req.user && typeof req.user.hasPermission === 'function') __canMove = req.user.hasPermission(__need) === true;
                    else { const __p = (req.user && req.user.permissions) || []; __canMove = __p.includes('all') || __p.includes(__need); }
                } catch { __canMove = false; }
                if (!__canMove) {
                    return res.status(403).json({ success: false, message: 'ليس لديك صلاحية نقل الفاتورة إلى طاولة' });
                }
            }
        }

        // Paid bills CAN be edited: totals/remaining/status are recomputed on
        // save by pre-save hooks (paid→partial if the total grows, stays paid
        // if still fully covered). Only cancelled bills stay locked.
        const __oldCustPhone = (bill.deliveryInfo && bill.deliveryInfo.phone) || bill.customerPhone || "";
        const wasPaid = bill.status === "paid";
        if (wasPaid) {
            Logger.info(`✏️ Editing paid bill ${bill.billNumber} — totals will be recomputed on save`);
        }

        // Update fields if provided
        if (customerName !== undefined) bill.customerName = customerName;
        if (customerPhone !== undefined) bill.customerPhone = customerPhone;
        if (discount !== undefined) bill.discount = discount;
        if (discountPercentage !== undefined)
            bill.discountPercentage = discountPercentage;
        if (tax !== undefined) bill.tax = tax;
        if (notes !== undefined) bill.notes = notes;
        if (dueDate !== undefined) bill.dueDate = dueDate;
        // Fulfillment type change (e.g. delivery/takeaway moved to a table becomes dine_in)
        if (req.body.fulfillmentType !== undefined) {
            const fv = String(req.body.fulfillmentType);
            if (['dine_in', 'takeaway', 'delivery'].includes(fv)) bill.fulfillmentType = fv;
        }
        // Delivery/takeaway info (merged by known keys only)
        if (req.body.deliveryInfo && typeof req.body.deliveryInfo === 'object') {
            if (!bill.deliveryInfo) bill.deliveryInfo = {};
            for (const k of ['customerName', 'phone', 'address', 'deliveryFee', 'driver', 'status', 'outAt', 'deliveredAt']) {
                if (req.body.deliveryInfo[k] !== undefined) bill.deliveryInfo[k] = req.body.deliveryInfo[k];
            }
            if (bill.deliveryInfo.status === 'out_for_delivery' && !bill.deliveryInfo.outAt) bill.deliveryInfo.outAt = new Date();
            if (bill.deliveryInfo.status === 'delivered' && !bill.deliveryInfo.deliveredAt) bill.deliveryInfo.deliveredAt = new Date();
        }
        
        let movedFromTableId = null;
        // إذا تم تغيير الطاولة (باستخدام ID)
        if (table !== undefined) {
            const oldTableId = bill.table ? getId(bill.table) || null : null;
            const newTableId = table ? getId(table) || null : null;
            movedFromTableId = oldTableId !== newTableId ? oldTableId : null;
            
            if (oldTableId !== newTableId && newTableId) {
                Logger.info(`🔄 تغيير الطاولة من ${oldTableId} إلى ${newTableId} للفاتورة ${bill.billNumber}`);
                
                // البحث عن فاتورة موجودة في الطاولة الجديدة (غير مدفوعة بالكامل)
                const existingBillInNewTable = await Bill.findOne({
                    _id: { $ne: bill._id }, // ليست نفس الفاتورة
                    table: newTableId,
                    ...organizationFilter(req.user),
                    status: { $in: ['draft', 'partial', 'overdue'] }
                }).sort({ createdAt: -1 });

                if (existingBillInNewTable) {
                    // Case 1: الطاولة الجديدة تحتوي على فاتورة غير مدفوعة - دمج الفواتير
                    Logger.info(`📋 CASE 1: الطاولة الجديدة تحتوي على فاتورة غير مدفوعة - دمج مع ${existingBillInNewTable.billNumber}`);
                    
                    // حفظ معلومات الفاتورة القديمة قبل الدمج
                    const oldBillId = bill._id;
                    const oldBillNumber = bill.billNumber;
                    const oldBillOrders = [...(bill.orders || [])];
                    const oldBillSessions = [...(bill.sessions || [])];
                    const oldItemPayments = [...(bill.itemPayments || [])];
                    const oldSessionPayments = [...(bill.sessionPayments || [])];
                    const oldPayments = [...(bill.payments || [])];
                    const oldPaymentHistory = [...(bill.paymentHistory || [])];
                    
                    Logger.info(`📊 الفاتورة القديمة تحتوي على:`, {
                        orders: oldBillOrders.length,
                        sessions: oldBillSessions.length,
                        itemPayments: oldItemPayments.length,
                        sessionPayments: oldSessionPayments.length,
                        payments: oldPayments.length,
                        totalPaid: bill.paid || 0
                    });
                    
                    // STEP 1: إضافة الطلبات والجلسات إلى الفاتورة الموجودة في الطاولة الجديدة
                    if (oldBillOrders.length > 0) {
                        // إضافة الطلبات إلى الفاتورة الجديدة
                        existingBillInNewTable.orders.push(...oldBillOrders);
                        
                        // تحديث مرجع الفاتورة والطاولة في الطلبات
                        await Order.updateMany(
                            { _id: { $in: oldBillOrders } },
                            { $set: { table: newTableId, bill: existingBillInNewTable._id } }
                        );
                        Logger.info(`✅ STEP 1a: تم إضافة ${oldBillOrders.length} طلب إلى الفاتورة ${existingBillInNewTable.billNumber}`);
                        // توحيد نوع التنفيذ: أي فاتورة على طاولة تصبح dine_in وطلباتها المنقولة تتبعها
                        existingBillInNewTable.fulfillmentType = 'dine_in';
                        await Order.updateMany(
                            { _id: { $in: oldBillOrders } },
                            { $set: { fulfillmentType: 'dine_in' } }
                        );
                    }
                    
                    if (oldBillSessions.length > 0) {
                        // إضافة الجلسات إلى الفاتورة الجديدة
                        existingBillInNewTable.sessions.push(...oldBillSessions);
                        
                        // تحديث مرجع الفاتورة والطاولة في الجلسات
                        await Session.updateMany(
                            { _id: { $in: oldBillSessions } },
                            { $set: { bill: existingBillInNewTable._id, table: newTableId } }
                        );
                        Logger.info(`✅ STEP 1b: تم إضافة ${oldBillSessions.length} جلسة إلى الفاتورة ${existingBillInNewTable.billNumber} والطاولة ${newTableId}`);
                    }
                    
                    // STEP 1.5: دمج الدفعات الجزئية (itemPayments و sessionPayments)
                    Logger.info(`🔄 STEP 1.5: بدء دمج الدفعات الجزئية...`);
                    
                    // دمج itemPayments
                    if (oldItemPayments.length > 0) {
                        Logger.info(`📦 دمج ${oldItemPayments.length} دفعة جزئية للأصناف`);
                        
                        for (const oldItemPayment of oldItemPayments) {
                            // البحث عن دفعة مماثلة في الفاتورة المستهدفة (نفس الصنف والسعر)
                            const existingItemPayment = existingBillInNewTable.itemPayments.find(ip => 
                                ip.itemName === oldItemPayment.itemName && 
                                ip.pricePerUnit === oldItemPayment.pricePerUnit &&
                                ip.orderId.toString() === oldItemPayment.orderId.toString()
                            );
                            
                            if (existingItemPayment) {
                                // دمج مع الدفعة الموجودة
                                Logger.info(`🔗 دمج دفعة الصنف: ${oldItemPayment.itemName} (الكمية: ${oldItemPayment.paidQuantity})`);
                                
                                existingItemPayment.quantity += oldItemPayment.quantity;
                                existingItemPayment.totalPrice += oldItemPayment.totalPrice;
                                existingItemPayment.paidQuantity += (oldItemPayment.paidQuantity || 0);
                                existingItemPayment.paidAmount += (oldItemPayment.paidAmount || 0);
                                existingItemPayment.isPaid = existingItemPayment.paidQuantity >= existingItemPayment.quantity;
                                
                                // دمج تاريخ الدفعات
                                if (oldItemPayment.paymentHistory && oldItemPayment.paymentHistory.length > 0) {
                                    existingItemPayment.paymentHistory.push(...oldItemPayment.paymentHistory);
                                }
                                
                                // تحديث تاريخ آخر دفعة إذا كانت الدفعة القديمة أحدث
                                if (oldItemPayment.paidAt && (!existingItemPayment.paidAt || oldItemPayment.paidAt > existingItemPayment.paidAt)) {
                                    existingItemPayment.paidAt = oldItemPayment.paidAt;
                                    existingItemPayment.paidBy = oldItemPayment.paidBy;
                                }
                            } else {
                                // إضافة دفعة جديدة
                                Logger.info(`➕ إضافة دفعة جديدة للصنف: ${oldItemPayment.itemName}`);
                                existingBillInNewTable.itemPayments.push({
                                    ...oldItemPayment.toObject ? oldItemPayment.toObject() : oldItemPayment
                                });
                            }
                        }
                        
                        Logger.info(`✅ تم دمج جميع دفعات الأصناف`);
                    }
                    
                    // دمج sessionPayments
                    if (oldSessionPayments.length > 0) {
                        Logger.info(`🎮 دمج ${oldSessionPayments.length} دفعة جزئية للجلسات`);
                        
                        for (const oldSessionPayment of oldSessionPayments) {
                            // البحث عن دفعة مماثلة في الفاتورة المستهدفة (نفس الجلسة)
                            const existingSessionPayment = existingBillInNewTable.sessionPayments.find(sp => 
                                sp.sessionId.toString() === oldSessionPayment.sessionId.toString()
                            );
                            
                            if (existingSessionPayment) {
                                // دمج مع الدفعة الموجودة (هذا لا يجب أن يحدث عادة لأن كل جلسة لها معرف فريد)
                                Logger.warn(`⚠️ وجدت دفعة جلسة مكررة للجلسة: ${oldSessionPayment.sessionId}`);
                                
                                existingSessionPayment.paidAmount += (oldSessionPayment.paidAmount || 0);
                                existingSessionPayment.remainingAmount = existingSessionPayment.sessionCost - existingSessionPayment.paidAmount;
                                
                                // دمج تاريخ الدفعات
                                if (oldSessionPayment.payments && oldSessionPayment.payments.length > 0) {
                                    existingSessionPayment.payments.push(...oldSessionPayment.payments);
                                }
                            } else {
                                // إضافة دفعة جديدة
                                Logger.info(`➕ إضافة دفعة جديدة للجلسة: ${oldSessionPayment.sessionId}`);
                                existingBillInNewTable.sessionPayments.push({
                                    ...oldSessionPayment.toObject ? oldSessionPayment.toObject() : oldSessionPayment
                                });
                            }
                        }
                        
                        Logger.info(`✅ تم دمج جميع دفعات الجلسات`);
                    }
                    
                    // دمج الدفعات العامة والتاريخ
                    if (oldPayments.length > 0) {
                        Logger.info(`💰 دمج ${oldPayments.length} دفعة عامة`);
                        existingBillInNewTable.payments.push(...oldPayments);
                        
                        // تحديث المبلغ المدفوع الإجمالي
                        const oldTotalPaid = bill.paid || 0;
                        existingBillInNewTable.paid = (existingBillInNewTable.paid || 0) + oldTotalPaid;
                        
                        Logger.info(`💰 تم تحديث المبلغ المدفوع: ${existingBillInNewTable.paid}`);
                    }
                    
                    if (oldPaymentHistory.length > 0) {
                        Logger.info(`📜 دمج ${oldPaymentHistory.length} سجل دفعة`);
                        existingBillInNewTable.paymentHistory.push(...oldPaymentHistory);
                    }
                    
                    // إضافة ملاحظة عن الدمج
                    const mergeNote = `\n[تم دمج فاتورة ${oldBillNumber} - المبلغ المدفوع: ${bill.paid || 0} جنيه]`;
                    existingBillInNewTable.notes = (existingBillInNewTable.notes || '') + mergeNote;
                    
                    Logger.info(`📝 تمت إضافة ملاحظة الدمج`);
                    
                    // STEP 2: حفظ الفاتورة المدمجة وإعادة حساب المجاميع
                    await existingBillInNewTable.calculateSubtotal();
                    await existingBillInNewTable.save();
                    Logger.info(`✅ STEP 2: تم حفظ الفاتورة المدمجة ${existingBillInNewTable.billNumber}`);
                    
                    // STEP 3: حذف الفاتورة القديمة (التي أصبحت فارغة)
                    // Tombstone FIRST (before delete).
                    try { await createTombstone('bills', oldBillId, getOrganizationId(req.user), req.user._id); } catch (e) {}
                    const { deleteFromBothDatabases } = await import('../utils/deleteHelper.js');
                    await deleteFromBothDatabases(bill, 'bills', `bill ${oldBillNumber}`);
                    Logger.info(`✅ STEP 3: تم حذف الفاتورة القديمة ${oldBillNumber}`);
                    
                    // تحديث حالة الطاولة القديمة
                    if (oldTableId) {
                        await updateTableStatusIfNeeded(oldTableId, getOrganizationId(req.user), req.io);
                    }
                    
                    // إعادة تحميل الفاتورة المدمجة مع البيانات الكاملة
                    const reloadedBill = await Bill.findById(existingBillInNewTable._id)
                        .populate('orders')
                        .populate('sessions')
                        .populate('table')
                        .populate('createdBy', 'name')
                        .populate('updatedBy', 'name');
                    
                    // نقل مدمج: توست وصف واحد (نقل) بدل حذف+تحديث.
                    if (req.io) {
                        try {
                            const TableModel = (await import('../models/Table.js')).default;
                            const oldT = oldTableId ? await TableModel.findById(oldTableId).select('number').lean() : null;
                            const movedDoc = typeof reloadedBill.toObject === 'function' ? reloadedBill.toObject() : { ...reloadedBill };
                            movedDoc.fromTableNumber = oldT?.number ?? null;
                            req.io.notifyBillUpdate("transferred", movedDoc, getOrganizationId(req.user));
                        } catch (e) {
                            req.io.notifyBillUpdate("updated", reloadedBill, getOrganizationId(req.user));
                        }
                    }
                    
                    Logger.info(`✅ تم دمج الفواتير بنجاح - الفاتورة النهائية: ${reloadedBill.billNumber}`);
                    
                    // إرجاع الفاتورة المدمجة
                    return res.json({
                        success: true,
                        message: "تم دمج الفاتورة مع الفاتورة الموجودة في الطاولة الجديدة بنجاح",
                        data: reloadedBill,
                    });
                    
                } else {
                    // Case 2: الطاولة الجديدة لا تحتوي على فاتورة غير مدفوعة - تغيير الطاولة فقط
                    Logger.info(`📋 CASE 2: الطاولة الجديدة فارغة - تغيير طاولة الفاتورة ${bill.billNumber}`);
                    
                    // تحديث طاولة الفاتورة
                    bill.table = newTableId;
                    // توحيد نوع التنفيذ: النقل لطاولة يجعلها dine_in وطلباتها تتبعها
                    bill.fulfillmentType = 'dine_in';
                    await Order.updateMany(
                        { bill: bill._id },
                        { $set: { fulfillmentType: 'dine_in' } }
                    );
                    
                    // تحديث اسم العميل ليكون اسم الطاولة الجديدة
                    const Table = (await import('../models/Table.js')).default;
                    const newTableDoc = await Table.findById(newTableId);
                    if (newTableDoc) {
                        const userLanguage = getUserLanguage(req.user);
                        bill.customerName = getTableName(newTableDoc.number, userLanguage);
                        Logger.info(`✓ تم تحديث اسم العميل إلى: ${bill.customerName}`);
                    }
                    
                    // تحديث جميع الطلبات المرتبطة بهذه الفاتورة
                    if (bill.orders && bill.orders.length > 0) {
                        try {
                            await Order.updateMany(
                                { _id: { $in: bill.orders } },
                                { $set: { table: newTableId } }
                            );
                            Logger.info(`✅ تم تحديث ${bill.orders.length} طلب للطاولة الجديدة`);
                        } catch (orderUpdateError) {
                            Logger.error('خطأ في تحديث الطلبات:', orderUpdateError);
                        }
                    }
                    
                    // تحديث جميع الجلسات المرتبطة بهذه الفاتورة لتشير إلى الطاولة الجديدة
                    if (bill.sessions && bill.sessions.length > 0) {
                        try {
                            await Session.updateMany(
                                { _id: { $in: bill.sessions } },
                                { $set: { table: newTableId } }
                            );
                            Logger.info(`✅ تم تحديث ${bill.sessions.length} جلسة للطاولة الجديدة`);
                        } catch (sessionUpdateError) {
                            Logger.error('خطأ في تحديث الجلسات:', sessionUpdateError);
                        }
                    }
                    
                    Logger.info(`✅ تم تغيير طاولة الفاتورة ${bill.billNumber} إلى الطاولة ${newTableId}`);
                }
            }
        }
        
        // إذا تم تغيير رقم الطاولة (للتوافق مع الكود القديم)
        if (tableNumber !== undefined && bill.tableNumber !== tableNumber) {
            bill.tableNumber = tableNumber;
            
            // تحديث جميع الطلبات المرتبطة بهذه الفاتورة
            if (bill.orders && bill.orders.length > 0) {
                try {
                    const Order = (await import('../models/Order.js')).default;
                    await Order.updateMany(
                        { _id: { $in: bill.orders } },
                        { $set: { tableNumber: tableNumber } }
                    );
                    Logger.info(`✓ تم تحديث ${bill.orders.length} طلب للطاولة ${tableNumber}`);
                } catch (orderUpdateError) {
                    Logger.error('خطأ في تحديث الطلبات:', orderUpdateError);
                }
            }
        }

        bill.updatedBy = req.user._id;

        // توحيد نوع التنفيذ لطلبات الفاتورة مع نوعها + إعادة حساب الخصم الثابت
        if (!movedFromTableId && req.body.fulfillmentType !== undefined && bill.fulfillmentType) {
            // جلب إعدادات الخصم الثابت
            let orgFD = null;
            try {
                const orgId = getOrganizationId(req.user);
                const org = await Organization.findById(orgId).select('fixedDiscount').lean();
                if (org?.fixedDiscount?.enabled && org.fixedDiscount.percentage > 0) orgFD = org.fixedDiscount;
            } catch {}

            const sectionKey = bill.fulfillmentType === 'dine_in' ? 'tables'
                : bill.fulfillmentType === 'takeaway' ? 'takeaway' : 'delivery';

            // جلب الطلبات للحساب
            const billOrders = await Order.find({ bill: bill._id }).lean();
            for (const order of billOrders) {
                const updateData = { fulfillmentType: bill.fulfillmentType };
                if (orgFD) {
                    const sectionPct = orgFD.sections?.[sectionKey] || 0;
                    const effectivePct = sectionPct > 0 ? sectionPct : orgFD.percentage;
                    const cap = orgFD.maxCap || 0;
                    let fdAmount = Math.round(((order.subtotal || 0) * effectivePct) / 100);
                    if (cap > 0 && fdAmount > cap) fdAmount = cap;
                    updateData.fixedDiscount = { percentage: effectivePct, amount: fdAmount, maxCap: cap };
                    updateData.finalAmount = (order.subtotal || 0) - fdAmount - (order.discount || 0);
                }
                await Order.updateOne({ _id: order._id }, { $set: updateData });
            }
        }

        // Recalculate totals
        await bill.calculateSubtotal();

        await bill.populate([
            { path: "orders", select: "orderNumber" },
            { path: "sessions", select: "deviceName deviceNumber" },
            { path: "createdBy", select: "name" },
            { path: "updatedBy", select: "name" },
            { path: "table", select: "number name" }
        ]);
        const prevStatus = bill.status;
        const updatedBill = await bill.save();
        emitBillUpdated(req, bill, "updated", movedFromTableId ? { silent: true } : undefined);

        // Recalculate the source only after the bill no longer references it.
        if (movedFromTableId) {
            await updateTableStatusIfNeeded(movedFromTableId, req.user.organization, req.io);
        }
        // Update table status SYNCHRONOUSLY before response (fix stale status)
        // Handle both old and new table cases: updatedBill.table is the new/current table
        if (updatedBill.table) {
            await updateTableStatusIfNeeded(updatedBill.table, getOrganizationId(req.user), req.io);
        }

        // Fire-and-forget Atlas write
        writeToAtlas('bills', 'upsert', updatedBill.toObject ? updatedBill.toObject() : updatedBill, { _id: updatedBill._id });

        emitBillUpdated(req, updatedBill, "updated", movedFromTableId ? { silent: true } : undefined);

        // Prepare minimal response data
        const responseData = {
            _id: updatedBill._id,
            billNumber: updatedBill.billNumber,
            customerName: updatedBill.customerName,
            customerPhone: updatedBill.customerPhone,
            table: updatedBill.table,
            orders: updatedBill.orders,
            sessions: updatedBill.sessions,
            subtotal: updatedBill.subtotal,
            total: updatedBill.total,
            discount: updatedBill.discount,
            tax: updatedBill.tax,
            paid: updatedBill.paid,
            remaining: updatedBill.remaining,
            status: updatedBill.status,
            billType: updatedBill.billType,
            createdBy: updatedBill.createdBy,
            organization: updatedBill.organization,
            createdAt: updatedBill.createdAt,
            updatedAt: updatedBill.updatedAt,
        };

        // زيادة مدفوعة بعد التعديل (خصم فوق مدفوع سابق): تُعرض كمستحق رد — بلا حركة مالية تلقائية
        const overpaidHeader = r2((Number(updatedBill.paid) || 0) - (Number(updatedBill.total) || 0));
        if (overpaidHeader > 0.01) {
            responseData.overpayment = overpaidHeader;
        }

        // Return response IMMEDIATELY (table status already updated)
        res.json({
            success: true,
            message: "تم تحديث الفاتورة بنجاح",
            data: responseData,
        });

        // دليل العملاء الموحد (دليفري): تحديث الاسم/العنوان دائمًا، والعداد
        // يتحرك فقط عند تغير الرقم فعليًا (إنقاص القديم وزيادة الجديد) — خلفية.
        setImmediate(async () => {
            try {
                const eff = updatedBill.fulfillmentType || updatedBill.billType;
                const di = updatedBill.deliveryInfo;
                const ph = di?.phone || updatedBill.customerPhone;
                if (eff === 'delivery' && ph) {
                    const { adjustDeliveryCustomerOnPhoneChange } = await import("../utils/deliveryCustomer.js");
                    await adjustDeliveryCustomerOnPhoneChange({
                        oldPhone: __oldCustPhone,
                        newPhone: ph,
                        customerName: di?.customerName || updatedBill.customerName,
                        address: di?.address,
                        organization: getOrganizationId(req.user),
                    });
                }
            } catch {}
        });

        // Background work - only notifications and socket (table status already done)
        setImmediate(async () => {
            try {
                // Notify via Socket.IO
                if (req.io) {
                    req.io.notifyBillUpdate("updated", updatedBill, getOrganizationId(req.user), movedFromTableId ? { silent: true } : undefined);
                    // نقل بسيط (بلا دمج): توست وصف واحد بدل ثلاث تحديثات.
                    if (movedFromTableId) {
                        try {
                            const TableModel2 = (await import('../models/Table.js')).default;
                            const oldT2 = movedFromTableId ? await TableModel2.findById(movedFromTableId).select('number').lean() : null;
                            const movedDoc = typeof updatedBill.toObject === 'function' ? updatedBill.toObject() : { ...updatedBill };
                            movedDoc.fromTableNumber = oldT2?.number ?? null;
                            req.io.notifyBillUpdate("transferred", movedDoc, getOrganizationId(req.user));
                        } catch {}
                    }
                }

                if (prevStatus !== "paid" && updatedBill.status === "paid") {
                    try {
                        const userLanguage = req.user.preferences?.language || 'ar';
                        const organization = await Organization.findById(getOrganizationId(req.user)).select('currency');
                        const currency = organization?.currency || 'EGP';

                        await NotificationService.createBillingNotification(
                            "paid",
                            updatedBill,
                            req.user._id,
                            userLanguage,
                            currency,
                            actorFromReq(req)
                        );
                    } catch (notificationError) {
                        Logger.error("Failed to create bill paid notification:", notificationError);
                    }
                }
            } catch (bgError) {
                Logger.error("Background work failed for bill update:", bgError);
            }
        });
    } catch (error) {
        Logger.error("خطأ في تحديث الفاتورة", error);
        res.status(500).json({
            success: false,
            message: "خطأ في تحديث الفاتورة",
            error: error.message,
        });
    }
};

// @desc    Add payment to bill
// @route   POST /api/bills/:id/payment
// @access  Private
export const addPayment = async (req, res) => {
    try {
        const {
            method,
            reference,
            paid,
            remaining,
            status,
            paymentAmount,
            amount,
            discountPercentage,
            drawer,
        } = req.body || {};

        const organization = getOrganizationId(req.user);
        const deviceId = req.headers?.["x-instance-id"] || null;
        const requestedAmount = r2(Number(paymentAmount) > 0 ? Number(paymentAmount) : Number(amount) || 0);
        // إشارة نية فقط — لا تُحفظ كما هي، والخادم هو من يقرر الحالة النهائية.
        const settleIntent = status === "paid";
        const idempotencyKey = normalizeIdempotencyKey(req.body?.idempotencyKey) || newIdempotencyKey();

        if (!(requestedAmount > 0)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_AMOUNT",
                message: "مبلغ الدفع يجب أن يكون أكبر من صفر",
            });
        }

        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) });

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        const populateBillForPayment = async () => {
            await bill.populate([
                { path: "table", select: "number name" },
                { path: "orders", populate: { path: "items.menuItem", select: "name price" } },
                { path: "sessions" },
            ]);
        };

        // 1) مفتاح منع التكرار: نفس المفتاح = نفس الطلب (إعادة إرسال شبكة/ضغطة مزدوجة).
        //    لا نطبّق دفعة ثانية أبدًا، ونعيد الفاتورة الحالية كما هي.
        if (idempotencyKey) {
            const already = [
                ...(bill.payments || []),
                ...(bill.paymentHistory || []),
            ].find((p) => p?.idempotencyKey && p.idempotencyKey === idempotencyKey);
            if (already) {
                await populateBillForPayment();
                return res.json({
                    success: true,
                    duplicated: true,
                    code: "DUPLICATE_PAYMENT",
                    message: "تم تسجيل هذه الدفعة بالفعل",
                    data: bill,
                });
            }
        }

        // 2) كشف تعارض بين الأجهزة: حقل paid القادم من العميل "لقطة" فقط.
        //    لا يُحفظ ولا يُصدَّق كمبلغ. بعض الواجهات ترسل paid قبل الدفعة
        //    وبعضها بعدها (paid + المبلغ) — نقبل المطابقة مع الحالتين.
        //    أي تطابق آخر يعني أن العميل يدفع بناءً على نسخة قديمة → 409.
        if (paid !== undefined && paid !== null && paid !== "") {
            const expectedPaid = Number(paid);
            if (Number.isFinite(expectedPaid)) {
                const matchesBefore = moneyEquals(expectedPaid, bill.paid);
                const matchesAfter = moneyEquals(expectedPaid, r2(bill.paid + requestedAmount));
                if (!matchesBefore && !matchesAfter) {
                    return res.status(409).json({
                        success: false,
                        code: "STALE_BILL",
                        message: "تم تعديل الفاتورة على جهاز آخر — أعد تحميلها وحاول مرة أخرى",
                        data: {
                            _id: bill._id,
                            paid: bill.paid,
                            remaining: bill.remaining,
                            status: bill.status,
                        },
                    });
                }
            }
        }

        // 3) حارس الدفعة المكررة للعملاء القدامى (بلا مفتاح idempotency).
        {
            const nowTs = Date.now();
            const dup = (bill.payments || []).some((p) =>
                !p?.idempotencyKey &&
                Number(p.amount) === requestedAmount &&
                String(p.method || "") === String(method || "cash") &&
                (nowTs - new Date(p.timestamp).getTime()) < 30000
            );
            if (dup) {
                return res.status(400).json({
                    success: false,
                    message: "دفعة مكررة — تم تسجيل نفس المبلغ منذ ثوانٍ",
                });
            }
        }

        // 4) تغيير نسبة الخصم عند الدفع يتطلب صلاحية الخصم اليدوي.
        if (discountTouched(discountPercentage, bill.discountPercentage) && !canApplyManualDiscount(req.user)) {
            return discountForbidden(res);
        }
        if (discountPercentage !== undefined) {
            bill.discountPercentage = Math.min(100, Math.max(0, Number(discountPercentage) || 0));
            await bill.calculateSubtotal();
        }
        bill.calculateRemainingAmount();

        // 5) الخادم يحسب المبلغ المسموح (لا تجاوز، لا دفع لفاتورة مسددة،
        //    وسماح بفرق تقريب الكاشير ≤ نصف جنيه كرصيد تقريب غير نقدي).
        const plan = planPayment({ amount: requestedAmount, due: bill.remaining, settleIntent });
        if (!plan.ok) {
            const httpStatus = plan.code === "CONFLICT" || plan.code === "ALREADY_PAID" ? 409 : 400;
            return res.status(httpStatus).json({
                success: false,
                code: plan.code,
                message: plan.message,
                data: {
                    paid: bill.paid,
                    remaining: bill.remaining,
                    status: bill.status,
                },
            });
        }

        const paidBefore = bill.paid;

        if (plan.roundingCredit > 0) {
            bill.roundingCredit = r2((bill.roundingCredit || 0) + plan.roundingCredit);
        }

        bill.addPayment(
            plan.appliedAmount,
            method || "cash",
            req.user._id,
            reference,
            false,
            undefined,
            drawer || "safe",
            { idempotencyKey, type: "full" }
        );
        bill.updatedBy = req.user._id;
        bill.calculateRemainingAmount();

        // الحالة تُشتق على الخادم من الأرقام المحسوبة فقط.
        if (bill.remaining <= 0.01 && bill.paid > 0) bill.status = "paid";
        else if (bill.paid > 0) bill.status = "partial";
        else bill.status = "draft";

        const isSettled = bill.status === "paid";
        await bill.save();
        emitBillUpdated(req, bill, "updated", { silent: true });

        // 6) تسوية الأصناف والجلسات فقط عندما يؤكد الخادم أن الفاتورة سُدّدت بالكامل.
        let settlementUpdated = false;
        if (isSettled && bill.orders && bill.orders.length > 0) {
            const rateMapF1 = await orderRatesForBill(bill);

            if (!bill.itemPayments) bill.itemPayments = [];

            bill.orders.forEach((order) => {
                const oidF1 = String((order && order._id) || order || '');
                const ordRate = rateMapF1.has(oidF1) ? rateMapF1.get(oidF1) : orderDiscountRate(order);
                if (order.items && Array.isArray(order.items)) {
                    order.items.forEach((orderItem, itemIndex) => {
                        const itemId = `${order._id}-${itemIndex}`;
                        const netAmount = r2((Number(orderItem.price) || 0) * (Number(orderItem.quantity) || 0) * (1 - ordRate));

                        const itemPayment = bill.itemPayments.find((ip) => ip.itemId === itemId);

                        if (itemPayment) {
                            itemPayment.paidQuantity = itemPayment.quantity;
                            itemPayment.paidAmount = netAmount;
                            itemPayment.isPaid = true;
                            itemPayment.paidAt = new Date();
                            itemPayment.paidBy = req.user._id;
                            settlementUpdated = true;
                        } else {
                            bill.itemPayments.push({
                                orderId: order._id,
                                itemId,
                                itemName: orderItem.name,
                                quantity: orderItem.quantity,
                                paidQuantity: orderItem.quantity,
                                pricePerUnit: orderItem.price,
                                totalPrice: orderItem.price * orderItem.quantity,
                                paidAmount: netAmount,
                                isPaid: true,
                                paidAt: new Date(),
                                paidBy: req.user._id,
                                paymentMethod: method || 'cash',
                                addons: orderItem.addons || []
                            });
                            settlementUpdated = true;
                        }
                    });
                }
            });
        }

        if (isSettled && bill.sessionPayments && bill.sessionPayments.length > 0) {
            bill.sessionPayments.forEach((sessionPayment) => {
                const sessionRemaining = Number(sessionPayment.remainingAmount) || 0;
                if (sessionRemaining > 0) {
                    if (!sessionPayment.payments) sessionPayment.payments = [];
                    sessionPayment.payments.push({
                        amount: r2(sessionRemaining),
                        method: method || 'cash',
                        paidBy: req.user._id,
                        paidAt: new Date(),
                        reference: reference || null,
                        drawer: drawer || 'safe',
                        // نفس مفتاح الدفعة الأم — تسوية وليست نقدًا جديدًا.
                        idempotencyKey,
                    });
                    sessionPayment.paidAmount = r2((sessionPayment.paidAmount || 0) + sessionRemaining);
                    sessionPayment.remainingAmount = 0;
                    sessionPayment.isPaid = true;
                    settlementUpdated = true;
                }
            });
        }

        // حفظ واحد للتسوية (أصناف و/أو جلسات) — سابقًا كان الحفظ داخل شرط الجلسات فقط
        // فتضيع تسوية الأصناف في الفواتير التي بلا جلسات.
        if (settlementUpdated) {
            await bill.save();
            emitBillUpdated(req, bill, "updated", { silent: true });
        }

        // 7) سجل مالي غير قابل للتعديل (append-only) + تدقيق.
        const ledgerBase = {
            organization,
            bill: bill._id,
            billNumber: bill.billNumber,
            kind: "payment",
            source: "full",
            method: method || "cash",
            drawer: drawer || "safe",
            user: req.user._id,
            userName: req.user.name || null,
            deviceId,
            paidBefore,
            paidAfter: bill.paid,
            remainingAfter: bill.remaining,
            reference: reference || null,
            idempotencyKey,
            meta: {
                requestedAmount,
                appliedAmount: plan.appliedAmount,
                change: plan.change,
                roundingCredit: plan.roundingCredit,
                settleIntent,
            },
        };
        await recordLedgerEntry({ ...ledgerBase, amount: plan.appliedAmount });
        if (plan.roundingCredit > 0) {
            await recordLedgerEntry({
                ...ledgerBase,
                kind: "adjustment",
                source: "system",
                amount: plan.roundingCredit,
                method: "adjustment",
                cashImpact: false,
                reference: null,
                idempotencyKey: `${idempotencyKey}:rounding`,
                meta: { reason: "POS rounding" },
            });
        }

        logAudit({
            action: "payment.received",
            collection: "bills",
            documentId: bill._id,
            documentNumber: bill.billNumber,
            user: req.user,
            organization,
            deviceId,
            details: {
                amount: plan.appliedAmount,
                method: method || "cash",
                drawer: drawer || "safe",
                remaining: bill.remaining,
                status: bill.status,
                idempotencyKey,
            },
        }).catch(() => {});

        // Update table status SYNCHRONOUSLY before response (fix stale status)
        if (bill.table) {
            await updateTableStatusIfNeeded(bill.table, organization, req.io);
        }

        // Populate للاستجابة: الطباعة (فاتورة + تحضير) تحتاج الأصناف كاملة.
        await populateBillForPayment();

        // Real-time notify BEFORE response
        if (req.io) {
            req.io.notifyBillUpdate("payment-received", bill, req.user.organization);
        }

        res.json({
            success: true,
            message: plan.roundingCredit > 0
                ? `تم تسجيل الدفع بنجاح (تسوية تقريب ${plan.roundingCredit} ج.م)`
                : "تم تسجيل الدفع بنجاح",
            data: bill,
            appliedAmount: plan.appliedAmount,
            change: plan.change,
            roundingCredit: plan.roundingCredit,
        });

        // Create notification in background (non-blocking)
        setImmediate(async () => {
            try {
                const userLanguage = req.user.preferences?.language || 'ar';
                const orgDoc = await Organization.findById(organization).select('currency');
                const currency = orgDoc?.currency || 'EGP';

                if (bill.status === "paid") {
                    NotificationService.createBillingNotification(
                        "paid",
                        bill,
                        req.user._id,
                        userLanguage,
                        currency,
                        actorFromReq(req)
                    ).catch(err => Logger.error("Failed to create payment notification:", err));
                } else if (bill.paid > 0) {
                    NotificationService.createBillingNotification(
                        "partial_payment",
                        bill,
                        req.user._id,
                        userLanguage,
                        currency,
                        actorFromReq(req)
                    ).catch(err => Logger.error("Failed to create payment notification:", err));
                }
            } catch (err) {
                Logger.error("Failed to get user/org data for notification:", err);
            }
        });

        // QR في الخلفية — لا يحجب الاستجابة.
        setImmediate(async () => {
            try {
                const protocol = req.get('x-forwarded-proto') || req.protocol || 'http';
                const host = req.get('x-forwarded-host') || req.get('host') || 'localhost:5000';
                let frontendHost = host;
                const isLocalHost = host.startsWith('localhost') || host.startsWith('127.0.0.1');
                if (isLocalHost) {
                    if (host.includes(':5000')) frontendHost = host.replace(':5000', ':3000');
                    else if (host.includes('5000')) frontendHost = host.replace('5000', '3000');
                }
                const baseUrl = process.env.FRONTEND_URL || `${protocol}://${frontendHost}`;
                await bill.generateQRCode(baseUrl, true);
                await Bill.updateOne({ _id: bill._id }, { $set: { qrCode: bill.qrCode, qrCodeUrl: bill.qrCodeUrl } }, { timestamps: false });
            } catch (qrErr) { Logger.warn(`QR background failed for ${bill.billNumber}: ${qrErr.message}`); }
        });
    } catch (error) {
        Logger.error("خطأ في تسجيل الدفع", error);
        res.status(500).json({
            success: false,
            message: "خطأ في تسجيل الدفع",
            error: error.message,
        });
    }
};

// @desc    Add order to bill
// @route   POST /api/bills/:id/orders
// @access  Private
export const addOrderToBill = async (req, res) => {
    try {
        const { orderId } = req.body;

        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) });

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        // NOTE: paid bills accept new orders too — save() recomputes totals/status.
        const order = await Order.findById(orderId);

        if (!order) {
            return res.status(404).json({
                success: false,
                message: "الطلب غير موجود",
            });
        }

        if (order.bill) {
            return res.status(400).json({
                success: false,
                message: "الطلب مرتبط بفاتورة أخرى",
            });
        }

        // Add order to bill
        bill.orders.push(orderId);
        order.bill = bill._id;

        // Update bill tableNumber to match order tableNumber if bill doesn't have one or if order tableNumber is different
        if (
            order.tableNumber &&
            (!bill.tableNumber || bill.tableNumber !== order.tableNumber)
        ) {
            bill.tableNumber = order.tableNumber;
        }

        await Promise.all([bill.save(), order.save()]);

        // Recalculate totals
        await bill.calculateSubtotal();

        await bill.populate(
            ["orders", "sessions", "createdBy"],
            "name"
        );

        res.json({
            success: true,
            message: "تم إضافة الطلب للفاتورة بنجاح",
            data: bill,
        });
    } catch (error) {
        Logger.error("خطأ في إضافة الطلب للفاتورة", error);
        res.status(500).json({
            success: false,
            message: "خطأ في إضافة الطلب للفاتورة",
            error: error.message,
        });
    }
};

// @desc    Remove order from bill
// @route   DELETE /api/bills/:id/orders/:orderId
// @access  Private
export const removeOrderFromBill = async (req, res) => {
    try {
        const { id, orderId } = req.params;

        const bill = await Bill.findOne({ _id: id, ...organizationFilter(req.user) });

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        // NOTE: paid bills accept order removal too — save() recomputes totals/status.
        const order = await Order.findById(orderId);

        if (!order) {
            return res.status(404).json({
                success: false,
                message: "الطلب غير موجود",
            });
        }

        if (order.bill?.toString() !== id) {
            return res.status(400).json({
                success: false,
                message: "الطلب غير مرتبط بهذه الفاتورة",
            });
        }

        // Remove order from bill
        bill.orders = bill.orders.filter((oid) => oid.toString() !== orderId);
        order.bill = undefined;

        await Promise.all([bill.save(), order.save()]);

        // Recalculate bill totals
        await bill.calculateSubtotal();
        await bill.save();
        emitBillUpdated(req, bill);

        // Check if bill is now empty (no orders and no sessions)
        const updatedBill = await Bill.findOne({ _id: id, ...organizationFilter(req.user) });
        if (
            updatedBill &&
            (!updatedBill.orders || updatedBill.orders.length === 0) &&
            (!updatedBill.sessions || updatedBill.sessions.length === 0)
        ) {
            // Delete the bill if it has no orders or sessions from Local and Atlas
            Logger.info(`🗑️ Deleting empty bill ${updatedBill.billNumber} after removing order`);
            const { deleteFromBothDatabases } = await import('../utils/deleteHelper.js');
            const deletedBillId = updatedBill._id;
            const deletedBillTable = updatedBill.table;
            // Tombstone FIRST (before delete).
            try { await createTombstone('bills', deletedBillId, getOrganizationId(req.user), req.user._id); } catch (e) {}
            await deleteFromBothDatabases(updatedBill, 'bills', `bill ${updatedBill.billNumber}`);
            emitBillDeleted(req, deletedBillId, deletedBillTable, { billNumber: updatedBill.billNumber, table: deletedBillTable });
            
            // Update table status if bill had a table
            if (deletedBillTable) {
                await updateTableStatusIfNeeded(deletedBillTable, getOrganizationId(req.user), req.io);
            }
        }

        await bill.populate(
            ["orders", "sessions", "createdBy"],
            "name"
        );

        res.json({
            success: true,
            message: "تم إزالة الطلب من الفاتورة بنجاح",
            data: bill,
        });
    } catch (error) {
        Logger.error("خطأ في إزالة الطلب من الفاتورة", error);
        res.status(500).json({
            success: false,
            message: "خطأ في إزالة الطلب من الفاتورة",
            error: error.message,
        });
    }
};

// @desc    Add session to bill
// @route   POST /api/bills/:id/sessions
// @access  Private
export const addSessionToBill = async (req, res) => {
    try {
        const { sessionId } = req.body;

        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) });

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        if (bill.status === "paid") {
            return res.status(400).json({
                success: false,
                message: "لا يمكن إضافة جلسات لفاتورة مدفوعة",
            });
        }

        const session = await Session.findById(sessionId);

        if (!session) {
            return res.status(404).json({
                success: false,
                message: "الجلسة غير موجودة",
            });
        }

        if (session.status !== "completed") {
            return res.status(400).json({
                success: false,
                message: "لا يمكن إضافة جلسة غير مكتملة للفاتورة",
            });
        }

        // Add session to bill
        bill.sessions.push(sessionId);

        await bill.save();
        emitBillUpdated(req, bill);

        // Recalculate totals
        await bill.calculateSubtotal();

        await bill.populate(["orders", "sessions", "createdBy"], "name");

        res.json({
            success: true,
            message: "تم إضافة الجلسة للفاتورة بنجاح",
            data: bill,
        });
    } catch (error) {
        Logger.error("خطأ في إضافة الجلسة للفاتورة", error);
        res.status(500).json({
            success: false,
            message: "خطأ في إضافة الجلسة للفاتورة",
            error: error.message,
        });
    }
};

// @desc    Get bill by QR code
// @route   GET /api/bills/qr/:billId
// @access  Public
export const getBillByQR = async (req, res) => {
    try {
        const bill = await Bill.findById(req.params.billId)
            .populate("orders")
            .populate("sessions")
            .select("-payments -createdBy -updatedBy");

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }
        if (!["paid", "partial"].includes(bill.status)) {
            return res.status(403).json({
                success: false,
                message:
                    "لا يمكن عرض الفاتورة إلا إذا كانت مدفوعة أو مدفوعة جزئياً.",
            });
        }
        res.json({
            success: true,
            data: bill,
        });
    } catch (error) {
        Logger.error("خطأ في جلب الفاتورة", error);
        res.status(500).json({
            success: false,
            message: "خطأ في جلب الفاتورة",
            error: error.message,
        });
    }
};

// @desc    Cancel bill
// @route   PUT /api/bills/:id/cancel
// @access  Private
export const cancelBill = async (req, res) => {
    try {
        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) });

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        // تحذير إذا كان هناك مدفوعات جزئية
        if (bill.paid > 0) {
            // لا نمنع الإلغاء، فقط نعطي تحذير
        }

        bill.status = "cancelled";
        bill.updatedBy = req.user._id;
        bill.subtotal = 0;
        bill.total = 0;
        bill.remaining = 0;
        await bill.save();

        // استرداد المخزون لكل الطلبات المرتبطة بالفاتورة — fire-and-forget.
        // لا شيء بعده يقرأ المخزون؛ والفشل مسجل في الـ log.
        setImmediate(async () => {
        try {
            const orderController = await import('./orderController.js');
            const orders = await Order.find({ bill: bill._id });
            for (const order of orders) {
                await orderController.restoreInventoryForOrder(order, req.user._id);
            }
        } catch (inventoryError) {
            Logger.error(`❌ Failed to restore inventory for cancelled bill ${bill.billNumber}: ${inventoryError.message}`);
        }
        });

        // Remove bill reference from orders and sessions
        await Order.updateMany({ bill: bill._id }, { $unset: { bill: 1 } });

        await Session.updateMany({ bill: bill._id }, { $unset: { bill: 1 } });

        // Update table status SYNCHRONOUSLY before response (fix stale status)
        if (bill.table) {
            await updateTableStatusIfNeeded(bill.table, getOrganizationId(req.user), req.io);
        }

        emitBillUpdated(req, bill);

        const message =
            bill.paid > 0
                ? "تم إلغاء الفاتورة بنجاح (تحذير: كانت هناك مدفوعات جزئية)"
                : "تم إلغاء الفاتورة بنجاح";

        res.json({
            success: true,
            message: message,
            data: bill,
        });
    } catch (error) {
        Logger.error("خطأ في إلغاء الفاتورة", error);
        Logger.error("Error stack:", error.stack);
        res.status(500).json({
            success: false,
            message: "خطأ في إلغاء الفاتورة",
            error: error.message,
        });
    }
};

// @desc    Delete bill
// @route   DELETE /api/bills/:id
// @access  Private
export const deleteBill = async (req, res) => {
    try {
        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) }).populate('table');

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        // Store table reference before deletion
        const tableId = bill.table?._id || bill.table;
        const organizationId = bill.organization;
        
        // Store order and session IDs before deletion
        let orderIds = bill.orders || [];
        let sessionIds = bill.sessions || [];

        // Fallback: البحث عن الطلبات والجلسات المرتبطة بالفاتورة مباشرة من قاعدة البيانات
        // في حالة عدم وجودها في bill.orders أو bill.sessions
        if (orderIds.length === 0) {
            const relatedOrders = await Order.find({ bill: bill._id }).select('_id');
            orderIds = relatedOrders.map(o => o._id);
            Logger.info(`📋 Found ${orderIds.length} orders by searching with bill reference`);
        }
        
        if (sessionIds.length === 0) {
            const relatedSessions = await Session.find({ bill: bill._id }).select('_id');
            sessionIds = relatedSessions.map(s => s._id);
            Logger.info(`🎮 Found ${sessionIds.length} sessions by searching with bill reference`);
        }

        Logger.info(`🗑️ Starting bill deletion: ${bill.billNumber}`, {
            billId: bill._id,
            ordersCount: orderIds.length,
            sessionsCount: sessionIds.length,
            orderIds: orderIds,
            sessionIds: sessionIds
        });

        // تعطيل Sync Middleware مؤقتاً لتجنب إعادة المزامنة
        const originalSyncEnabled = syncConfig.enabled;
        
        try {
            // تعطيل المزامنة التلقائية
            syncConfig.enabled = false;
            Logger.info(`🔒 Sync middleware disabled for direct delete operation`);
            
            // الحذف المباشر من Local و Atlas في نفس الوقت
            const localConnection = dualDatabaseManager.getLocalConnection();
            const atlasConnection = dualDatabaseManager.getAtlasConnection();
            const atlasDb = atlasConnection?.db;

            // إيقاف جميع الجلسات النشطة المرتبطة بالفاتورة قبل الحذف
            if (sessionIds.length > 0) {
                Logger.info(`🛑 Checking for active sessions in bill ${bill.billNumber}`);
                
                const activeSessions = await Session.find({ 
                    _id: { $in: sessionIds },
                    status: 'active'
                });
                
                if (activeSessions.length > 0) {
                    Logger.info(`🛑 Found ${activeSessions.length} active sessions - ending them before deletion`);
                    
                    for (const session of activeSessions) {
                        try {
                            // إيقاف الجلسة
                            session.status = 'completed';
                            session.endTime = new Date();
                            
                            // حساب التكلفة النهائية
                            const finalCost = await session.calculateCurrentCost();
                            session.totalCost = finalCost;
                            session.finalCost = finalCost - (session.discount || 0);
                            
                            session.updatedBy = req.user._id;
                            await session.save();
                            
                            // تحديث حالة الجهاز إلى متاح
                            if (session.deviceId) {
                                await Device.findOneAndUpdate(
                                    { _id: session.deviceId },
                                    { status: 'available' }
                                );
                                Logger.info(`✓ Device ${session.deviceName || session.deviceNumber} status updated to available`);
                            }
                            
                            Logger.info(`✓ Ended active session ${session._id} (Device: ${session.deviceName || session.deviceNumber})`);
                        } catch (sessionError) {
                            Logger.error(`❌ Failed to end session ${session._id}:`, sessionError);
                            // نستمر في الحذف حتى لو فشل إيقاف الجلسة
                        }
                    }
                    
                    Logger.info(`✅ All active sessions ended successfully`);
                }
            }
            
            // Delete all orders associated with this bill (cascade delete)
            if (orderIds.length > 0) {
                Logger.info(`🗑️ Deleting ${orderIds.length} orders associated with bill ${bill.billNumber}`);
                
                // استيراد دالة استرداد المخزون
                const orderController = await import('./orderController.js');
                
                // استرداد المخزون لكل طلب قبل الحذف — fire-and-forget
                // (background): الحذف بعده لا يقرأ المخزون، والفشل مسجل.
                setImmediate(async () => {
                for (const orderId of orderIds) {
                    try {
                        const order = await Order.findById(orderId);
                        if (order) {
                            await orderController.restoreInventoryForOrder(order, req.user._id);
                            Logger.info(`✓ تم استرداد المخزون للطلب ${order.orderNumber}`);
                        }
                    } catch (inventoryError) {
                        Logger.error(`خطأ في استرداد المخزون للطلب ${orderId}:`, inventoryError);
                        // نستمر في الحذف حتى لو فشل استرداد المخزون
                    }
                }
                });
                
                // Tombstones FIRST for all orders (before any delete): a crash
                // after this point still converges to deleted via polling.
                try { await createTombstones('orders', orderIds, organizationId, req.user._id); } catch (e) {}

                // حذف من Local
                const deleteResult = await Order.deleteMany({ _id: { $in: orderIds } });
                Logger.info(`✓ Deleted ${deleteResult.deletedCount} orders from Local MongoDB`);

                // بث لحظي لحذف الطلبات — صامت (بلا صفوف إشعار/توست: صف الفاتورة يكفي)
                // بدونه تفضل الطلبات ظاهرة في الطاولات/المطبخ حتى إعادة الجلب التالية
                try {
                    if (req.io && typeof req.io.notifyOrderUpdate === 'function' && orderIds.length > 0) {
                        const orgIdForEmit = getOrganizationId(req.user);
                        for (const oid of orderIds) {
                            try { req.io.notifyOrderUpdate('deleted', { _id: oid }, orgIdForEmit, { silent: true }); } catch {}
                        }
                    }
                } catch {}
                
                // حذف من Atlas مباشرة (non-blocking)
                if (atlasDb) {
                    const atlasOrdersCollection = atlasDb.collection('orders');
                    atlasOrdersCollection.deleteMany({ 
                        _id: { $in: orderIds } 
                    }).catch(async (atlasError) => {
                        Logger.error(`❌ Failed to delete orders from Atlas: ${atlasError.message}`);
                        // Enqueue each order delete for retry
                        try {
                            const { default: syncQueueManager } = await import('../services/sync/syncQueueManager.js');
                            for (const id of orderIds) {
                                syncQueueManager.enqueue({
                                    type: "delete",
                                    collection: "orders",
                                    filter: { _id: id },
                                    origin: "local",
                                    instanceId: "delete-retry",
                                    timestamp: new Date(),
                                });
                            }
                        } catch (e) {}
                    });
                } else {
                    Logger.warn(`⚠️ Atlas not available - enqueueing orders deletes for retry`);
                    try {
                        const { default: syncQueueManager } = await import('../services/sync/syncQueueManager.js');
                        for (const id of orderIds) {
                            syncQueueManager.enqueue({
                                type: "delete",
                                collection: "orders",
                                filter: { _id: id },
                                origin: "local",
                                instanceId: "delete-retry",
                                timestamp: new Date(),
                            });
                        }
                    } catch (e) {}
                }
            } else {
                Logger.info(`ℹ️ No orders to delete for bill ${bill.billNumber}`);
            }

            // Delete all sessions associated with this bill (cascade delete)
            if (sessionIds.length > 0) {
                Logger.info(`🗑️ Deleting ${sessionIds.length} sessions associated with bill ${bill.billNumber}`);
                
                // Tombstones FIRST for all sessions (before any delete).
                try { await createTombstones('sessions', sessionIds, organizationId, req.user._id); } catch (e) {}

                // حذف من Local
                const sessionDeleteResult = await Session.deleteMany({ _id: { $in: sessionIds } });
                Logger.info(`✓ Deleted ${sessionDeleteResult.deletedCount} sessions from Local MongoDB`);
                
                // حذف من Atlas مباشرة (non-blocking)
                if (atlasDb) {
                    const atlasSessionsCollection = atlasDb.collection('sessions');
                    atlasSessionsCollection.deleteMany({ 
                        _id: { $in: sessionIds } 
                    }).catch(async (atlasError) => {
                        Logger.error(`❌ Failed to delete sessions from Atlas: ${atlasError.message}`);
                        // Enqueue each session delete for retry
                        try {
                            const { default: syncQueueManager } = await import('../services/sync/syncQueueManager.js');
                            for (const id of sessionIds) {
                                syncQueueManager.enqueue({
                                    type: "delete",
                                    collection: "sessions",
                                    filter: { _id: id },
                                    origin: "local",
                                    instanceId: "delete-retry",
                                    timestamp: new Date(),
                                });
                            }
                        } catch (e) {}
                    });
                } else {
                    Logger.warn(`⚠️ Atlas not available - enqueueing sessions deletes for retry`);
                    try {
                        const { default: syncQueueManager } = await import('../services/sync/syncQueueManager.js');
                        for (const id of sessionIds) {
                            syncQueueManager.enqueue({
                                type: "delete",
                                collection: "sessions",
                                filter: { _id: id },
                                origin: "local",
                                instanceId: "delete-retry",
                                timestamp: new Date(),
                            });
                        }
                    } catch (e) {}
                }
            } else {
                Logger.info(`ℹ️ No sessions to delete for bill ${bill.billNumber}`);
            }

            // Tombstone FIRST for the bill (before delete).
            try { await createTombstone('bills', bill._id, organizationId, req.user._id); } catch (e) {}

            // Delete the bill from Local MongoDB
            await bill.deleteOne();
            Logger.info(`✓ Deleted bill ${bill.billNumber} from Local`);
            
            // Delete the bill from Atlas MongoDB مباشرة (non-blocking)
            if (atlasDb) {
                const atlasBillsCollection = atlasDb.collection('bills');
                atlasBillsCollection.deleteOne({ _id: bill._id }).catch(async (atlasError) => {
                    Logger.warn(`⚠️ Failed to delete bill from Atlas: ${atlasError.message}`);
                    // Enqueue for retry when Atlas comes back
                    try {
                        const { default: syncQueueManager } = await import('../services/sync/syncQueueManager.js');
                        syncQueueManager.enqueue({
                            type: "delete",
                            collection: "bills",
                            filter: { _id: bill._id },
                            origin: "local",
                            instanceId: "delete-retry",
                            timestamp: new Date(),
                        });
                    } catch (e) {}
                });
            } else {
                Logger.warn(`⚠️ Atlas not available - enqueueing bill delete for retry`);
                try {
                    const { default: syncQueueManager } = await import('../services/sync/syncQueueManager.js');
                    syncQueueManager.enqueue({
                        type: "delete",
                        collection: "bills",
                        filter: { _id: bill._id },
                        origin: "local",
                        instanceId: "delete-retry",
                        timestamp: new Date(),
                    });
                } catch (e) {}
            }

            // دليل العملاء (دليفري): حذف الفاتورة يلغي طلبها — إنقاص العداد.
            try {
                const __ph = (bill.deliveryInfo && bill.deliveryInfo.phone) || bill.customerPhone;
                if ((bill.fulfillmentType || bill.billType) === 'delivery' && __ph) {
                    const { decrementDeliveryCustomer } = await import("../utils/deliveryCustomer.js");
                    await decrementDeliveryCustomer({ phone: __ph, organization: organizationId });
                }
            } catch (e) {
                Logger.warn(`⚠️ Failed to decrement delivery customer count: ${e.message}`);
            }

        } finally {
            // إعادة تفعيل المزامنة
            syncConfig.enabled = originalSyncEnabled;
            Logger.info(`🔓 Sync middleware re-enabled`);
        }

        // Update table status based on remaining unpaid bills (Requirement 2.5)
        if (tableId) {
            await updateTableStatusIfNeeded(tableId, organizationId, req.io);
        }

        // Emit bill-deleted event — instant (single notify: emitBillDeleted already notifies)
        if (req.io) {
            emitBillDeleted(req, bill._id, tableId, { billNumber: bill.billNumber, table: tableId });
        }

        // Audit (fire-and-forget)
        import("../utils/auditHelper.js").then((m) => {
            m.logAudit({
                action: "bill.deleted", collection: "bills",
                documentId: bill._id, documentNumber: bill.billNumber,
                user: req.user, organization: organizationId,
                deviceId: req.headers?.["x-instance-id"] || null,
                details: { orders: orderIds.length, sessions: sessionIds.length, total: bill.total },
            }).catch(() => {});
        }).catch(() => {});

        res.json({
            success: true,
            message: "تم حذف الفاتورة بنجاح",
        });
    } catch (error) {
        Logger.error("خطأ في حذف الفاتورة", error);
        Logger.error("Error stack:", error.stack);
        res.status(500).json({
            success: false,
            message: "خطأ في حذف الفاتورة",
            error: error.message,
        });
    }
};

// @desc    Add partial payment for specific items (REBUILT)
// @route   POST /api/bills/:id/partial-payment
// @access  Private
export const addPartialPayment = async (req, res) => {
    try {
        const { items, paymentMethod, drawer = "safe" } = req.body;
        const paymentKey = requestPaymentKey(req);

        Logger.info(`🔄 [addPartialPayment] Processing partial payment for bill: ${req.params.id}`, {
            itemsCount: items?.length,
            paymentMethod,
            items: items
        });

        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) }).populate("orders");

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        // نفس مفتاح الدفع = إعادة إرسال لنفس الطلب — لا تُسجَّل مرة ثانية.
        if (findPaymentByKey(bill, paymentKey)) {
            await bill.populate(["orders", "sessions", "createdBy", "itemPayments.paidBy", "payments.user"]);
            return res.json({
                success: true,
                duplicated: true,
                message: "تم تسجيل هذه الدفعة بالفعل",
                data: bill,
            });
        }

        // Validate items
        if (!items || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({
                success: false,
                message: "يجب تحديد العناصر المطلوب دفعها",
            });
        }

        // تأكد من وجود itemPayments وإنشاء المفقودة فقط
        if (!bill.itemPayments) {
            bill.itemPayments = [];
        }

        // إنشاء itemPayments للعناصر المفقودة فقط (بدلاً من إعادة إنشاء الكل)
        if (bill.orders && bill.orders.length > 0) {
            bill.orders.forEach((order) => {
                if (order.items && order.items.length > 0) {
                    order.items.forEach((item, index) => {
                        const itemId = `${order._id}-${index}`;
                        
                        // تحقق من وجود itemPayment لهذا العنصر
                        const existingPayment = bill.itemPayments.find(ip => ip.itemId === itemId);
                        
                        if (!existingPayment) {
                            // إنشاء itemPayment فقط للعناصر المفقودة
                            Logger.info(`🔧 [addPartialPayment] Creating missing itemPayment for: ${itemId} (${item.name})`);
                            
                            bill.itemPayments.push({
                                orderId: order._id,
                                itemId: itemId,
                                itemName: item.name,
                                quantity: item.quantity,
                                paidQuantity: 0, // العناصر الجديدة تبدأ غير مدفوعة
                                pricePerUnit: item.price,
                                totalPrice: item.price * item.quantity,
                                paidAmount: 0,
                                isPaid: false,
                                addons: item.addons || [],
                                paymentHistory: [],
                            });
                        } else {
                            // تحديث الكمية إذا تغيرت (في حالة تعديل الطلب)
                            if (existingPayment.quantity !== item.quantity) {
                                Logger.info(`🔄 [addPartialPayment] Updating quantity for: ${itemId} from ${existingPayment.quantity} to ${item.quantity}`);
                                existingPayment.quantity = item.quantity;
                                existingPayment.totalPrice = item.price * item.quantity;
                                
                                // إذا كانت الكمية الجديدة أقل من المدفوعة، اضبط المدفوعة (صافي بعد الخصم)
                                if (existingPayment.paidQuantity > item.quantity) {
                                    Logger.warn(`⚠️ [addPartialPayment] Adjusting paidQuantity for: ${itemId} from ${existingPayment.paidQuantity} to ${item.quantity}`);
                                    existingPayment.paidQuantity = item.quantity;
                                    existingPayment.paidAmount = r2(item.price * item.quantity * (1 - orderDiscountRate(order)));
                                    existingPayment.isPaid = true;
                                }
                            }
                        }
                    });
                }
            });
        }

        let totalPaymentAmount = 0;
        const processedItems = [];

        // معالجة كل عنصر للدفع
        for (const paymentItem of items) {
            Logger.info(`🔍 [addPartialPayment] Processing payment item:`, paymentItem);

            // التحقق من صحة البيانات
            if (!paymentItem.quantity || paymentItem.quantity <= 0) {
                Logger.error(`❌ [addPartialPayment] Invalid quantity:`, paymentItem);
                continue;
            }

            // الاعتماد على itemId فقط
            if (!paymentItem.itemId) {
                Logger.error(`❌ [addPartialPayment] Missing itemId:`, paymentItem);
                continue;
            }

            // البحث عن الصنف بالـ itemId مباشرة
            const targetItem = bill.itemPayments.find(ip => ip.itemId === paymentItem.itemId);
            
            if (!targetItem) {
                Logger.error(`❌ [addPartialPayment] ItemPayment not found for itemId: ${paymentItem.itemId}`);
                return res.status(400).json({
                    success: false,
                    message: `الصنف بمعرف "${paymentItem.itemId}" غير موجود في الفاتورة`
                });
            }

            Logger.info(`🔍 [addPartialPayment] Processing: ${targetItem.itemName} (ID: ${paymentItem.itemId}), quantity: ${paymentItem.quantity}`);

            // حساب الكمية المتبقية للصنف المحدد
            const remainingQuantity = (targetItem.quantity || 0) - (targetItem.paidQuantity || 0);

            if (remainingQuantity <= 0) {
                Logger.error(`❌ [addPartialPayment] Item already fully paid: ${targetItem.itemName}`);
                return res.status(400).json({
                    success: false,
                    message: `الصنف "${targetItem.itemName}" مدفوع بالكامل بالفعل`
                });
            }

            // التحقق من أن الكمية المطلوبة لا تتجاوز المتبقية
            if (paymentItem.quantity > remainingQuantity) {
                return res.status(400).json({
                    success: false,
                    message: `الكمية المطلوبة (${paymentItem.quantity}) أكبر من الكمية المتبقية (${remainingQuantity}) للصنف "${targetItem.itemName}"`
                });
            }

            // تحديث الدفع للصنف المحدد — بالسعر الفعال بعد خصم الطلب (تناسبي)
            let effRateLegacy = 0;
            try {
                const ordLegacy = (bill.orders || []).find((o) => String(o._id || o.id) === String(targetItem.orderId));
                effRateLegacy = orderDiscountRate(ordLegacy);
            } catch {}
            const paymentAmount = r2(targetItem.pricePerUnit * paymentItem.quantity * (1 - effRateLegacy));

            targetItem.paidQuantity = (targetItem.paidQuantity || 0) + paymentItem.quantity;
            targetItem.paidAmount = r2((targetItem.paidAmount || 0) + paymentAmount);
            targetItem.isPaid = targetItem.paidQuantity >= targetItem.quantity;
            targetItem.paidAt = new Date();
            targetItem.paidBy = req.user._id;

            // إضافة سجل الدفع
            if (!targetItem.paymentHistory) {
                targetItem.paymentHistory = [];
            }
            targetItem.paymentHistory.push({
                quantity: paymentItem.quantity,
                amount: paymentAmount,
                paidAt: new Date(),
                paidBy: req.user._id,
                method: paymentMethod || "cash",
                drawer: drawer || "safe",
                idempotencyKey: paymentKey,
            });

            totalPaymentAmount += paymentAmount;

            Logger.info(`✅ [addPartialPayment] Paid ${paymentItem.quantity} from item ${targetItem.itemId}`, {
                itemName: targetItem.itemName,
                newPaidQuantity: targetItem.paidQuantity,
                totalQuantity: targetItem.quantity,
                paymentAmount: paymentAmount
            });

            // إضافة العنصر المعالج إلى القائمة
            processedItems.push({
                itemName: targetItem.itemName,
                quantity: paymentItem.quantity,
                price: targetItem.pricePerUnit,
                amount: paymentAmount
            });
        }

        if (totalPaymentAmount === 0) {
            return res.status(400).json({
                success: false,
                message: "لم يتم معالجة أي عناصر للدفع",
            });
        }

        // سقف صارم: إجمالي الدفعة (الصافي) لا يتجاوز المتبقي — يمنع التحصيل الزائد
        totalPaymentAmount = r2(totalPaymentAmount);
        if (totalPaymentAmount - (Number(bill.remaining) || 0) > 0.05) {
            return res.status(400).json({
                success: false,
                message: `إجمالي الدفعة (${totalPaymentAmount}) يتجاوز المتبقي (${Number(bill.remaining) || 0}) — راجع الكميات`,
            });
        }

        Logger.info(`💰 [addPartialPayment] Payment processed successfully:`, {
            totalPaymentAmount,
            processedItemsCount: processedItems.length,
            processedItems
        });

        // سجل موحد على مستوى الفاتورة (مصدر التقارير) — مرة واحدة لكل طلب
        const paidBeforePartial = bill.paid;
        bill.paymentHistory.push({
            amount: totalPaymentAmount,
            method: paymentMethod || "cash",
            paidBy: req.user._id,
            type: "partial-items",
            drawer: drawer || "safe",
            idempotencyKey: paymentKey,
            details: { paidItems: processedItems, paidSessions: [] },
        });

        // حفظ الفاتورة
        await bill.save();
        emitBillUpdated(req, bill, "updated", { silent: true });

        // سجل مالي غير قابل للتعديل (append-only) — تدقيق فقط.
        await recordLedgerEntry({
            organization: getOrganizationId(req.user),
            bill: bill._id,
            billNumber: bill.billNumber || null,
            kind: "payment",
            source: "items",
            amount: totalPaymentAmount,
            method: paymentMethod || "cash",
            drawer: drawer || "safe",
            user: req.user._id,
            userName: req.user.name || null,
            deviceId: req.headers?.["x-instance-id"] || null,
            paidBefore: paidBeforePartial,
            paidAfter: bill.paid,
            remainingAfter: bill.remaining,
            idempotencyKey: paymentKey,
            meta: { items: processedItems },
        });

        Logger.info(`📊 [addPartialPayment] Bill status after save:`, {
            billId: bill._id,
            status: bill.status,
            paid: bill.paid,
            remaining: bill.remaining,
            total: bill.total
        });

        // Update table status SYNCHRONOUSLY before response (fix stale status)
        if (bill.table) {
            await updateTableStatusIfNeeded(bill.table, getOrganizationId(req.user), req.io);
        }

        // Populate للاستجابة
        await bill.populate([
            "orders",
            "sessions", 
            "createdBy",
            "itemPayments.paidBy",
            "payments.user"
        ]);

        // إرسال تحديث Socket.IO before response
        if (req.io) {
            req.io.notifyBillUpdate("partial-payment", bill, req.user.organization);
        }

        // صف إشعار الدفعة الجزئية (مراسل لتوستها) — خلفية غير حاجبة.
        setImmediate(async () => {
            try {
                const userLanguage = req.user.preferences?.language || 'ar';
                const organization = await Organization.findById(getOrganizationId(req.user)).select('currency');
                await NotificationService.createBillingNotification(
                    "partial_payment",
                    bill,
                    req.user._id,
                    userLanguage,
                    organization?.currency || 'EGP',
                    actorFromReq(req)
                );
            } catch {}
        });

        res.json({
            success: true,
            message: `تم دفع ${totalPaymentAmount} جنيه بنجاح`,
            data: bill,
            paymentDetails: {
                amount: totalPaymentAmount,
                items: processedItems,
                method: paymentMethod || "cash"
            }
        });

    } catch (error) {
        Logger.error("خطأ في إضافة الدفع الجزئي", error);
        res.status(500).json({
            success: false,
            message: "خطأ في إضافة الدفع الجزئي",
            error: error.message,
        });
    }
};

// @desc    Redistribute payments after order modifications
// @route   POST /api/bills/:id/redistribute-payments
// @access  Private
export const redistributePayments = async (req, res) => {
    try {
        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) }).populate("orders");

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        Logger.info(`🔄 [redistributePayments] Redistributing payments for bill: ${bill.billNumber}`);

        // Force recalculation by marking orders as modified
        bill.markModified('orders');
        await bill.save();
        emitBillUpdated(req, bill);

        // Populate for response
        await bill.populate([
            "orders",
            "sessions", 
            "createdBy",
            "itemPayments.paidBy",
            "payments.user"
        ]);

        res.json({
            success: true,
            message: "تم إعادة توزيع المدفوعات بنجاح",
            data: bill
        });

    } catch (error) {
        Logger.error("خطأ في إعادة توزيع المدفوعات", error);
        res.status(500).json({
            success: false,
            message: "خطأ في إعادة توزيع المدفوعات",
            error: error.message,
        });
    }
};

// @desc    Clean up orphaned itemPayments for a bill
// @route   POST /api/bills/:id/cleanup-payments
// @access  Private
export const cleanupBillPayments = async (req, res) => {
    try {
        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) }).populate("orders");

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        Logger.info(`🧹 [cleanupBillPayments] Cleaning up payments for bill: ${bill.billNumber}`);

        // تنظيف itemPayments
        const cleanupResult = await bill.cleanupItemPayments();

        // إعادة حساب المجاميع
        await bill.calculateSubtotal();
        
        // حفظ التحديثات
        await bill.save();
        emitBillUpdated(req, bill);

        Logger.info(`✅ [cleanupBillPayments] Cleanup completed:`, {
            billId: bill._id,
            cleaned: cleanupResult.cleaned,
            remaining: cleanupResult.remaining,
            newStatus: bill.status,
            newPaid: bill.paid,
            newRemaining: bill.remaining
        });

        res.json({
            success: true,
            message: `تم تنظيف ${cleanupResult.cleaned} دفعة يتيمة`,
            data: {
                cleaned: cleanupResult.cleaned,
                remaining: cleanupResult.remaining,
                cleanedItems: cleanupResult.cleanedItems,
                bill: {
                    _id: bill._id,
                    billNumber: bill.billNumber,
                    status: bill.status,
                    paid: bill.paid,
                    remaining: bill.remaining,
                    total: bill.total
                }
            }
        });

    } catch (error) {
        Logger.error("خطأ في تنظيف دفعات الفاتورة", error);
        res.status(500).json({
            success: false,
            message: "خطأ في تنظيف دفعات الفاتورة",
            error: error.message,
        });
    }
};

// @desc    Get bill items for partial payment
// @route   GET /api/bills/:id/items
// @access  Private
export const getBillItems = async (req, res) => {
    try {
        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) }).populate("orders");

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        Logger.info(`🔍 [getBillItems] Processing bill: ${bill.billNumber}`, {
            ordersCount: bill.orders?.length || 0,
            itemPaymentsCount: bill.itemPayments?.length || 0
        });

        // تأكد من وجود itemPayments - إذا لم تكن موجودة، قم بتهيئتها
        if (!bill.itemPayments || bill.itemPayments.length === 0) {
            Logger.info(`🔧 [getBillItems] Initializing itemPayments for bill: ${bill.billNumber}`);
            
            // تهيئة itemPayments من الطلبات
            bill.itemPayments = [];
            if (bill.orders && bill.orders.length > 0) {
                bill.orders.forEach((order) => {
                    if (order.items && order.items.length > 0) {
                        order.items.forEach((item, index) => {
                            const itemName = item.name || "Unknown";
                            const price = item.price || 0;
                            const quantity = item.quantity || 1;
                            const addons = item.addons || [];

                            bill.itemPayments.push({
                                orderId: order._id,
                                itemId: `${order._id}-${index}`,
                                itemName,
                                quantity,
                                paidQuantity: 0,
                                pricePerUnit: price,
                                totalPrice: price * quantity,
                                paidAmount: 0,
                                isPaid: false,
                                addons: addons,
                                paymentHistory: [],
                            });
                        });
                    }
                });
                
                // حفظ التحديثات
                await bill.save();
        emitBillUpdated(req, bill);
                Logger.info(`✅ [getBillItems] ItemPayments initialized: ${bill.itemPayments.length} items`);
            }
        }

        const items = [];

        // استخدام itemPayments (النظام الجديد) بدلاً من partialPayments
        if (bill.itemPayments && bill.itemPayments.length > 0) {
            bill.itemPayments.forEach((itemPayment) => {
                const remainingQuantity = (itemPayment.quantity || 0) - (itemPayment.paidQuantity || 0);
                
                Logger.info(`🔍 [getBillItems] Item: ${itemPayment.itemName}`, {
                    totalQuantity: itemPayment.quantity,
                    paidQuantity: itemPayment.paidQuantity,
                    remainingQuantity,
                    price: itemPayment.pricePerUnit
                });

                // إضافة العنصر فقط إذا كان لديه كمية متبقية
                if (remainingQuantity > 0) {
                    items.push({
                        itemId: itemPayment.itemId, // مهم للـ frontend
                        orderId: itemPayment.orderId,
                        itemName: itemPayment.itemName,
                        price: itemPayment.pricePerUnit,
                        quantity: remainingQuantity, // الكمية المتبقية فقط
                        originalQuantity: itemPayment.quantity, // الكمية الأصلية
                        paidQuantity: itemPayment.paidQuantity || 0, // الكمية المدفوعة
                        totalPrice: itemPayment.pricePerUnit * remainingQuantity,
                        addons: itemPayment.addons || [],
                        hasAddons: !!(itemPayment.addons && itemPayment.addons.length > 0)
                    });
                }
            });
        } else {
            // Fallback: إذا لم توجد itemPayments، استخدم الطلبات مباشرة
            Logger.warn(`⚠️ [getBillItems] No itemPayments found, using orders directly`);
            
            if (bill.orders && bill.orders.length > 0) {
                bill.orders.forEach((order) => {
                    if (order.items && order.items.length > 0) {
                        order.items.forEach((item, index) => {
                            items.push({
                                itemId: `${order._id}-${index}`,
                                orderId: order._id,
                                itemName: item.name,
                                price: item.price,
                                quantity: item.quantity,
                                originalQuantity: item.quantity,
                                paidQuantity: 0,
                                totalPrice: item.price * item.quantity,
                                addons: item.addons || [],
                                hasAddons: !!(item.addons && item.addons.length > 0)
                            });
                        });
                    }
                });
            }
        }

        Logger.info(`✅ [getBillItems] Returning ${items.length} items for bill: ${bill.billNumber}`);

        res.json({
            success: true,
            data: items,
            meta: {
                billId: bill._id,
                billNumber: bill.billNumber,
                totalItems: items.length,
                hasItemPayments: !!(bill.itemPayments && bill.itemPayments.length > 0)
            }
        });
    } catch (error) {
        Logger.error("خطأ في جلب عناصر الفاتورة", error);
        res.status(500).json({
            success: false,
            message: "خطأ في جلب عناصر الفاتورة",
            error: error.message,
        });
    }
};

// @desc    Get available bills for session linking
// @route   GET /api/bills/available-for-session?type=playstation
export const getAvailableBillsForSession = async (req, res) => {
    try {
        const { type } = req.query; // playstation أو computer
        if (!type || (type !== "playstation" && type !== "computer")) {
            return res.status(400).json({
                success: false,
                message: "يجب تحديد نوع الجلسة (playstation أو computer)",
            });
        }

        // جلب الفواتير غير المدفوعة أو الملغاة
        const bills = await Bill.find({
            status: { $nin: ["paid", "cancelled"] },
            ...organizationFilter(req.user),
        }).populate("sessions");

        // فلترة الفواتير التي لا تحتوي على جلسة نشطة من نفس النوع
        const availableBills = bills.filter((bill) => {
            const hasActiveSession = bill.sessions.some(
                (session) =>
                    session.deviceType === type && session.status === "active"
            );
            return !hasActiveSession;
        });

        res.json({
            success: true,
            data: availableBills,
        });
    } catch (error) {
        Logger.error("خطأ في جلب الفواتير المتاحة للربط", error);
        res.status(500).json({
            success: false,
            message: "خطأ في جلب الفواتير المتاحة للربط",
            error: error.message,
        });
    }
};

export const getSubscriptionStatus = async (req, res) => {
    // منع تنفيذ الـ function مرتين
    if (res.headersSent) {
        return;
    }
    
    try {
        
        // جلب المستخدم الحالي
        const user = await User.findById(req.user.id);
        
        if (!user || !user.organization) {
            return res.status(401).json({
                status: "expired",
                message: "لا يوجد منشأة مرتبطة بهذا الحساب",
                userRole: "unknown"
            });
        }
        
        
        // جلب أحدث اشتراك للمنشأة
        const subscription = await Subscription.findOne({
            organization: user.organization,
        }).sort({ endDate: -1 });
        
        
        if (!subscription) {
            return res.status(200).json({ 
                status: "expired", 
                message: "لا يوجد اشتراك فعال",
                userRole: user.role,
                subscription: null
            });
        }
        
        const now = new Date();
        const isActive = subscription.status === "active" && subscription.endDate > now;
        
        
        
        const responseData = { 
            status: isActive ? "active" : "expired",
            subscription: {
                plan: subscription.plan,
                startDate: subscription.startDate,
                endDate: subscription.endDate,
                paymentMethod: subscription.paymentMethod
            },
            userRole: user.role
        };
        
        
        res.status(200).json(responseData);
        
    } catch (error) {
        console.error("=== ERROR in getSubscriptionStatus ===");
        console.error("Error message:", error.message);
        console.error("Error stack:", error.stack);
        
        if (!res.headersSent) {
            return res.status(500).json({
                status: "expired",
                message: "خطأ في جلب حالة الاشتراك",
                error: error.message,
                userRole: "unknown",
                subscription: null
            });
        }
    }
};

export const createSubscriptionPayment = async (req, res) => {
    try {
        const { plan } = req.body;
        const user = await User.findById(req.user.id);
        if (!user || !user.organization) {
            return res.status(401).json({
                success: false,
                message: "لا يوجد منشأة مرتبطة بهذا الحساب",
            });
        }
        
        // تحديد السعر والمدة حسب الباقة
        let amount = 0, description = "", duration = 0;
        if (plan === "monthly") {
            amount = 299;
            duration = 30;
            description = "اشتراك شهري في النظام";
        } else if (plan === "yearly") {
            amount = 2999;
            duration = 365;
            description = "اشتراك سنوي في النظام";
        } else {
            return res.status(400).json({ 
                success: false, 
                message: "خطة اشتراك غير صحيحة" 
            });
        }
        
        // وضع التطوير: تفعيل مباشر بدون Fawry
        if (process.env.NODE_ENV === "development") {
            
            // البحث عن اشتراك موجود
            let subscription = await Subscription.findOne({
                organization: user.organization
            }).sort({ createdAt: -1 });
            
            const now = new Date();
            let newEndDate;
            
            if (subscription && subscription.status === 'active') {
                // تجديد اشتراك نشط: إضافة المدة للتاريخ الحالي
                newEndDate = new Date(subscription.endDate);
                newEndDate.setDate(newEndDate.getDate() + duration);
                
                subscription.plan = plan;
                subscription.endDate = newEndDate;
                subscription.paymentMethod = "manual";
                subscription.paymentRef = `dev-test-${Date.now()}`;
                await subscription.save();
            } else {
                // اشتراك جديد أو منتهي: البدء من الآن
                newEndDate = new Date(now);
                newEndDate.setDate(newEndDate.getDate() + duration);
                
                if (subscription) {
                    // تحديث الاشتراك المنتهي
                    subscription.plan = plan;
                    subscription.status = "active";
                    subscription.startDate = now;
                    subscription.endDate = newEndDate;
                    subscription.paymentMethod = "manual";
                    subscription.paymentRef = `dev-test-${Date.now()}`;
                    await subscription.save();
                } else {
                    // إنشاء اشتراك جديد
                    subscription = await Subscription.create({
                        organization: user.organization,
                        plan: plan,
                        status: "active",
                        startDate: now,
                        endDate: newEndDate,
                        paymentMethod: "manual",
                        paymentRef: `dev-test-${Date.now()}`
                    });
                }
            }
            
            // إرسال إشعار للمستخدم — fire-and-forget (background).
            setImmediate(async () => {
            try {
                await sendSubscriptionNotification(
                    user.organization,
                    user._id,
                    `تم ${subscription.createdAt < now ? 'تجديد' : 'تفعيل'} اشتراكك (${plan === 'monthly' ? 'شهري' : 'سنوي'}) بنجاح!`,
                    {
                        en: `Your ${plan === 'monthly' ? 'monthly' : 'yearly'} subscription was ${subscription.createdAt < now ? 'renewed' : 'activated'} successfully!`,
                        fr: `Votre abonnement ${plan === 'monthly' ? 'mensuel' : 'annuel'} a été ${subscription.createdAt < now ? 'renouvelé' : 'activé'} avec succès !`,
                    }
                );
            } catch (e) {
                Logger.error('Failed to send subscription notification:', e);
            }
            });
            
            return res.json({
                success: true,
                message: `تم ${subscription.createdAt < now ? 'تجديد' : 'تفعيل'} الاشتراك بنجاح`,
                subscription: {
                    plan: subscription.plan,
                    startDate: subscription.startDate,
                    endDate: subscription.endDate,
                    status: subscription.status
                },
                developmentMode: true
            });
        }
        
        // وضع الإنتاج: استخدام Fawry
        const orderId = `${user.organization}-${Date.now()}`;
        const returnUrl = `${process.env.FRONTEND_URL || "http://localhost:5173"}/subscription?success=1`;
        
        // إنشاء طلب دفع فوري
        const payment = await createFawryPayment({
            customerEmail: user.email,
            customerName: user.name,
            amount,
            orderId,
            description,
            returnUrl,
        });
        
        res.json({ success: true, payment });
    } catch (error) {
        console.error("Error in createSubscriptionPayment:", error);
        res.status(500).json({
            success: false,
            message: "خطأ في إنشاء طلب الدفع",
            error: error.message,
        });
    }
};

export const fawryWebhook = async (req, res) => {
    try {
        const { merchantRefNumber, paymentStatus, paymentAmount } = req.body;
        const incomingSignature = req.headers["x-fawry-signature"] || req.body.signature;

        if (!merchantRefNumber || !paymentStatus) {
            return res.status(400).json({
                success: false,
                message: "بيانات الطلب غير مكتملة",
            });
        }

        if (!incomingSignature) {
            Logger.warn("Fawry webhook received without signature", {
                merchantRefNumber,
                ip: req.ip,
            });
            return res.status(401).json({
                success: false,
                message: "توقيع Webhook مفقود",
            });
        }

        const expectedSignature = crypto
            .createHash("sha256")
            .update(`${FAWRY_MERCHANT_CODE}${merchantRefNumber}${paymentAmount || ""}${paymentStatus}${FAWRY_SECURE_KEY}`)
            .digest("hex");

        const signatureValid = crypto.timingSafeEqual(
            Buffer.from(expectedSignature, "hex"),
            Buffer.from(incomingSignature, "hex")
        );

        if (!signatureValid) {
            Logger.warn("Fawry webhook signature mismatch", {
                merchantRefNumber,
                ip: req.ip,
            });
            return res.status(401).json({
                success: false,
                message: "توقيع Webhook غير صالح",
            });
        }

        if (paymentStatus !== "PAID") {
            return res.status(200).json({
                success: true,
                message: "تم الاستلام، لكن لم يتم الدفع بعد.",
            });
        }

        const [organizationId] = merchantRefNumber.split("-");

        const subscription = await Subscription.findOne({
            organization: organizationId,
            status: { $ne: "active" },
        }).sort({ endDate: -1 });

        if (!subscription) {
            return res.status(404).json({
                success: false,
                message: "لم يتم العثور على اشتراك لتفعيله",
            });
        }

        const expectedAmount = VALID_SUBSCRIPTION_AMOUNTS[subscription.plan];
        if (!expectedAmount || Number(paymentAmount) !== expectedAmount) {
            Logger.warn("Fawry webhook amount mismatch", {
                merchantRefNumber,
                plan: subscription.plan,
                expectedAmount,
                receivedAmount: paymentAmount,
                ip: req.ip,
            });
            return res.status(400).json({
                success: false,
                message: "مبلغ الدفع غير متطابق",
            });
        }

        subscription.status = "active";
        subscription.paymentRef = merchantRefNumber;
        await subscription.save();

        // إشعار التفعيل — fire-and-forget (background).
        setImmediate(async () => {
        try {
            const organization = subscription.organization;
            const orgOwner = await User.findOne({ organization, role: "owner" });
            if (orgOwner) {
                await sendSubscriptionNotification(
                    organization,
                    orgOwner._id,
                    "تم تفعيل اشتراك منشأتك بنجاح. شكراً لاستخدامك منصتنا!",
                    {
                        en: "Your organization's subscription has been activated successfully. Thank you for using our platform!",
                        fr: "L'abonnement de votre organisation a été activé avec succès. Merci d'utiliser notre plateforme !",
                    }
                );
            }
        } catch (e) {
            Logger.error('Failed to send subscription activation notification:', e);
        }
        });

        res.status(200).json({
            success: true,
            message: "تم تفعيل الاشتراك بنجاح",
        });
    } catch (error) {
        Logger.error("Fawry webhook processing error", { error: error.message });
        res.status(500).json({
            success: false,
            message: "خطأ في معالجة Webhook",
            error: error.message,
        });
    }
};

// @desc    Pay for specific items in a bill with quantities
// @route   POST /api/bills/:id/pay-items
// @access  Private
// Requirements: 1.1, 1.2, 1.3, 4.1, 4.2, 4.3
export const payForItems = async (req, res) => {
    try {
        const { items, paymentMethod = "cash", drawer = "safe" } = req.body;
        const paymentKey = requestPaymentKey(req);

        // Validate items array (Requirement 4.2)
        if (!items || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({
                success: false,
                message: "يجب تحديد الأصناف والكميات المراد دفعها",
            });
        }

        // Validate each item has itemId and quantity (Requirement 4.2)
        for (const item of items) {
            if (!item.itemId) {
                return res.status(400).json({
                    success: false,
                    message: "يجب تحديد معرف الصنف لكل صنف",
                });
            }

            // Validate quantity is provided and is a positive number (Requirement 4.2)
            if (item.quantity === undefined || item.quantity === null) {
                return res.status(400).json({
                    success: false,
                    message: "يجب تحديد الكمية لكل صنف",
                });
            }

            if (typeof item.quantity !== 'number' || item.quantity <= 0) {
                return res.status(400).json({
                    success: false,
                    message: "يجب إدخال كمية صحيحة أكبر من صفر",
                });
            }

            // Validate quantity is not a decimal (must be whole number)
            if (!Number.isInteger(item.quantity)) {
                return res.status(400).json({
                    success: false,
                    message: "يجب أن تكون الكمية رقماً صحيحاً",
                });
            }
        }

        // Find the bill
        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) });

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        // نفس مفتاح الدفع = إعادة إرسال لنفس الطلب — لا تُسجَّل مرة ثانية.
        if (findPaymentByKey(bill, paymentKey)) {
            return res.json({
                success: true,
                duplicated: true,
                message: "تم تسجيل هذه الدفعة بالفعل",
                data: { bill },
            });
        }

        // Check if bill is already paid (Requirement 4.3)
        if (bill.status === "paid") {
            return res.status(400).json({
                success: false,
                message: "لا يمكن دفع أصناف من فاتورة مدفوعة بالكامل",
            });
        }

        // Check if bill is cancelled
        if (bill.status === "cancelled") {
            return res.status(400).json({
                success: false,
                message: "لا يمكن دفع أصناف من فاتورة ملغاة",
            });
        }

        // Validate that all itemIds exist in the bill
        const invalidItems = [];
        for (const item of items) {
            const billItem = bill.itemPayments.find(
                (bi) => sameId(bi._id, item.itemId)
            );
            
            if (!billItem) {
                invalidItems.push(item.itemId);
            }
        }

        if (invalidItems.length > 0) {
            return res.status(404).json({
                success: false,
                message: "بعض الأصناف المحددة غير موجودة في الفاتورة",
                invalidItems: invalidItems,
            });
        }

        // Validate quantities for each item (Requirements 4.1, 4.3)
        for (const item of items) {
            const billItem = bill.itemPayments.find(
                (bi) => sameId(bi._id, item.itemId)
            );

            const remainingQuantity = (billItem.quantity || 0) - (billItem.paidQuantity || 0);

            // Check if item is already fully paid (Requirement 4.3)
            if (remainingQuantity === 0) {
                return res.status(400).json({
                    success: false,
                    message: `الصنف "${billItem.itemName}" مدفوع بالكامل`,
                    itemId: item.itemId,
                    itemName: billItem.itemName,
                });
            }

            // Check if quantity exceeds remaining (Requirement 4.1)
            if (item.quantity > remainingQuantity) {
                return res.status(400).json({
                    success: false,
                    message: `الكمية المطلوبة (${item.quantity}) أكبر من الكمية المتبقية (${remainingQuantity}) للصنف "${billItem.itemName}"`,
                    itemId: item.itemId,
                    itemName: billItem.itemName,
                    requestedQuantity: item.quantity,
                    remainingQuantity: remainingQuantity,
                });
            }
        }

        // Process the payment (Requirements 1.1, 1.2, 1.3)
        try {
            const paidBeforePay = bill.paid;
            // معدلات خصم الطلبات — التحصيل صافي وليس إجمالي (نفس سياسة الدفع المجمّع).
            const itemOrderRates = await orderRatesForBill(bill);
            const result = bill.payForItems(
                items,
                paymentMethod,
                req.user._id,
                drawer,
                paymentKey,
                itemOrderRates
            );
            await bill.save();
            emitBillUpdated(req, bill, "updated", { silent: true });

            // سجل مالي غير قابل للتعديل (append-only) — تدقيق فقط.
            await recordLedgerEntry({
                organization: getOrganizationId(req.user),
                bill: bill._id,
                billNumber: bill.billNumber || null,
                kind: "payment",
                source: "items",
                amount: r2(result.totalAmount),
                method: paymentMethod || "cash",
                drawer: drawer || "safe",
                user: req.user._id,
                userName: req.user.name || null,
                deviceId: req.headers?.["x-instance-id"] || null,
                paidBefore: paidBeforePay,
                paidAfter: bill.paid,
                remainingAfter: bill.remaining,
                idempotencyKey: paymentKey,
                meta: { paidItems: result.paidItems },
            });

            // Update table status based on all unpaid bills
            if (bill.table) {
                await updateTableStatusIfNeeded(bill.table, getOrganizationId(req.user), req.io);
            }

            // Populate bill data for response
            await bill.populate([
                { path: "table", select: "number name section" },
                { path: "orders", select: "orderNumber items status total" },
                {
                    path: "sessions",
                    select: "deviceName deviceNumber status totalCost",
                },
                { path: "createdBy", select: "name" },
                { path: "updatedBy", select: "name" },
                { path: "itemPayments.paidBy", select: "name" },
                { path: "paymentHistory.paidBy", select: "name" },
            ]);

            // Notify via Socket.IO
            if (req.io) {
                req.io.notifyBillUpdate("payment-received", bill, getOrganizationId(req.user));
            }

            // Create notification for item payment
            try {
                // Get user language and organization currency
                const userLanguage = req.user.preferences?.language || 'ar';
                const organization = await Organization.findById(getOrganizationId(req.user)).select('currency');
                const currency = organization?.currency || 'EGP';
                
                await NotificationService.createBillingNotification(
                    bill.status === "paid" ? "paid" : "partial_payment",
                    bill,
                    req.user._id,
                    userLanguage,
                    currency,
                    actorFromReq(req)
                );
            } catch (notificationError) {
                Logger.error(
                    "Failed to create item payment notification:",
                    notificationError
                );
            }

            // Return response with paid quantities (Requirement 1.4)
            res.json({
                success: true,
                message: "تم دفع الأصناف بنجاح",
                data: {
                    bill,
                    paidItems: result.paidItems.map(item => ({
                        itemName: item.itemName,
                        paidQuantity: item.quantity,
                        amount: item.amount,
                        remainingQuantity: item.remainingQuantity,
                    })),
                    totalPaid: result.totalAmount,
                    remaining: bill.remaining,
                    status: bill.status,
                },
            });
        } catch (paymentError) {
            Logger.error("خطأ في معالجة دفع الأصناف", paymentError);
            return res.status(400).json({
                success: false,
                message: paymentError.message || "خطأ في معالجة دفع الأصناف",
            });
        }
    } catch (error) {
        Logger.error("خطأ في دفع الأصناف", error);
        res.status(500).json({
            success: false,
            message: "خطأ في دفع الأصناف",
            error: error.message,
        });
    }
};

// @desc    Pay partial amount for a session
// @route   POST /api/bills/:id/pay-session-partial
// @access  Private
export const paySessionPartial = async (req, res) => {
    try {
        const { sessionId, amount, paymentMethod = "cash", drawer = "safe" } = req.body;
        const paymentKey = requestPaymentKey(req);

        // Validate sessionId and amount
        if (!sessionId) {
            return res.status(400).json({
                success: false,
                message: "يجب تحديد الجلسة",
            });
        }

        if (!amount || amount <= 0) {
            return res.status(400).json({
                success: false,
                message: "يجب إدخال مبلغ صحيح أكبر من صفر",
            });
        }

        // Find the bill
        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) });

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        // نفس مفتاح الدفع = إعادة إرسال لنفس الطلب — لا تُسجَّل مرة ثانية.
        if (findPaymentByKey(bill, paymentKey)) {
            return res.json({
                success: true,
                duplicated: true,
                message: "تم تسجيل هذه الدفعة بالفعل",
                data: { bill },
            });
        }

        // Check if bill is already paid or cancelled
        if (bill.status === "paid") {
            return res.status(400).json({
                success: false,
                message: "لا يمكن دفع جلسة من فاتورة مدفوعة بالكامل",
            });
        }

        if (bill.status === "cancelled") {
            return res.status(400).json({
                success: false,
                message: "لا يمكن دفع جلسة من فاتورة ملغاة",
            });
        }

        // Validate that sessionId exists in the bill
        const sessionPayment = bill.sessionPayments.find(
            (s) => s.sessionId.toString() === sessionId.toString()
        );

        if (!sessionPayment) {
            return res.status(404).json({
                success: false,
                message: "الجلسة غير موجودة في الفاتورة",
            });
        }

        // Validate that amount doesn't exceed remaining balance
        if (amount > sessionPayment.remainingAmount) {
            return res.status(400).json({
                success: false,
                message: `المبلغ (${amount} جنيه) أكبر من المبلغ المتبقي (${sessionPayment.remainingAmount} جنيه)`,
                remainingAmount: sessionPayment.remainingAmount,
            });
        }

        // Process the payment
        try {
            const paidBeforeSession = bill.paid;
            const result = bill.paySessionPartial(
                sessionId,
                amount,
                paymentMethod,
                req.user._id,
                drawer,
                paymentKey
            );
            await bill.save();
            emitBillUpdated(req, bill, "updated", { silent: true });

            // سجل مالي غير قابل للتعديل (append-only) — تدقيق فقط.
            await recordLedgerEntry({
                organization: getOrganizationId(req.user),
                bill: bill._id,
                billNumber: bill.billNumber || null,
                kind: "payment",
                source: "session",
                amount: r2(result.paidAmount),
                method: paymentMethod || "cash",
                drawer: drawer || "safe",
                user: req.user._id,
                userName: req.user.name || null,
                deviceId: req.headers?.["x-instance-id"] || null,
                paidBefore: paidBeforeSession,
                paidAfter: bill.paid,
                remainingAfter: bill.remaining,
                idempotencyKey: paymentKey,
                meta: { sessionId, sessionRemaining: result.remaining },
            });

            // Update table status based on all unpaid bills (Requirement 2.4)
            if (bill.table) {
                await updateTableStatusIfNeeded(bill.table, getOrganizationId(req.user), req.io);
            }

            // Populate bill data for response
            await bill.populate([
                { path: "table", select: "number name section" },
                { path: "orders", select: "orderNumber items status total" },
                {
                    path: "sessions",
                    select: "deviceName deviceNumber status totalCost finalCost",
                },
                { path: "createdBy", select: "name" },
                { path: "updatedBy", select: "name" },
                { path: "sessionPayments.payments.paidBy", select: "name" },
                { path: "paymentHistory.paidBy", select: "name" },
            ]);

            // Notify via Socket.IO (Requirement 8.2)
            if (req.io) {
                req.io.notifyBillUpdate("payment-received", bill, getOrganizationId(req.user));
            }

            // Create notification for session payment
            try {
                // Get user language and organization currency
                const userLanguage = req.user.preferences?.language || 'ar';
                const organization = await Organization.findById(getOrganizationId(req.user)).select('currency');
                const currency = organization?.currency || 'EGP';
                
                await NotificationService.createBillingNotification(
                    bill.status === "paid" ? "paid" : "partial_payment",
                    bill,
                    req.user._id,
                    userLanguage,
                    currency,
                    actorFromReq(req)
                );
            } catch (notificationError) {
                Logger.error(
                    "Failed to create session payment notification:",
                    notificationError
                );
            }

            res.json({
                success: true,
                message: "تم دفع جزء من الجلسة بنجاح",
                data: {
                    bill,
                    sessionId: result.sessionId,
                    paidAmount: result.paidAmount,
                    sessionRemaining: result.remaining,
                    billRemaining: bill.remaining,
                    billStatus: bill.status,
                },
            });
        } catch (paymentError) {
            Logger.error("خطأ في معالجة الدفع الجزئي للجلسة", paymentError);
            return res.status(400).json({
                success: false,
                message: paymentError.message || "خطأ في معالجة الدفع الجزئي للجلسة",
            });
        }
    } catch (error) {
        Logger.error("خطأ في الدفع الجزئي للجلسة", error);
        res.status(500).json({
            success: false,
            message: "خطأ في الدفع الجزئي للجلسة",
            error: error.message,
        });
    }
};

// @desc    Get aggregated bill items with payment information
// @route   GET /api/bills/:id/aggregated-items
// @access  Private
export const getBillAggregatedItems = async (req, res) => {
    try {
        const bill = await Bill.findOne({
            _id: req.params.id,
            ...organizationFilter(req.user),
        }).populate('orders').populate('sessions');

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة أو غير مصرح لك بالوصول إليها",
            });
        }

        // Aggregate items using backend logic
        const aggregatedItems = aggregateItemsWithPayments(
            bill.orders || [],
            bill.itemPayments || [],
            bill.status,
            bill.paid,
            bill.total
        );

        // حصة الخصم لكل سطر (توزيع تناسبي من خصومات طلباته) — للعرض والتحصيل الصافي
        for (const row of aggregatedItems) {
            const share = rowDiscountShare(row, bill.orders || []);
            const gross = r2((Number(row.price) || 0) * (Number(row.totalQuantity) || 0));
            row.discountAmount = Math.min(share, gross);
            row.netTotal = r2(gross - row.discountAmount);
            row.netPrice = (Number(row.totalQuantity) || 0) > 0 ? r2(row.netTotal / row.totalQuantity) : r2(row.price);
        }

        Logger.info(`📊 [getBillAggregatedItems] Aggregated ${aggregatedItems.length} items for bill: ${bill.billNumber}`);

        res.json({
            success: true,
            data: {
                bill: {
                    _id: bill._id,
                    id: bill.id,
                    billNumber: bill.billNumber,
                    status: bill.status,
                    total: bill.total,
                    paid: bill.paid,
                    remaining: bill.remaining,
                },
                aggregatedItems,
                // دفعات الأصناف التفصيلية — لتعديل المدفوعات من نافذة الدفع
                itemPayments: bill.itemPayments || [],
            }
        });

    } catch (error) {
        Logger.error("خطأ في جلب العناصر المجمعة للفاتورة", error);
        res.status(500).json({
            success: false,
            message: "خطأ في جلب العناصر المجمعة للفاتورة",
            error: error.message,
        });
    }
};

// @desc    Process partial payment with backend aggregation
// @route   POST /api/bills/:id/partial-payment-aggregated
// @access  Private
export const addPartialPaymentAggregated = async (req, res) => {
    try {
        const { items, paymentMethod, drawer = "safe" } = req.body;
        const paymentKey = requestPaymentKey(req);

        Logger.info(`🔄 [addPartialPaymentAggregated] Processing aggregated partial payment for bill: ${req.params.id}`, {
            itemsCount: items?.length,
            paymentMethod,
            items: items
        });

        const bill = await Bill.findOne({ _id: req.params.id, ...organizationFilter(req.user) }).populate("orders");

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "الفاتورة غير موجودة",
            });
        }

        // نفس مفتاح الدفع = إعادة إرسال لنفس الطلب — لا تُسجَّل مرة ثانية.
        if (findPaymentByKey(bill, paymentKey)) {
            await bill.populate(["orders", "sessions", "createdBy", "itemPayments.paidBy", "payments.user"]);
            return res.json({
                success: true,
                duplicated: true,
                message: "تم تسجيل هذه الدفعة بالفعل",
                data: bill,
            });
        }

        // Validate items
        if (!items || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({
                success: false,
                message: "يجب تحديد العناصر المطلوب دفعها",
            });
        }

        // Expand aggregated items to individual itemIds using backend logic
        const expandedItems = expandAggregatedItemsForPayment(
            items,
            bill.orders || [],
            bill.itemPayments || []
        );

        Logger.info(`📈 [addPartialPaymentAggregated] Expanded ${items.length} aggregated items to ${expandedItems.length} individual items`);

        if (expandedItems.length === 0) {
            return res.status(400).json({
                success: false,
                message: "لا توجد عناصر صالحة للدفع",
            });
        }

        // تأكد من وجود itemPayments وإنشاء المفقودة فقط
        if (!bill.itemPayments) {
            bill.itemPayments = [];
        }

        // إنشاء itemPayments للعناصر المفقودة فقط (بدلاً من إعادة إنشاء الكل)
        if (bill.orders && bill.orders.length > 0) {
            bill.orders.forEach((order) => {
                if (order.items && order.items.length > 0) {
                    order.items.forEach((item, index) => {
                        const itemId = `${order._id}-${index}`;
                        
                        // تحقق من وجود itemPayment لهذا العنصر
                        const existingPayment = bill.itemPayments.find(ip => ip.itemId === itemId);
                        
                        if (!existingPayment) {
                            // إنشاء itemPayment فقط للعناصر المفقودة
                            Logger.info(`🔧 [addPartialPaymentAggregated] Creating missing itemPayment for: ${itemId} (${item.name})`);
                            
                            bill.itemPayments.push({
                                orderId: order._id,
                                itemId: itemId,
                                itemName: item.name,
                                quantity: item.quantity,
                                paidQuantity: 0, // العناصر الجديدة تبدأ غير مدفوعة
                                pricePerUnit: item.price,
                                totalPrice: item.price * item.quantity,
                                paidAmount: 0,
                                isPaid: false,
                                addons: item.addons || [],
                                paymentHistory: [],
                            });
                        } else {
                            // تحديث الكمية إذا تغيرت (في حالة تعديل الطلب)
                            if (existingPayment.quantity !== item.quantity) {
                                Logger.info(`🔄 [addPartialPaymentAggregated] Updating quantity for: ${itemId} from ${existingPayment.quantity} to ${item.quantity}`);
                                existingPayment.quantity = item.quantity;
                                existingPayment.totalPrice = item.price * item.quantity;
                                
                                // إذا كانت الكمية الجديدة أقل من المدفوعة، اضبط المدفوعة (صافي بعد الخصم)
                                if (existingPayment.paidQuantity > item.quantity) {
                                    Logger.warn(`⚠️ [addPartialPaymentAggregated] Adjusting paidQuantity for: ${itemId} from ${existingPayment.paidQuantity} to ${item.quantity}`);
                                    existingPayment.paidQuantity = item.quantity;
                                    existingPayment.paidAmount = r2(item.price * item.quantity * (1 - orderDiscountRate(order)));
                                    existingPayment.isPaid = true;
                                }
                            }
                        }
                    });
                }
            });
        }

        let totalPaymentAmount = 0;
        const processedItems = [];

        // Process each expanded item for payment
        for (const paymentItem of expandedItems) {
            Logger.info(`🔍 [addPartialPaymentAggregated] Processing payment item:`, paymentItem);

            // التحقق من صحة البيانات
            if (!paymentItem.quantity || paymentItem.quantity <= 0) {
                Logger.error(`❌ [addPartialPaymentAggregated] Invalid quantity:`, paymentItem);
                continue;
            }

            if (!paymentItem.itemId) {
                Logger.error(`❌ [addPartialPaymentAggregated] Missing itemId:`, paymentItem);
                continue;
            }

            // البحث عن الصنف بالـ itemId مباشرة
            const targetItem = bill.itemPayments.find(ip => ip.itemId === paymentItem.itemId);
            
            if (!targetItem) {
                Logger.error(`❌ [addPartialPaymentAggregated] ItemPayment not found for itemId: ${paymentItem.itemId}`);
                continue; // Skip this item instead of returning error
            }

            Logger.info(`🔍 [addPartialPaymentAggregated] Processing: ${targetItem.itemName} (ID: ${paymentItem.itemId}), quantity: ${paymentItem.quantity}`);

            // حساب الكمية المتبقية للصنف المحدد
            const remainingQuantity = (targetItem.quantity || 0) - (targetItem.paidQuantity || 0);

            if (remainingQuantity <= 0) {
                Logger.error(`❌ [addPartialPaymentAggregated] Item already fully paid: ${targetItem.itemName}`);
                continue; // Skip this item
            }

            // التحقق من أن الكمية المطلوبة لا تتجاوز المتبقية
            if (paymentItem.quantity > remainingQuantity) {
                Logger.error(`❌ [addPartialPaymentAggregated] Quantity exceeds remaining: ${paymentItem.quantity} > ${remainingQuantity} for ${targetItem.itemName}`);
                continue; // Skip this item
            }

            // تحديث الدفع للصنف المحدد — بالسعر الفعال بعد خصم الطلب (تناسبي)
            let effRateAgg = 0;
            try {
                const ordOfAgg = (bill.orders || []).find((o) => String(o._id || o.id) === String(targetItem.orderId));
                effRateAgg = orderDiscountRate(ordOfAgg);
            } catch {}
            const paymentAmount = r2(targetItem.pricePerUnit * paymentItem.quantity * (1 - effRateAgg));

            targetItem.paidQuantity = (targetItem.paidQuantity || 0) + paymentItem.quantity;
            targetItem.paidAmount = r2((targetItem.paidAmount || 0) + paymentAmount);
            targetItem.isPaid = targetItem.paidQuantity >= targetItem.quantity;
            targetItem.paidAt = new Date();
            targetItem.paidBy = req.user._id;

            // إضافة سجل الدفع
            if (!targetItem.paymentHistory) {
                targetItem.paymentHistory = [];
            }
            targetItem.paymentHistory.push({
                quantity: paymentItem.quantity,
                amount: paymentAmount,
                paidAt: new Date(),
                paidBy: req.user._id,
                method: paymentMethod || "cash",
                drawer: drawer || "safe",
                idempotencyKey: paymentKey,
            });

            totalPaymentAmount += paymentAmount;

            Logger.info(`✅ [addPartialPaymentAggregated] Paid ${paymentItem.quantity} from item ${targetItem.itemId}`, {
                itemName: targetItem.itemName,
                newPaidQuantity: targetItem.paidQuantity,
                totalQuantity: targetItem.quantity,
                paymentAmount: paymentAmount
            });

            // إضافة العنصر المعالج إلى القائمة
            processedItems.push({
                itemName: targetItem.itemName,
                quantity: paymentItem.quantity,
                price: targetItem.pricePerUnit,
                amount: paymentAmount
            });
        }

        if (totalPaymentAmount === 0) {
            return res.status(400).json({
                success: false,
                message: "لم يتم معالجة أي عناصر للدفع",
            });
        }

        // سقف صارم: إجمالي الدفعة (الصافي) لا يتجاوز المتبقي — يمنع التحصيل الزائد
        totalPaymentAmount = r2(totalPaymentAmount);
        if (totalPaymentAmount - (Number(bill.remaining) || 0) > 0.05) {
            return res.status(400).json({
                success: false,
                message: `إجمالي الدفعة (${totalPaymentAmount}) يتجاوز المتبقي (${Number(bill.remaining) || 0}) — راجع الكميات`,
            });
        }

        Logger.info(`💰 [addPartialPaymentAggregated] Payment processed successfully:`, {
            totalPaymentAmount,
            processedItemsCount: processedItems.length,
            processedItems
        });

        // سجل موحد على مستوى الفاتورة (مصدر التقارير) — مرة واحدة لكل طلب
        const paidBeforePartial = bill.paid;
        bill.paymentHistory.push({
            amount: totalPaymentAmount,
            method: paymentMethod || "cash",
            paidBy: req.user._id,
            type: "partial-items",
            drawer: drawer || "safe",
            idempotencyKey: paymentKey,
            details: { paidItems: processedItems, paidSessions: [] },
        });

        // حفظ الفاتورة
        await bill.save();
        emitBillUpdated(req, bill, "updated", { silent: true });

        // سجل مالي غير قابل للتعديل (append-only) — تدقيق فقط.
        await recordLedgerEntry({
            organization: getOrganizationId(req.user),
            bill: bill._id,
            billNumber: bill.billNumber || null,
            kind: "payment",
            source: "items",
            amount: totalPaymentAmount,
            method: paymentMethod || "cash",
            drawer: drawer || "safe",
            user: req.user._id,
            userName: req.user.name || null,
            deviceId: req.headers?.["x-instance-id"] || null,
            paidBefore: paidBeforePartial,
            paidAfter: bill.paid,
            remainingAfter: bill.remaining,
            idempotencyKey: paymentKey,
            meta: { items: processedItems, aggregated: true },
        });

        Logger.info(`📊 [addPartialPaymentAggregated] Bill status after save:`, {
            billId: bill._id,
            status: bill.status,
            paid: bill.paid,
            remaining: bill.remaining,
            total: bill.total
        });

        // Update table status SYNCHRONOUSLY before response (fix stale status)
        if (bill.table) {
            await updateTableStatusIfNeeded(bill.table, getOrganizationId(req.user), req.io);
        }

        // Populate للاستجابة
        await bill.populate([
            "orders",
            "sessions", 
            "createdBy",
            "itemPayments.paidBy",
            "payments.user"
        ]);

        // إرسال تحديث Socket.IO before response
        if (req.io) {
            req.io.notifyBillUpdate("partial-payment", bill, req.user.organization);
        }

        // صف إشعار الدفعة الجزئية (مراسل لتوستها) — خلفية غير حاجبة.
        setImmediate(async () => {
            try {
                const userLanguage = req.user.preferences?.language || 'ar';
                const organization = await Organization.findById(getOrganizationId(req.user)).select('currency');
                await NotificationService.createBillingNotification(
                    "partial_payment",
                    bill,
                    req.user._id,
                    userLanguage,
                    organization?.currency || 'EGP',
                    actorFromReq(req)
                );
            } catch {}
        });

        res.json({
            success: true,
            message: `تم دفع ${totalPaymentAmount} جنيه بنجاح`,
            data: bill,
            paymentDetails: {
                amount: totalPaymentAmount,
                items: processedItems,
                method: paymentMethod || "cash"
            }
        });

    } catch (error) {
        Logger.error("خطأ في إضافة الدفع الجزئي المجمع", error);
        res.status(500).json({
            success: false,
            message: "خطأ في إضافة الدفع الجزئي المجمع",
            error: error.message,
        });
    }
};

// @desc    Update bill items aggregated (unified bill edit)
// @route   PUT /api/bills/:id/items-aggregated
// @access  Private - billing/tables/all
export const updateBillAggregatedItems = async (req, res) => {
    try {
        const { id } = req.params;
        const { items, discount, customerName, customerPhone, address, deliveryInfo, deliveryFee } = req.body; // final aggregated items + manual discount (amount) + customer identity (delivery)

        const manualDiscountAmount = Math.max(0, Math.round(Number(discount) || 0));

        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ success: false, message: "معرف الفاتورة غير صحيح" });
        }

        const bill = await Bill.findOne({ _id: id, ...organizationFilter(req.user) }).populate("orders");
        if (!bill) {
            return res.status(404).json({ success: false, message: "الفاتورة غير موجودة" });
        }

        if (bill.status === "cancelled") {
            return res.status(400).json({ success: false, message: "لا يمكن تعديل فاتورة ملغاة" });
        }

        // رقم العميل قبل التعديل — لضبط عداد الدليل فقط عند تغيره فعليًا.
        const __oldCustPhone = (bill.deliveryInfo && bill.deliveryInfo.phone) || bill.customerPhone || "";

        // تغيير الخصم اليدوي المجمع يتطلب صلاحية الخصم اليدوي
        // (تقريب الحالي لتفادي حظر كاذب مع كسور قديمة مخزنة)
        {
            const currentAggDiscount = (bill.orders || []).reduce((s, o) => s + (Number(o?.discount) || 0), 0);
            const currentRounded = Math.round(currentAggDiscount);
            if (manualDiscountAmount !== currentRounded && (manualDiscountAmount > 0 || currentRounded > 0) && !canApplyManualDiscount(req.user)) {
                return discountForbidden(res);
            }
        }

        // Validate items array (allow empty = clear bill)
        if (items !== undefined && !Array.isArray(items)) {
            return res.status(400).json({ success: false, message: "صيغة الأصناف غير صحيحة" });
        }
        const finalRaw = Array.isArray(items) ? items : [];

        // Build old items list for inventory calc (all orders items)
        const allOldItems = [];
        (bill.orders || []).forEach((order) => {
            (order.items || []).forEach((it) => {
                allOldItems.push({ menuItem: it.menuItem, name: it.name, price: it.price, quantity: it.quantity, variant: it.variant || null });
            });
        });
        // خريطة الأسعار المخزنة (صنف+حجم) — تمنع إعادة التسعير الوهمي عند تعديل
        // بلا تغيير ممن لا يملك صلاحية تعديل السعر (يُستخدم سعر الفاتورة لا المنيو)
        const storedPriceByKey = new Map();
        for (const it of allOldItems) {
            const mid = String((it.menuItem && (it.menuItem._id || it.menuItem)) || '');
            const key = `${mid}::${it.variant || ''}`;
            if (mid && !storedPriceByKey.has(key) && Number.isFinite(Number(it.price))) {
                storedPriceByKey.set(key, Number(it.price));
            }
        }

        // Process final items: resolve menuItem details, validate, build processedItems
        const processedItems = [];
        let subtotal = 0;
        const menuItemIds = finalRaw.filter((it) => it.menuItem && !it.isService).map((it) => it.menuItem);
        const menuItemsMap = new Map();
        if (menuItemIds.length > 0) {
            const menuItems = await MenuItem.find({ _id: { $in: menuItemIds }, ...organizationFilter(req.user) }).populate({ path: 'category', select: 'section', populate: { path: 'section', select: '_id name' } }).lean();
            menuItems.forEach((mi) => menuItemsMap.set(mi._id.toString(), mi));
        }

        for (const raw of finalRaw) {
            const qty = parseInt(raw.quantity);
            if (!qty || qty < 1) {
                return res.status(400).json({ success: false, message: `كمية غير صحيحة للصنف ${raw.name || raw.menuItem}` });
            }
            if (raw.isService) {
                const name = String(raw.name || "خدمة").trim();
                const price = Number(raw.price);
                if (!name || !Number.isFinite(price) || price < 0) {
                    return res.status(400).json({ success: false, message: "بيانات الخدمة غير صحيحة" });
                }
                const itemTotal = price * qty;
                subtotal += itemTotal;
                processedItems.push({
                    name,
                    price,
                    quantity: qty,
                    itemTotal,
                    notes: raw.notes || null,
                    variant: null,
                    isService: true,
                    showInPrint: raw.showInPrint === true,
                    preparationTime: 0,
                });
            } else if (raw.menuItem) {
                if (!mongoose.Types.ObjectId.isValid(raw.menuItem)) {
                    return res.status(400).json({ success: false, message: `معرف الصنف غير صحيح: ${raw.menuItem}` });
                }
                const mi = menuItemsMap.get(raw.menuItem.toString());
                if (!mi) {
                    return res.status(400).json({ success: false, message: `الصنف غير موجود: ${raw.menuItem}` });
                }
                if (!mi.isAvailable) {
                    return res.status(400).json({ success: false, message: `الصنف غير متاح: ${mi.name}` });
                }
                let price = mi.price || 0;
                const canSetPrice = typeof req.user?.hasPermission === 'function' && req.user.hasPermission('canEditItemPrice');
                if (raw.price !== undefined && raw.price !== null && raw.price !== '' && canSetPrice) {
                    const cp = Number(raw.price);
                    if (!isNaN(cp) && cp >= 0) price = cp;
                } else {
                    // بلا صلاحية سعر: صنف موجود أصلاً → سعره المخزن (لا سعر المنيو الحالي)؛
                    // صنف جديد فعلاً → سعر المنيو
                    const stored = storedPriceByKey.get(`${raw.menuItem}::${raw.variant || ''}`);
                    if (stored !== undefined) price = stored;
                }
                const itemTotal = price * qty;
                subtotal += itemTotal;
                // Preserve section snapshot (also feeds order printing without menu permission)
                const secRef = mi.category ? mi.category.section : null;
                processedItems.push({
                    menuItem: mi._id,
                    name: mi.name,
                    arabicName: mi.arabicName || mi.name,
                    price,
                    quantity: qty,
                    itemTotal,
                    notes: raw.notes || null,
                    variant: raw.variant || null,
                    preparationTime: mi.preparationTime || 5,
                    isService: false,
                    showInPrint: raw.showInPrint !== false,
                    section: secRef ? (secRef._id || secRef) : null,
                    sectionName: secRef && typeof secRef === 'object' ? (secRef.name || null) : null,
                });
            } else {
                if (!raw.name || raw.price === undefined || raw.price === null) {
                    return res.status(400).json({ success: false, message: "اسم وسعر الصنف مطلوبان للأصناف الحرة" });
                }
                const price = parseFloat(raw.price);
                if (isNaN(price) || price < 0) {
                    return res.status(400).json({ success: false, message: `سعر غير صحيح للصنف ${raw.name}` });
                }
                const itemTotal = price * qty;
                subtotal += itemTotal;
                processedItems.push({
                    name: raw.name,
                    price,
                    quantity: qty,
                    itemTotal,
                    notes: raw.notes || null,
                    variant: raw.variant || null,
                    preparationTime: raw.preparationTime || 5,
                    isService: false,
                    showInPrint: raw.showInPrint !== false,
                });
            }
        }

        // Inventory validation: calculate delta
        const newInventoryNeeded = await calculateTotalInventoryNeeded(processedItems);
        const oldInventoryNeeded = await calculateTotalInventoryNeeded(allOldItems);

        const additionalNeeded = new Map();
        const EPSILON = 0.0001;
        for (const [invId, newData] of newInventoryNeeded) {
            const oldData = oldInventoryNeeded.get(invId);
            const oldQty = oldData ? oldData.quantity : 0;
            const oldUnit = oldData ? oldData.unit : newData.unit;
            const convertedOld = convertQuantity(oldQty, oldUnit, newData.unit);
            const diff = Math.round((newData.quantity - convertedOld) * 1000000) / 1000000;
            if (diff > EPSILON) {
                additionalNeeded.set(invId, { quantity: diff, unit: newData.unit });
            }
        }

        if (additionalNeeded.size > 0) {
            const { errors, details } = await validateInventoryAvailability(additionalNeeded);
            if (errors.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: "المخزون غير كافي لتعديل الفاتورة",
                    errors,
                    details,
                    inventoryErrors: errors,
                });
            }
        }

        // Inventory adjustment — مجمع بلا حلقة تسلسلية (كان يحجب 1-3ث)
        const allIngredientIds = new Set([...oldInventoryNeeded.keys(), ...newInventoryNeeded.keys()]);
        const invIds = [...allIngredientIds].map(id => String(id)).filter(Boolean);
        const invMap = new Map();
        if (invIds.length > 0) {
            const invDocs = await InventoryItem.find({ _id: { $in: invIds } });
            invDocs.forEach(d => invMap.set(String(d._id), d));
        }
        const inventoryPromises = [];
        for (const ingId of allIngredientIds) {
            const oldData = oldInventoryNeeded.get(ingId) || { quantity: 0, unit: "" };
            const newData = newInventoryNeeded.get(ingId) || { quantity: 0, unit: "" };
            const invItem = invMap.get(String(ingId));
            if (!invItem) continue;
            const oldConverted = oldData.quantity ? convertQuantity(oldData.quantity, oldData.unit, invItem.unit) : 0;
            const newConverted = newData.quantity ? convertQuantity(newData.quantity, newData.unit, invItem.unit) : 0;
            const diff = Math.round((newConverted - oldConverted) * 1000000) / 1000000;
            if (Math.abs(diff) < EPSILON) continue;

            if (diff > 0) {
                // Need to deduct more
                const movementDate = new Date();
                const allMovements = invItem.stockMovements
                    .map((m) => ({ type: m.type, quantity: m.quantity, price: m.price, timestamp: new Date(m.timestamp || m.date) }))
                    .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
                const batches = [];
                for (const mv of allMovements) {
                    if (mv.timestamp >= movementDate) break;
                    if (mv.type === "in" && mv.price) {
                        batches.push({ quantity: mv.quantity, price: mv.price, remaining: mv.quantity });
                    } else if (mv.type === "out") {
                        let toDeduct = mv.quantity;
                        for (const b of batches) {
                            if (toDeduct <= 0) break;
                            const d = Math.min(b.remaining, toDeduct);
                            b.remaining -= d;
                            toDeduct -= d;
                        }
                    } else if (mv.type === "adjustment") {
                        const totalRem = batches.reduce((s, b) => s + b.remaining, 0);
                        if (totalRem > 0) {
                            const ratio = mv.quantity / totalRem;
                            batches.forEach((b) => (b.remaining = b.remaining * ratio));
                        }
                    }
                }
                let remain = Math.abs(diff);
                let totalCost = 0;
                for (const b of batches) {
                    if (remain <= 0) break;
                    if (b.remaining <= 0) continue;
                    const q = Math.min(remain, b.remaining);
                    totalCost += q * b.price;
                    remain -= q;
                }
                const finalTotalCost = Math.round(totalCost * 100) / 100;
                const finalPrice = Math.abs(diff) > 0 && finalTotalCost > 0 ? Math.round((finalTotalCost / Math.abs(diff)) * 100) / 100 : null;
                const reason = `تعديل أصناف الفاتورة ${bill.billNumber} (زيادة)`;
                const refId = (bill.orders && bill.orders[0] ? bill.orders[0]._id : bill._id).toString();
                inventoryPromises.push(invItem.addStockMovement("out", Math.abs(diff), reason, req.user._id, refId, finalPrice, null, finalTotalCost));
            } else {
                const lastDeduct = invItem.stockMovements
                    .filter((m) => m.type === "out" && m.reference)
                    .sort((a, b) => new Date(b.timestamp || b.date).getTime() - new Date(a.timestamp || a.date).getTime())[0];
                const priceToRestore = lastDeduct?.price || null;
                const totalCostToRestore = lastDeduct?.totalCost ? Math.round((lastDeduct.totalCost / lastDeduct.quantity) * Math.abs(diff) * 100) / 100 : null;
                const reason = `تعديل أصناف الفاتورة ${bill.billNumber} (نقصان)`;
                const refId = (bill.orders && bill.orders[0] ? bill.orders[0]._id : bill._id).toString();
                inventoryPromises.push(invItem.addStockMovement("in", Math.abs(diff), reason, req.user._id, refId, priceToRestore, null, totalCostToRestore));
            }
        }
        if (inventoryPromises.length > 0) await Promise.all(inventoryPromises);

        // Orders restructuring: consolidate into single order
        const totalCost = await calculateOrderTotalCost(processedItems);
        const existingOrders = bill.orders || [];

        // جلب إعدادات الخصم الثابت من المنشأة
        let orgFixedDiscount = null;
        try {
            const orgId = getOrganizationId(req.user);
            const org = await Organization.findById(orgId).select('fixedDiscount').lean();
            if (org?.fixedDiscount?.enabled && org.fixedDiscount.percentage > 0) {
                orgFixedDiscount = org.fixedDiscount;
            }
        } catch { /* ignore */ }

        // حساب الخصم الثابت للطلب
        const orderFulfillmentType = bill.fulfillmentType || 'dine_in';
        let orderFixedDiscount = { percentage: 0, amount: 0, maxCap: 0 };
        if (orgFixedDiscount) {
            const sectionKey = orderFulfillmentType === 'dine_in' ? 'tables'
                : orderFulfillmentType === 'takeaway' ? 'takeaway'
                : 'delivery';
            const sectionPct = orgFixedDiscount.sections?.[sectionKey] || 0;
            const effectivePct = sectionPct > 0 ? sectionPct : orgFixedDiscount.percentage;
            const cap = orgFixedDiscount.maxCap || 0;
            let fdAmount = Math.round((subtotal * effectivePct) / 100);
            if (cap > 0 && fdAmount > cap) fdAmount = cap;
            orderFixedDiscount = { percentage: effectivePct, amount: fdAmount, maxCap: cap };
        }

        // Track order mutations for instant socket sync (table card reads orders count)
        const _orderEvents = [];
        if (processedItems.length === 0) {
            // Clear all orders (tombstones FIRST, then delete)
            for (const ord of existingOrders) {
                try { await createTombstone("orders", ord._id, getOrganizationId(req.user), req.user._id); } catch {}
                await Order.deleteOne({ _id: ord._id });
                _orderEvents.push({ type: 'deleted', doc: { _id: ord._id } });
            }
            bill.orders = [];
        } else if (existingOrders.length === 0) {
            // Create new order
            let instanceId = req.headers["x-instance-id"];
            if (!instanceId) instanceId = await getInstanceId();
            const tableId = bill.table && bill.table._id ? bill.table._id : bill.table;
            const newOrder = new Order({
                table: tableId,
                items: processedItems,
                subtotal,
                discount: manualDiscountAmount,
                fixedDiscount: orderFixedDiscount,
                finalAmount: subtotal - orderFixedDiscount.amount - manualDiscountAmount,
                totalCost,
                organization: getOrganizationId(req.user),
                createdBy: req.user._id,
                status: "pending",
                instanceId,
                bill: bill._id,
                fulfillmentType: orderFulfillmentType,
            });
            await newOrder.save();
            bill.orders = [newOrder._id];
            _orderEvents.push({ type: 'created', doc: newOrder });
        } else {
            // Update primary order, delete others
            const sorted = [...existingOrders].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
            const primary = await Order.findById(sorted[0]._id);
            if (!primary) {
                return res.status(404).json({ success: false, message: "الطلب الأساسي غير موجود" });
            }
            primary.items = processedItems;
            primary.subtotal = subtotal;
            primary.discount = manualDiscountAmount;
            primary.fixedDiscount = orderFixedDiscount;
            primary.finalAmount = subtotal - orderFixedDiscount.amount - manualDiscountAmount;
            primary.totalCost = totalCost;
            primary.fulfillmentType = orderFulfillmentType;
            // Keep table/bill linkage
            primary.bill = bill._id;
            await primary.save();
            _orderEvents.push({ type: 'updated', doc: primary });
            // Delete other orders (inventory already adjusted via delta, so no extra restore)
            // Tombstones FIRST, then delete.
            for (let i = 1; i < sorted.length; i++) {
                try { await createTombstone("orders", sorted[i]._id, getOrganizationId(req.user), req.user._id); } catch {}
                await Order.deleteOne({ _id: sorted[i]._id });
                _orderEvents.push({ type: 'deleted', doc: { _id: sorted[i]._id } });
            }
            bill.orders = [primary._id];
        }

        // Refresh bill with populated orders for calculations
        await bill.populate("orders");

        // Preserve item payments while the edit replaces the order item array.
        // Item ids contain the order index, so they are not stable across edits.
        if (bill.itemPayments && bill.itemPayments.length > 0) {
            const oldItemPayments = bill.itemPayments.map((payment) =>
                typeof payment.toObject === "function" ? payment.toObject() : { ...payment }
            );
            const paymentQueues = new Map();
            const itemKey = (item) => {
                const menuItemId = item.menuItemId || item.menuItem?._id || item.menuItem;
                if (menuItemId) return `menu:${menuItemId.toString()}`;
                return `name:${item.itemName || item.name}|price:${Number(item.pricePerUnit ?? item.price ?? 0)}|variant:${JSON.stringify(item.variant || null)}`;
            };

            oldItemPayments.forEach((payment) => {
                const key = itemKey(payment);
                if (!paymentQueues.has(key)) {
                    paymentQueues.set(key, {
                        paidQuantity: 0,
                        paidAmount: 0,
                        paymentHistory: [],
                        sample: payment,
                    });
                }
                const aggregate = paymentQueues.get(key);
                aggregate.paidQuantity += Math.max(0, Number(payment.paidQuantity) || 0);
                aggregate.paidAmount += Math.max(0, Number(payment.paidAmount) || 0);
                aggregate.paymentHistory = aggregate.paymentHistory.concat(payment.paymentHistory || []);
            });

            const rebuiltItemPayments = [];
            (bill.orders || []).forEach((ord) => {
                const ordRate = orderDiscountRate(ord);
                (ord.items || []).forEach((it, idx) => {
                    const itemId = `${ord._id}-${idx}`;
                    const key = itemKey(it);
                    const aggregate = paymentQueues.get(key);
                    let remainingQuantity = Number(it.quantity) || 0;
                    const paidQuantity = aggregate
                        ? Math.min(remainingQuantity, aggregate.paidQuantity)
                        : 0;
                    const paidAmount = r2(paidQuantity * (Number(it.price) || 0) * (1 - ordRate));
                    let historyQuantity = paidQuantity;
                    const paymentHistory = aggregate
                        ? aggregate.paymentHistory.reduce((history, entry) => {
                            if (historyQuantity <= 0) return history;
                            const quantity = Math.min(historyQuantity, Number(entry.quantity) || 0);
                            if (quantity <= 0) return history;
                            historyQuantity -= quantity;
                            history.push({
                                ...entry,
                                quantity,
                                amount: r2(quantity * (Number(it.price) || 0) * (1 - ordRate)),
                            });
                            return history;
                        }, [])
                        : [];

                    if (aggregate) {
                        aggregate.paidQuantity -= paidQuantity;
                        aggregate.paidAmount = Math.max(0, aggregate.paidAmount - paidAmount);
                        aggregate.paymentHistory = [];
                    }

                    rebuiltItemPayments.push({
                        ...(aggregate?.sample || {}),
                        orderId: ord._id,
                        itemId,
                        menuItemId: it.menuItem?._id || it.menuItem || aggregate?.sample?.menuItemId || null,
                        itemName: it.name,
                        quantity: it.quantity,
                        paidQuantity,
                        pricePerUnit: it.price,
                        totalPrice: (Number(it.price) || 0) * (Number(it.quantity) || 0),
                        paidAmount,
                        isPaid: paidQuantity >= (Number(it.quantity) || 0),
                        paymentHistory,
                    });
                });
            });

            bill.itemPayments = rebuiltItemPayments;
        }

        // Customer identity (delivery bills only — pricing untouched)
        if (bill.fulfillmentType === "delivery") {
            if (customerName !== undefined) {
                bill.customerName = customerName;
                if (!bill.deliveryInfo) bill.deliveryInfo = {};
                bill.deliveryInfo.customerName = customerName;
            }
            if (customerPhone !== undefined) {
                bill.customerPhone = customerPhone;
                if (!bill.deliveryInfo) bill.deliveryInfo = {};
                bill.deliveryInfo.phone = customerPhone;
            }
            const addrSrc = address !== undefined ? address : (deliveryInfo && typeof deliveryInfo === "object" ? deliveryInfo.address : undefined);
            if (addrSrc !== undefined) {
                if (!bill.deliveryInfo) bill.deliveryInfo = {};
                bill.deliveryInfo.address = addrSrc;
            }
            if (deliveryFee !== undefined) {
                const df = Number(deliveryFee);
                if (Number.isFinite(df) && df >= 0) {
                    if (!bill.deliveryInfo) bill.deliveryInfo = {};
                    bill.deliveryInfo.deliveryFee = df;
                }
            }
        }

        // Recalculate bill totals
        await bill.calculateSubtotal();
        bill.calculateRemainingAmount();
        await bill.save();

        // Populate for response
        await bill.populate([
            { path: "orders", populate: { path: "items.menuItem", select: "name price" } },
            { path: "sessions" },
            { path: "table", select: "number name section" },
            { path: "createdBy", select: "name" },
        ]);
        
        // Ensure variant field is included in response (convert to plain object)
        const billResponse = bill.toObject();

        // زيادة مدفوعة بعد التعديل (خصم جديد فوق مدفوع سابق): تُعرض كمستحق رد — بلا حركة مالية تلقائية
        const overpaidAmount = r2((Number(billResponse.paid) || 0) - (Number(billResponse.total) || 0));
        if (overpaidAmount > 0.01) {
            billResponse.overpayment = overpaidAmount;
        }

        emitBillUpdated(req, bill);
        // Socket notify — bills
        if (req.io) {
            try {
                req.io.notifyBillUpdate?.("updated", bill, req.user.organization);
            } catch {}
            // Socket notify — orders (table card reads orders count, not just bill.orders)
            try {
                const orgId = getOrganizationId(req.user);
                for (const ev of _orderEvents) {
                    if (ev.type === 'created') req.io.notifyOrderUpdate?.("created", ev.doc, orgId);
                    else if (ev.type === 'updated') req.io.notifyOrderUpdate?.("updated", ev.doc, orgId);
                    else if (ev.type === 'deleted') req.io.notifyOrderUpdate?.("deleted", ev.doc, orgId);
                    try {
                        if (syncConfig?.isAtlasEnabled?.()) {
                            if (ev.type === 'deleted') writeToAtlas("orders", "delete", null, { _id: ev.doc._id });
                            else writeToAtlas("orders", "upsert", ev.doc.toObject ? ev.doc.toObject() : ev.doc, { _id: ev.doc._id });
                        }
                    } catch {}
                }
            } catch {}
        }

        // Sync to Atlas if enabled
        try {
            if (syncConfig?.isAtlasEnabled?.()) {
                writeToAtlas("bills", "upsert", bill.toObject ? bill.toObject() : bill, { _id: bill._id });
            }
        } catch {}

        res.json({ success: true, message: "تم تحديث أصناف الفاتورة بنجاح", data: billResponse });

        // دليل العملاء (دليفري): العداد يتحرك فقط عند تغير الرقم فعليًا — خلفية.
        setImmediate(async () => {
            try {
                if (bill.fulfillmentType === "delivery") {
                    const di = bill.deliveryInfo;
                    const ph = (di && di.phone) || bill.customerPhone;
                    if (ph) {
                        const { adjustDeliveryCustomerOnPhoneChange } = await import("../utils/deliveryCustomer.js");
                        await adjustDeliveryCustomerOnPhoneChange({
                            oldPhone: __oldCustPhone,
                            newPhone: ph,
                            customerName: (di && di.customerName) || bill.customerName,
                            address: di && di.address,
                            organization: getOrganizationId(req.user),
                        });
                    }
                }
            } catch {}
        });
    } catch (error) {
        Logger.error("خطأ في تحديث أصناف الفاتورة المجمعة", error);
        res.status(500).json({ success: false, message: "خطأ في تحديث أصناف الفاتورة", error: error.message });
    }
};
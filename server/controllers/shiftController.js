import mongoose from "mongoose";
import Shift from "../models/Shift.js";
import Bill from "../models/Bill.js";
import { logAudit } from "../utils/auditHelper.js";
import { round2 } from "../utils/money.js";

const getOrgId = (req) => req.user.organization?._id || req.user.organization;
const deviceIdOf = (req) => req.headers?.["x-instance-id"] || null;
const userIdOf = (req) => req.user?._id || req.user?.id || null;

// وردية المستخدم (درجه الخاص): الحالية + القديمة قبل حقل user (تُنسب لفاتحها).
const myShiftFilter = (req) => {
    const me = userIdOf(req);
    return {
        organization: getOrgId(req),
        $or: [{ user: me }, { user: { $exists: false }, openedBy: me }, { user: null, openedBy: me }],
    };
};

// ترحيل صامت لمرة واحدة: سجل قديم بلا user يُنسب لفاتحه.
const claimShift = async (shift, req) => {
    if (shift && !shift.user) {
        try { shift.user = userIdOf(req); await shift.save(); } catch {}
    }
    return shift;
};

const isManager = (req) => ["admin", "owner"].includes(req.user?.role);

// Sum MY payments inside [from, to] grouped by method.
// المصدران منفصلان تماماً (تأكيد reportController):
//   - payments        : الدفعات الكاملة فقط.
//   - paymentHistory  : الدفعات الجزئية (أصناف/جلسات) — كانت مُهمَلة قبل ذلك.
// الاستردادات تُخصم من الإجماليات لأنها نقد خارج الدرج.
const summarizePayments = async (orgId, from, to, userId) => {
    const organization = new mongoose.Types.ObjectId(orgId);
    const user = new mongoose.Types.ObjectId(userId);
    const start = new Date(from);
    const end = new Date(to);

    const [paymentRows, historyRows, refundRows] = await Promise.all([
        Bill.aggregate([
            { $match: { organization } },
            { $unwind: "$payments" },
            {
                $match: {
                    "payments.timestamp": { $gte: start, $lte: end },
                    "payments.amount": { $gt: 0 },
                    "payments.user": user,
                    // رصيد الأصناف المحذوفة ليس نقدًا مقبوضًا في الوردية
                    "payments.type": { $nin: ["credit", "credit-from-deleted-items"] },
                },
            },
            {
                $group: {
                    _id: "$payments.method",
                    total: { $sum: "$payments.amount" },
                    count: { $sum: 1 },
                    bills: { $addToSet: "$_id" },
                },
            },
        ]),
        Bill.aggregate([
            { $match: { organization } },
            { $unwind: "$paymentHistory" },
            {
                $match: {
                    "paymentHistory.timestamp": { $gte: start, $lte: end },
                    "paymentHistory.amount": { $gt: 0 },
                    "paymentHistory.paidBy": user,
                },
            },
            {
                $group: {
                    _id: "$paymentHistory.method",
                    total: { $sum: "$paymentHistory.amount" },
                    count: { $sum: 1 },
                    bills: { $addToSet: "$_id" },
                },
            },
        ]),
        Bill.aggregate([
            { $match: { organization } },
            { $unwind: "$refunds" },
            {
                $match: {
                    "refunds.timestamp": { $gte: start, $lte: end },
                    "refunds.amount": { $gt: 0 },
                    "refunds.user": user,
                },
            },
            {
                $group: {
                    _id: "$refunds.method",
                    total: { $sum: "$refunds.amount" },
                    count: { $sum: 1 },
                    bills: { $addToSet: "$_id" },
                },
            },
        ]),
    ]);

    const bucketOf = (method) =>
        ["cash", "card", "transfer"].includes(method) ? method : "other";

    const byMethod = { cash: 0, card: 0, transfer: 0, other: 0 };
    let paymentsCount = 0;
    let refundsCount = 0;
    const billIds = new Set();

    const addRows = (rows, sign = 1) => {
        for (const row of rows) {
            const bucket = bucketOf(row._id);
            byMethod[bucket] += sign * (row.total || 0);
            if (sign > 0) paymentsCount += row.count || 0;
            else refundsCount += row.count || 0;
            for (const id of row.bills || []) billIds.add(String(id));
        }
    };

    addRows(paymentRows);
    addRows(historyRows);
    addRows(refundRows, -1);

    Object.keys(byMethod).forEach((key) => {
        byMethod[key] = round2(byMethod[key]);
    });

    return { byMethod, paymentsCount, refundsCount, billsCount: billIds.size };
};

// @desc    Get MY current open shift (if any)
// @route   GET /api/shifts/current
export const getCurrentShift = async (req, res) => {
    try {
        let shift = await Shift.findOne({ ...myShiftFilter(req), status: "open" })
            .populate("openedBy", "name")
            .sort({ openedAt: -1 })
            .lean();
        if (shift && !shift.user) {
            const doc = await Shift.findById(shift._id);
            await claimShift(doc, req);
            shift = await Shift.findById(shift._id).populate("openedBy", "name").lean();
        }
        res.json({ success: true, data: shift });
    } catch (error) {
        res.status(500).json({ success: false, message: "فشل جلب الوردية الحالية", error: error.message });
    }
};

// @desc    Open MY new shift
// @route   POST /api/shifts/open  { openingCash?, notes? }
export const openShift = async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const existing = await Shift.findOne({ ...myShiftFilter(req), status: "open" });
        if (existing) {
            return res.status(400).json({ success: false, message: "لديك وردية مفتوحة بالفعل — أغلقها أولاً" });
        }
        const openingCash = Math.max(0, Number(req.body?.openingCash) || 0);
        const shift = await Shift.create({
            organization: orgId,
            user: userIdOf(req),
            openedBy: req.user._id,
            openedByName: req.user.name || null,
            openingCash,
            notes: req.body?.notes || null,
        });
        logAudit({
            action: "shift.opened", collection: "shifts", documentId: shift._id,
            user: req.user, organization: orgId, deviceId: deviceIdOf(req),
            details: { openingCash },
        }).catch(() => {});
        res.status(201).json({ success: true, message: "تم فتح الوردية", data: shift });
    } catch (error) {
        res.status(500).json({ success: false, message: "فشل فتح الوردية", error: error.message });
    }
};

// @desc    Close MY open shift (computes expected vs actual from MY payments)
// @route   POST /api/shifts/close  { actualCash, notes? }
export const closeShift = async (req, res) => {
    try {
        const orgId = getOrgId(req);
        const shift = await Shift.findOne({ ...myShiftFilter(req), status: "open" });
        if (!shift) {
            return res.status(400).json({ success: false, message: "لا توجد وردية مفتوحة" });
        }
        await claimShift(shift, req);
        const closedAt = new Date();
        const { byMethod, paymentsCount, refundsCount, billsCount } = await summarizePayments(
            orgId, shift.openedAt, closedAt, userIdOf(req)
        );
        const actualCash = Number(req.body?.actualCash);
        if (!Number.isFinite(actualCash) || actualCash < 0) {
            return res.status(400).json({ success: false, message: "المبلغ الفعلي غير صالح" });
        }
        // النقد المتوقع = عهدة الافتتاح + نقد الدفعات − نقد الاستردادات.
        const expectedCash = round2((shift.openingCash || 0) + byMethod.cash);

        // إغلاق ذرّي: أول طلب يغيّر الحالة من open يفوز؛ أي طلب متزامن آخر يفشل بـ409
        // بدلاً من الكتابة فوق النتيجة أو إغلاق وردية مغلقة مرتين.
        const updated = await Shift.findOneAndUpdate(
            { _id: shift._id, status: "open" },
            {
                $set: {
                    status: "closed",
                    closedBy: req.user._id,
                    closedByName: req.user.name || null,
                    closedAt,
                    expectedCash,
                    cashPayments: byMethod.cash,
                    cardPayments: byMethod.card,
                    transferPayments: byMethod.transfer,
                    otherPayments: byMethod.other,
                    paymentsCount,
                    refundsCount,
                    billsCount,
                    actualCash: round2(actualCash),
                    difference: round2(actualCash - expectedCash),
                    ...(req.body?.notes !== undefined ? { notes: req.body.notes } : {}),
                },
            },
            { new: true }
        );

        if (!updated) {
            return res.status(409).json({
                success: false,
                code: "SHIFT_ALREADY_CLOSED",
                message: "تم إغلاق هذه الوردية بالفعل على جهاز آخر — أعد تحميل البيانات",
            });
        }

        logAudit({
            action: "shift.closed", collection: "shifts", documentId: updated._id,
            user: req.user, organization: orgId, deviceId: deviceIdOf(req),
            details: {
                expectedCash: updated.expectedCash,
                actualCash: updated.actualCash,
                difference: updated.difference,
                paymentsCount,
                refundsCount,
                billsCount,
            },
        }).catch(() => {});
        res.json({ success: true, message: "تم إغلاق الوردية", data: updated });
    } catch (error) {
        res.status(500).json({ success: false, message: "فشل إغلاق الوردية", error: error.message });
    }
};

// @desc    Shift history — mine, or all for managers (closed first)
// @route   GET /api/shifts?page=&limit=
export const listShifts = async (req, res) => {
    try {
        const pageNum = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limitNum = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
        const query = isManager(req) ? { organization: getOrgId(req) } : myShiftFilter(req);
        const [total, shifts] = await Promise.all([
            Shift.countDocuments(query),
            Shift.find(query)
                .sort({ openedAt: -1 })
                .skip((pageNum - 1) * limitNum)
                .limit(limitNum)
                .populate("openedBy", "name")
                .populate("closedBy", "name")
                .lean(),
        ]);
        res.json({ success: true, data: shifts, total, page: pageNum, limit: limitNum, totalPages: Math.ceil(total / limitNum) });
    } catch (error) {
        res.status(500).json({ success: false, message: "فشل جلب الورديات", error: error.message });
    }
};

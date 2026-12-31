import mongoose from "mongoose";
import { applySyncMiddleware } from "../middleware/sync/syncMiddleware.js";

/**
 * سجل مالي غير قابل للتعديل (append-only ledger).
 *
 * كل حركة نقدية أو تسوية تُسجَّل هنا مرة واحدة، بلا تحديث أو حذف:
 *  - payment: دفعة دخلت الدرج/الحساب.
 *  - refund: مبلغ خرج للعميل (سالب).
 *  - adjustment: فرق تقريب كاشير (ليس نقدًا — لا يدخل في مطابقة الدرج).
 *
 * هذا السجل دليل مستقل عن الفاتورة (التي تبقى قابلة للتحديث)، ويمكن
 * مقارنته دائمًا بمجموع payments/paymentHistory في الفاتورة.
 */
const paymentLedgerSchema = new mongoose.Schema(
    {
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Organization",
            required: true,
            index: true,
        },
        bill: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Bill",
            default: null,
            index: true,
        },
        billNumber: { type: String, default: null },
        order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null },
        session: { type: mongoose.Schema.Types.ObjectId, ref: "Session", default: null },

        kind: {
            type: String,
            enum: ["payment", "refund", "adjustment"],
            required: true,
        },
        source: {
            type: String,
            enum: ["full", "items", "session", "order-delete", "system"],
            default: "full",
        },

        // amount دائمًا موجب، والاتجاه في signedAmount (+ دخل / - خروج).
        amount: { type: Number, required: true, min: 0 },
        signedAmount: { type: Number, required: true },
        method: {
            type: String,
            enum: ["cash", "card", "transfer", "e_wallet", "other", "adjustment"],
            default: "cash",
            index: true,
        },
        drawer: {
            type: String,
            enum: ["cashier", "hall", "takeaway", "delivery", "safe"],
            default: "safe",
        },
        cashImpact: { type: Boolean, default: true },

        user: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
        userName: { type: String, default: null },
        deviceId: { type: String, default: null },

        // لقطة رصيد الفاتورة قبل/بعد الحركة — للمراجعة والتدقيق.
        paidBefore: { type: Number, default: 0 },
        paidAfter: { type: Number, default: 0 },
        remainingAfter: { type: Number, default: 0 },

        reference: { type: String, default: null },
        reason: { type: String, default: null },
        // مفتاح منع التكرار: نفس المفتاح لا يُسجَّل مرتين لنفس المنظمة.
        idempotencyKey: { type: String, default: null },
        meta: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    { timestamps: { createdAt: true, updatedAt: false } }
);

paymentLedgerSchema.index({ organization: 1, createdAt: -1 });
paymentLedgerSchema.index({ organization: 1, user: 1, createdAt: -1 });
paymentLedgerSchema.index({ organization: 1, bill: 1, createdAt: -1 });
paymentLedgerSchema.index(
    { organization: 1, idempotencyKey: 1 },
    {
        unique: true,
        partialFilterExpression: { idempotencyKey: { $type: "string" } },
        name: "uniq_org_idempotency",
    }
);

const IMMUTABLE_MESSAGE = "السجل المالي غير قابل للتعديل أو الحذف";

paymentLedgerSchema.pre("save", function (next) {
    if (!this.isNew) return next(new Error(IMMUTABLE_MESSAGE));
    next();
});

// منع أي تحديث/استبدال عبر الموديل (الأدوات الإدارية على مستوى الـ collection فقط).
paymentLedgerSchema.pre(
    ["updateOne", "updateMany", "findOneAndUpdate", "replaceOne"],
    function (next) {
        next(new Error(IMMUTABLE_MESSAGE));
    }
);

paymentLedgerSchema.pre(
    ["deleteOne", "deleteMany", "findOneAndDelete"],
    function (next) {
        next(new Error(IMMUTABLE_MESSAGE));
    }
);

applySyncMiddleware(paymentLedgerSchema, "PaymentLedger");

export default mongoose.model("PaymentLedger", paymentLedgerSchema);

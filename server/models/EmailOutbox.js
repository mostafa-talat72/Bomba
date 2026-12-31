import mongoose from "mongoose";

/**
 * EmailOutbox — صندوق صادر دائم لتقارير البريد الإلكتروني.
 *
 * الفكرة: يتم حفظ التقرير هنا *قبل* محاولة الإرسال، فلا تضيع التقارير عند
 * انقطاع الإنترنت أو إعادة تشغيل الخادم. كل محاولة تُحدّث بها حالة كل مستلم
 * على حدة، ويقوم العامل الدوري (reportDelivery.processDueRetries) بإعادة
 * المحاولة تلقائيًا حتى ينجح الإرسال أو تنتهي صلاحية التقرير.
 *
 * ملاحظة: هذا Collection محلي فقط (بدون sync middleware) حتى لا يقوم جهازان
 * بإرسال نفس التقرير مرتين عند عودة الاتصال.
 */

const OutboxRecipientSchema = new mongoose.Schema(
    {
        email: { type: String, required: true },
        language: { type: String, default: "ar" },
        status: {
            type: String,
            enum: ["pending", "sent", "failed"],
            default: "pending",
        },
        messageId: { type: String },
        retryable: { type: Boolean, default: true },
        attempts: { type: Number, default: 0 },
        lastError: { type: String },
        lastErrorCode: { type: String },
        lastAttemptAt: { type: Date },
        sentAt: { type: Date },
    },
    { _id: false }
);

const EmailOutboxSchema = new mongoose.Schema(
    {
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Organization",
            required: true,
            index: true,
        },
        kind: {
            type: String,
            enum: ["daily", "monthly"],
            required: true,
        },
        // مفتاح التشغيل: يومي = daily:<org>:<YYYY-MM-DD> / شهري = monthly:<org>:<YYYY-MM>
        runKey: { type: String, required: true, index: true },
        // مفتاح التسليم الفريد: runKey + نطاق المستلم (scope) — يمنع التكرار
        reportKey: { type: String, required: true, unique: true },
        periodStart: { type: Date },
        periodEnd: { type: Date },
        recipients: { type: [OutboxRecipientSchema], default: [] },
        // نسخة كاملة من بيانات التقرير وقت الإنشاء (لإعادة توليد PDF عند المحاولة)
        payload: { type: mongoose.Schema.Types.Mixed, required: true },
        status: {
            type: String,
            enum: ["pending", "partial", "sent", "failed", "expired"],
            default: "pending",
            index: true,
        },
        attempts: { type: Number, default: 0 },
        nextRetryAt: { type: Date, index: true },
        lastAttemptAt: { type: Date },
        lastError: { type: String },
        lastErrorCode: { type: String },
        sentAt: { type: Date },
        expiresAt: { type: Date, index: true },
        // قفل بسيط يمنع محاولتين متوازيتين على نفس التقرير
        lockedAt: { type: Date, default: null },
        lockedBy: { type: String, default: null },
    },
    { timestamps: true }
);

EmailOutboxSchema.index({ status: 1, nextRetryAt: 1 });
EmailOutboxSchema.index({ organization: 1, createdAt: -1 });

const EmailOutbox =
    mongoose.models.EmailOutbox ||
    mongoose.model("EmailOutbox", EmailOutboxSchema);

export default EmailOutbox;

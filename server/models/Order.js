import mongoose from "mongoose";
import { applySyncMiddleware } from "../middleware/sync/syncMiddleware.js";
import { stampUpdatedBy } from "../middleware/auditStamping.js";
import { auditPlugin } from "../utils/audit.js";
import { getInstanceId } from "../utils/instanceId.js";
import { bumpVersion } from "../utils/cacheVersion.js";
import { normalizeCipher, applyCipher, decodeSerial, escapeRegExp } from "../utils/serialCipher.js";

const orderItemSchema = new mongoose.Schema({
    menuItem: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "MenuItem",
        required: false,
    },
    name: {
        type: String,
        required: [true, "اسم المنتج مطلوب"],
    },
    arabicName: {
        type: String,
        required: false,
    },
    price: {
        type: Number,
        required: [true, "سعر المنتج مطلوب"],
        min: 0,
    },
    variant: {
        type: String,
        default: null,
        trim: true,
    },
    quantity: {
        type: Number,
        required: [true, "الكمية مطلوبة"],
        min: 1,
    },
    preparedCount: {
        type: Number,
        default: 0,
        min: 0,
    },
    itemTotal: {
        type: Number,
        required: true,
        min: 0,
    },
    isService: {
        type: Boolean,
        default: false,
    },
    showInPrint: {
        type: Boolean,
        default: true,
    },
    notes: {
        type: String,
        default: null,
    },
    preparationTime: {
        type: Number, // in minutes
        default: 5,
    },
    section: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "MenuSection",
        default: null,
    },
    sectionName: {
        type: String,
        default: null,
    },
    deliveredCount: {
        type: Number,
        default: 0,
        min: 0,
    },
    isReady: {
        type: Boolean,
        default: false,
    },
    wasEverReady: {
        type: Boolean,
        default: false,
    },
    readyTime: {
        type: Date,
        default: null,
    },
});

const orderSchema = new mongoose.Schema(
    {
        orderNumber: {
            type: String,
            required: true,
            // الرقم يُكتب مرة واحدة عند الإنشاء ولا يتغير أبداً (TEMP → الرقم الحقيقي قبل أول حفظ فقط)
            immutable: true,
        },
        table: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Table",
            required: false,
            default: null,
        },
        customerName: {
            type: String,
            default: null,
        },
        customerPhone: {
            type: String,
            default: null,
        },
        fulfillmentType: {
            type: String,
            enum: ["dine_in", "takeaway", "delivery"],
            default: "dine_in",
            index: true,
        },
        items: [orderItemSchema],
        status: {
            type: String,
            enum: ["draft", "confirmed", "pending", "preparing", "ready", "delivered", "cancelled", "awaiting_approval"], // confirmed: يخصم المخزون لكن لا يظهر في المطبخ — awaiting_approval: طلب عميل معلق بانتظار المراجعة
            default: "pending",
        },
        subtotal: {
            type: Number,
            required: [true, "المبلغ الفرعي مطلوب"],
            min: 0,
        },
        discount: {
            type: Number,
            default: 0,
            min: 0,
        },
        // الخصم الثابت التلقائي (من إعدادات المنشأة)
        fixedDiscount: {
            percentage: { type: Number, default: 0, min: 0, max: 100 },
            amount: { type: Number, default: 0, min: 0 },
            maxCap: { type: Number, default: 0, min: 0 }, // السقف الأقصى عند تطبيقه
        },
        finalAmount: {
            type: Number,
            required: true,
            min: 0,
        },
        totalCost: {
            type: Number,
            default: 0,
            min: 0,
        },
        notes: {
            type: String,
            default: null,
        },
        estimatedReadyTime: {
            type: Date,
            default: null,
        },
        actualReadyTime: {
            type: Date,
            default: null,
        },
        deliveredTime: {
            type: Date,
            default: null,
        },
        bill: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Bill",
            default: null,
        },
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Organization",
            required: true,
        },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: false,
            default: null,
        },
        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        preparedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        deliveredBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
    },
    {
        timestamps: true,
    }
);

// Add pre-validate hook to ensure order number is set before validation
orderSchema.pre("validate", function (next) {
    if (!this.orderNumber) {
        // Set a temporary value to pass validation
        this.orderNumber = "TEMP";
    }
    next();
});

// Combined pre-save hook for all operations
orderSchema.pre("save", async function (next) {
    try {
        // Generate order number for new orders that don't have one yet
        if (this.isNew && (!this.orderNumber || this.orderNumber === "TEMP")) {
            // Always use instanceId (set by controller) or call getInstanceId() directly
            let identifier = this.instanceId;
            if (!identifier) {
                identifier = await getInstanceId();
            }
            if (!identifier) {
                identifier = 'UNKNOWN';
            }
            // Dated daily format ORD-{instanceId}-{YYMMDD}-{seq} — التسلسل يبدأ من 001 كل يوم تلقائياً
            // لأن البادئة تشمل تاريخ اليوم، فأول أوردر في اليوم لا يجد سابقاً → 001.
            const now = new Date();
            const dateStr = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
            const prefix = `ORD-${identifier}-${dateStr}-`;

            // شفرة مسلسل الطلبات (إن ضبطتها المنشأة) — منفصلة عن شفرة الفواتير
            let cipher = null;
            try {
                if (this.organization) {
                    const orgDoc = await mongoose.model("Organization").findById(this.organization).select("numberingSettings").lean();
                    const raw = orgDoc?.numberingSettings?.orderSerialCipher;
                    if (raw) cipher = normalizeCipher(raw);
                }
            } catch {}

            let nextSeq;
            if (!cipher) {
                // Find max sequence for this identifier + today only using aggregation
                const result = await this.constructor.aggregate([
                    { $match: { orderNumber: { $regex: `^${prefix}\\d+$` } } },
                    { $addFields: { seq: { $toInt: { $arrayElemAt: [{ $split: ["$orderNumber", "-"] }, 3] } } } },
                    { $group: { _id: null, maxSeq: { $max: "$seq" } } }
                ]);
                nextSeq = (result[0]?.maxSeq || 0) + 1;
            } else {
                const docs = await this.constructor.find(
                    { orderNumber: { $regex: `^${escapeRegExp(prefix)}` } }
                ).select("orderNumber").lean();
                let max = 0;
                for (const d of docs) {
                    const tail = String(d.orderNumber || "").slice(prefix.length);
                    const dec = decodeSerial(tail, cipher);
                    const n = dec !== null ? parseInt(dec, 10) : 0;
                    if (Number.isFinite(n) && n > max) max = n;
                }
                nextSeq = max + 1;
            }
            this.orderNumber = `${prefix}${applyCipher(String(nextSeq), cipher)}`;
        }

        // Calculate item totals and subtotal
        if (this.items && this.items.length > 0) {
            this.subtotal = this.items.reduce((total, item) => {
                const itemTotal = item.price * item.quantity;
                item.itemTotal = itemTotal;
                return total + itemTotal;
            }, 0);
        }

        // Calculate final amount: subtotal - fixed discount - manual discount
        const fixedDisc = (this.fixedDiscount && this.fixedDiscount.amount) || 0;
        this.finalAmount = this.subtotal - fixedDisc - (this.discount || 0);

        // Update status timestamps
        if (this.isModified("status")) {
            const now = new Date();

            switch (this.status) {
                case "preparing":
                    // Calculate estimated ready time based on longest preparation time
                    if (this.items && this.items.length > 0) {
                        const maxPrepTime = Math.max(
                            ...this.items.map(
                                (item) => item.preparationTime || 5
                            )
                        );
                        this.estimatedReadyTime = new Date(
                            now.getTime() + maxPrepTime * 60000
                        );
                    }
                    break;
                case "ready":
                    this.actualReadyTime = now;
                    break;
                case "delivered":
                    this.deliveredTime = now;
                    break;
            }
        }

        next();
    } catch (error) {
        next(error);
    }
});

// Add post-save hook for logging
orderSchema.post("save", function (doc, next) {
    if (doc) {
    }
    next();
});

// Add post-save hook for error logging
orderSchema.post("save", function (error, doc, next) {
    if (error) {
    }
    next(error);
});

// Indexes for performance optimization
orderSchema.index({ orderNumber: 1 }, { unique: true });
orderSchema.index({ bill: 1 });
orderSchema.index({ table: 1 }); // Index for table field query performance

// Compound indexes for common query patterns
orderSchema.index({ organization: 1, status: 1, createdAt: -1 });
orderSchema.index({ organization: 1, table: 1, createdAt: -1 });
orderSchema.index({ organization: 1, createdAt: -1 });
orderSchema.index({ organization: 1, isDeleted: 1, createdAt: -1 }); // للتقارير المؤهلة حسب النطاق الزمني
orderSchema.index({ table: 1, status: 1 }); // Index for table-status queries
// فلتر المنيو (فواتير تحوي أصنافًا محددة) + بحث العملاء بالهاتف
orderSchema.index({ organization: 1, "items.menuItem": 1 });
orderSchema.index({ organization: 1, customerPhone: 1, createdAt: -1 });

// Soft delete fields - isDeleted, deletedAt, deletedBy
orderSchema.add({
    isDeleted: { type: Boolean, default: false, index: true },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
});
// Audit stamping: whoever saves/updates through an authenticated request
// becomes updatedBy (AsyncLocalStorage context, fail-open when absent).
orderSchema.pre("save", function (next) {
    stampUpdatedBy(this);
    next();
});
orderSchema.pre("findOneAndUpdate", function (next) {
    stampUpdatedBy(this);
    next();
});
// Apply sync middleware BEFORE creating the model
applySyncMiddleware(orderSchema, 'Order');
auditPlugin(orderSchema, 'orders');

// Invalidate order-list caches on ANY write to this collection — local or
// arriving through sync from another device. (Pre-hooks: fire even when the
// write is applied via Model.updateOne sync paths.)
orderSchema.pre("save", () => bumpVersion("orders"));
orderSchema.pre("findOneAndUpdate", () => bumpVersion("orders"));
orderSchema.pre("updateOne", () => bumpVersion("orders"));
orderSchema.pre("updateMany", () => bumpVersion("orders"));
orderSchema.pre("deleteOne", () => bumpVersion("orders"));
orderSchema.pre("deleteMany", () => bumpVersion("orders"));
orderSchema.pre("findOneAndDelete", () => bumpVersion("orders"));

// Create the model AFTER middleware is applied
const Order = mongoose.model("Order", orderSchema);

export default Order;

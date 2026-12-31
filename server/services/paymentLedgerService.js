import crypto from "crypto";
import PaymentLedger from "../models/PaymentLedger.js";
import Logger from "../middleware/logger.js";
import { round2 } from "../utils/money.js";

const MONEY_METHODS = new Set(["cash", "card", "transfer", "e_wallet"]);

/** يولّد مفتاح منع تكرار قويًا (fallback لو العميل لم يرسل مفتاحًا). */
export function newIdempotencyKey() {
    try {
        if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    } catch {}
    return `${Date.now()}-${crypto.randomBytes(8).toString("hex")}`;
}

/** تطبيع مفتاح العميل: نص غير فارغ بحد أقصى 128 حرفًا. */
export function normalizeIdempotencyKey(value) {
    if (typeof value !== "string") return null;
    const key = value.trim();
    if (!key) return null;
    return key.slice(0, 128);
}

/**
 * يسجّل حركة في السجل المالي غير القابل للتعديل.
 * لا يرمي أبدًا: فشل السجل لا يجب أن يفشل الدفعة نفسها (تُسجَّل في الفاتورة).
 * التكرار بنفس المفتاح يُتجاهل بصمت (idempotent).
 */
export async function recordLedgerEntry({
    organization,
    bill = null,
    billNumber = null,
    order = null,
    session = null,
    kind = "payment",
    source = "full",
    amount,
    method = "cash",
    drawer = "safe",
    user = null,
    userName = null,
    deviceId = null,
    paidBefore = 0,
    paidAfter = 0,
    remainingAfter = 0,
    reference = null,
    reason = null,
    idempotencyKey = null,
    meta = null,
} = {}) {
    try {
        if (!organization) return null;
        const value = round2(Math.abs(Number(amount) || 0));
        if (!(value > 0)) return null;
        const normalizedMethod = MONEY_METHODS.has(method) ? method : method === "adjustment" ? "adjustment" : "other";
        // أثر الدرج النقدي فقط (لا يشمل الكارت/التحويل/المحفظة).
        const cashImpact = kind !== "adjustment" && normalizedMethod === "cash";
        const signedAmount = kind === "refund" ? -value : value;

        return await PaymentLedger.create({
            organization,
            bill,
            billNumber,
            order,
            session,
            kind,
            source,
            amount: value,
            signedAmount,
            method: normalizedMethod,
            drawer,
            cashImpact,
            user,
            userName,
            deviceId,
            paidBefore: round2(paidBefore),
            paidAfter: round2(paidAfter),
            remainingAfter: round2(remainingAfter),
            reference: reference || null,
            reason: reason || null,
            idempotencyKey: normalizeIdempotencyKey(idempotencyKey),
            meta,
        });
    } catch (error) {
        // 11000 = مفتاح مكرر: حركة مسجّلة فعلًا، تجاهل بهدوء.
        if (error?.code !== 11000) {
            Logger.warn(`[PaymentLedger] تعذّر تسجيل حركة ${kind} للفاتورة ${billNumber || bill}: ${error.message}`);
        }
        return null;
    }
}

export default { recordLedgerEntry, newIdempotencyKey, normalizeIdempotencyKey };

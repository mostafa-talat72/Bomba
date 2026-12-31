import { describe, it, expect } from "vitest";
import mongoose from "mongoose";
import {
    mergeEntryArrays,
    mergeItemPayments,
    mergeSessionPayments,
    mergeBillPayload,
    recomputeBillMoneyInPlace,
} from "../billPaymentMerge.js";
import Bill from "../../models/Bill.js";

const oid = () => new mongoose.Types.ObjectId();
const T1 = new Date("2026-11-01T10:00:00Z");
const T2 = new Date("2026-11-01T10:00:05Z");
const T3 = new Date("2026-11-01T10:00:10Z");

describe("mergeEntryArrays — اتحاد الحركات المالية", () => {
    it("يجمع حركات بمفاتيح مختلفة (المال لا يُسقط)", () => {
        const local = [{ _id: oid(), idempotencyKey: "a", amount: 10, timestamp: T1 }];
        const incoming = [{ _id: oid(), idempotencyKey: "b", amount: 20, timestamp: T2 }];
        const { merged, added } = mergeEntryArrays(local, incoming, false);
        expect(merged).toHaveLength(2);
        expect(added).toBe(1);
        expect(merged.reduce((s, e) => s + e.amount, 0)).toBe(30);
    });

    it("يزيل تكرار نفس المفتاح", () => {
        const e = { _id: oid(), idempotencyKey: "a", amount: 10, timestamp: T1 };
        const { merged, added } = mergeEntryArrays([e], [{ ...e }], true);
        expect(merged).toHaveLength(1);
        expect(added).toBe(0);
    });

    it("نفس المفتاح: الأحدث زمنيًا يفوز (تعديل دفعة)", () => {
        const local = [{ idempotencyKey: "a", amount: 100, timestamp: T1 }];
        const incoming = [{ idempotencyKey: "a", amount: 80, timestamp: T2 }];
        const { merged, updated } = mergeEntryArrays(local, incoming, false);
        expect(merged).toHaveLength(1);
        expect(merged[0].amount).toBe(80);
        expect(updated).toBe(1);
    });

    it("التعادل الزمني يُحسم لصالح المستند الأحدث", () => {
        const local = [{ idempotencyKey: "a", amount: 100, timestamp: T1 }];
        const incoming = [{ idempotencyKey: "a", amount: 80, timestamp: T1 }];
        expect(mergeEntryArrays(local, incoming, true).merged[0].amount).toBe(80);
        expect(mergeEntryArrays(local, incoming, false).merged[0].amount).toBe(100);
    });

    it("يرتد إلى _id عند غياب idempotencyKey", () => {
        const id = oid();
        const { merged } = mergeEntryArrays([{ _id: id, amount: 5 }], [{ _id: id.toString(), amount: 5 }], false);
        expect(merged).toHaveLength(1);
    });

    it("الحركات القديمة بلا مفاتيح: إزالة تكرار بالبصمة", () => {
        const legacy = { amount: 7, method: "cash", timestamp: T1.toISOString() };
        const { merged, added } = mergeEntryArrays([{ ...legacy, timestamp: T1 }], [legacy], false);
        expect(merged).toHaveLength(1);
        expect(added).toBe(0);
    });

    it("ترتيب حتمي بغض النظر عن اتجاه الدمج", () => {
        const a = [{ idempotencyKey: "a", amount: 1, timestamp: T1 }];
        const b = [{ idempotencyKey: "b", amount: 2, timestamp: T2 }];
        const ab = mergeEntryArrays(a, b, true).merged.map((e) => e.idempotencyKey);
        const ba = mergeEntryArrays(b, a, false).merged.map((e) => e.idempotencyKey);
        expect(ab).toEqual(ba);
    });
});

describe("mergeItemPayments — بنود الأصناف", () => {
    const mkItem = (overrides = {}) => ({
        _id: oid(),
        orderId: oid(),
        itemId: "line-1",
        itemName: "شاي",
        quantity: 2,
        pricePerUnit: 10,
        totalPrice: 20,
        paidQuantity: 0,
        paidAmount: 0,
        isPaid: false,
        paymentHistory: [],
        ...overrides,
    });

    it("يجمع بنودًا مختلفة", () => {
        const { merged, added } = mergeItemPayments([mkItem()], [mkItem({ itemId: "line-2" })], false, []);
        expect(merged).toHaveLength(2);
        expect(added).toBe(1);
    });

    it("نفس البند: يدمج السجلين ويعيد حساب المدفوع", () => {
        const id = oid();
        const orderId = oid();
        const local = mkItem({
            _id: id, orderId, paidQuantity: 1, paidAmount: 10, paidAt: T1,
            paymentHistory: [{ _id: oid(), idempotencyKey: "h1", quantity: 1, amount: 10, paidAt: T1, method: "cash" }],
        });
        const incoming = mkItem({
            _id: id, orderId, paidQuantity: 2, paidAmount: 20, paidAt: T2,
            paymentHistory: [{ _id: oid(), idempotencyKey: "h2", quantity: 1, amount: 10, paidAt: T2, method: "card" }],
        });
        const { merged } = mergeItemPayments([local], [incoming], true, []);
        expect(merged).toHaveLength(1);
        expect(merged[0].paymentHistory).toHaveLength(2);
        expect(merged[0].paidAmount).toBe(20);
        expect(merged[0].paidQuantity).toBe(2);
        expect(merged[0].isPaid).toBe(true);
    });

    it("يسقف الكمية عند تعديل ناقص (سجل قديم أكبر من الكمية)", () => {
        const item = mkItem({
            quantity: 1, totalPrice: 10, paidQuantity: 1, paidAmount: 20,
            paymentHistory: [{ _id: oid(), quantity: 2, amount: 20, paidAt: T1, method: "cash" }],
        });
        const { merged } = mergeItemPayments([], [item], true, []);
        expect(merged[0].paidAmount).toBe(10);
        expect(merged[0].paidQuantity).toBe(1);
    });

    it("يزيل تكرار سطر الطلب (تهيئة مستقلة بمعرّفَي _id مختلفين)", () => {
        const orderId = oid();
        const a = mkItem({ orderId, paymentHistory: [{ _id: oid(), idempotencyKey: "h1", quantity: 1, amount: 10, paidAt: T1, method: "cash" }] });
        const b = mkItem({ orderId, paymentHistory: [{ _id: oid(), idempotencyKey: "h2", quantity: 1, amount: 10, paidAt: T2, method: "cash" }] });
        const { merged } = mergeItemPayments([a], [b], true, []);
        expect(merged).toHaveLength(1);
        expect(merged[0].paymentHistory).toHaveLength(2);
        expect(merged[0].paidAmount).toBe(20);
    });

    it("لا يُحيي أصناف طلب محذوف (مفتاح استرداد الحذف)", () => {
        const orderId = oid();
        const resurrected = mkItem({ orderId, paidAmount: 10, paidQuantity: 1 });
        const refunds = [{ _id: oid(), amount: 10, idempotencyKey: `order-delete-refund-${orderId.toString()}` }];
        const { merged } = mergeItemPayments([], [resurrected], false, refunds);
        expect(merged).toHaveLength(0);
    });
});

describe("mergeSessionPayments — الجلسات", () => {
    it("نفس الجلسة: يدمج الدفعات ويعيد حساب المتبقي", () => {
        const sessionId = oid();
        const local = {
            _id: oid(), sessionId, sessionCost: 100, paidAmount: 40, remainingAmount: 60,
            payments: [{ _id: oid(), idempotencyKey: "s1", amount: 40, paidAt: T1, method: "cash" }],
        };
        const incoming = {
            _id: oid(), sessionId, sessionCost: 100, paidAmount: 30, remainingAmount: 70,
            payments: [{ _id: oid(), idempotencyKey: "s2", amount: 30, paidAt: T2, method: "cash" }],
        };
        const { merged } = mergeSessionPayments([local], [incoming], false);
        expect(merged).toHaveLength(1);
        expect(merged[0].payments).toHaveLength(2);
        expect(merged[0].paidAmount).toBe(70);
        expect(merged[0].remainingAmount).toBe(30);
    });

    it("يجمع جلسات مختلفة", () => {
        const mk = (sid) => ({ _id: oid(), sessionId: sid, sessionCost: 50, paidAmount: 0, remainingAmount: 50, payments: [] });
        const { merged, added } = mergeSessionPayments([mk(oid())], [mk(oid())], false);
        expect(merged).toHaveLength(2);
        expect(added).toBe(1);
    });
});

describe("mergeBillPayload — دمج نسخة الفاتورة", () => {
    const baseBill = (overrides = {}) => ({
        _id: oid(),
        organization: oid(),
        total: 100,
        paid: 0,
        remaining: 100,
        status: "draft",
        updatedAt: T1,
        payments: [],
        paymentHistory: [],
        refunds: [],
        itemPayments: [],
        sessionPayments: [],
        ...overrides,
    });

    it("دفعات متزامنة من جهازين لا تُسقط (union للسجلات الخمسة)", () => {
        const orderId = oid();
        const local = baseBill({
            updatedAt: T2,
            paymentHistory: [{ _id: oid(), idempotencyKey: "u1", amount: 30, type: "partial-items", method: "cash", timestamp: T1 }],
            itemPayments: [{
                _id: oid(), orderId, itemId: "i1", itemName: "شاي", quantity: 3, pricePerUnit: 10, totalPrice: 30,
                paidQuantity: 1, paidAmount: 10, paidAt: T1,
                paymentHistory: [{ _id: oid(), idempotencyKey: "h1", quantity: 1, amount: 10, paidAt: T1, method: "cash" }],
            }],
        });
        const incoming = baseBill({
            updatedAt: T1, // أقدم — LWW القديم كان سيسقط دفعة الجهاز المحلي
            paymentHistory: [{ _id: oid(), idempotencyKey: "u2", amount: 20, type: "partial-items", method: "card", timestamp: T2 }],
            itemPayments: [{
                _id: oid(), orderId, itemId: "i2", itemName: "قهوة", quantity: 2, pricePerUnit: 10, totalPrice: 20,
                paidQuantity: 2, paidAmount: 20, paidAt: T2,
                paymentHistory: [{ _id: oid(), idempotencyKey: "h2", quantity: 2, amount: 20, paidAt: T2, method: "card" }],
            }],
        });
        const { doc, added } = mergeBillPayload(local, incoming, false);
        expect(doc.paymentHistory).toHaveLength(2);
        expect(doc.itemPayments).toHaveLength(2);
        expect(added).toBeGreaterThanOrEqual(2);
        expect(doc.total).toBe(100); // الحقول غير المالية لا تتراجع
    });

    it("النسخة الأحدث تفوز في الحقول غير المالية", () => {
        const local = baseBill({ total: 100, notes: "قديم", updatedAt: T1 });
        const incoming = baseBill({ total: 150, notes: "جديد", updatedAt: T2 });
        const { doc } = mergeBillPayload(local, incoming, true);
        expect(doc.total).toBe(150);
        expect(doc.notes).toBe("جديد");
    });

    it("payload جزئي: المصفوفات غير الموجودة تبقى محلية", () => {
        const local = baseBill({
            payments: [{ _id: oid(), idempotencyKey: "p1", amount: 50, type: "full", method: "cash", timestamp: T1 }],
            itemPayments: [{ _id: oid(), orderId: oid(), itemId: "i1", itemName: "شاي", quantity: 1, pricePerUnit: 10, totalPrice: 10, paidAmount: 0, paidQuantity: 0, paymentHistory: [] }],
        });
        const partial = { _id: local._id, updatedAt: T2, payments: [{ _id: oid(), idempotencyKey: "p2", amount: 25, type: "full", method: "card", timestamp: T2 }] };
        const { doc } = mergeBillPayload(local, partial, true);
        expect(doc.payments).toHaveLength(2);
        expect(doc.itemPayments).toHaveLength(1); // لم يمسحها payload الجزئي
    });

    it("مصفوفة واردة فارغة لا تمحُ السجل المحلي", () => {
        const local = baseBill({
            paymentHistory: [{ _id: oid(), idempotencyKey: "u1", amount: 30, type: "full", method: "cash", timestamp: T1 }],
        });
        const incoming = baseBill({ updatedAt: T2, paymentHistory: [] });
        const { doc } = mergeBillPayload(local, incoming, true);
        expect(doc.paymentHistory).toHaveLength(1);
    });
});

describe("recomputeBillMoneyInPlace — إعادة الحساب بدون save", () => {
    const mkDoc = (overrides = {}) => ({
        _id: oid(),
        organization: oid(),
        billType: "cafe",
        total: 100,
        paid: 0,
        remaining: 100,
        status: "draft",
        payments: [],
        paymentHistory: [],
        refunds: [],
        itemPayments: [],
        sessionPayments: [],
        ...overrides,
    });

    it("partial عندما مدفوع < الإجمالي", () => {
        const doc = mkDoc({
            itemPayments: [{ _id: oid(), orderId: oid(), itemId: "i1", itemName: "شاي", quantity: 6, pricePerUnit: 10, totalPrice: 60, paidAmount: 60, paidQuantity: 6, paymentHistory: [] }],
        });
        expect(recomputeBillMoneyInPlace(doc)).toBe(true);
        expect(doc.paid).toBe(60);
        expect(doc.remaining).toBe(40);
        expect(doc.status).toBe("partial");
    });

    it("paid عندما اكتمل المبلغ", () => {
        const doc = mkDoc({
            itemPayments: [{ _id: oid(), orderId: oid(), itemId: "i1", itemName: "شاي", quantity: 10, pricePerUnit: 10, totalPrice: 100, paidAmount: 100, paidQuantity: 10, paymentHistory: [] }],
        });
        recomputeBillMoneyInPlace(doc);
        expect(doc.paid).toBe(100);
        expect(doc.remaining).toBe(0);
        expect(doc.status).toBe("paid");
    });

    it("الرصيد يُحتسب والاسترداد يُخصم", () => {
        const doc = mkDoc({
            itemPayments: [{ _id: oid(), orderId: oid(), itemId: "i1", itemName: "شاي", quantity: 8, pricePerUnit: 10, totalPrice: 80, paidAmount: 80, paidQuantity: 8, paymentHistory: [] }],
            payments: [{ _id: oid(), amount: 20, method: "adjustment", type: "credit-from-deleted-items", user: oid(), timestamp: T1 }],
            refunds: [{ _id: oid(), amount: 30, method: "cash", user: oid(), timestamp: T2 }],
        });
        recomputeBillMoneyInPlace(doc);
        expect(doc.paid).toBe(70); // 80 + 20 - 30
        expect(doc.remaining).toBe(30);
        expect(doc.status).toBe("partial");
    });

    it("لا يغيّر حالة الملغي", () => {
        const doc = mkDoc({ status: "cancelled" });
        recomputeBillMoneyInPlace(doc);
        expect(doc.status).toBe("cancelled");
        expect(doc.paid).toBe(0);
    });

    it("مسودة عندما لا دفعات", () => {
        const doc = mkDoc();
        recomputeBillMoneyInPlace(doc);
        expect(doc.paid).toBe(0);
        expect(doc.status).toBe("draft");
    });
});
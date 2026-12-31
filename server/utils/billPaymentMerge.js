/**
 * دمج أموال الفواتير عند مزامنة LAN (بدل آخر كتابة تفوز).
 *
 * المشكلة: جهازان يدفعان نفس الفاتورة في نفس اللحظة — كل جهاز يرسل نسخته
 * الكاملة، وLWW يُسقط دفعة الجهاز الآخر (مال مقبوض يختفي من الفاتورة).
 *
 * الحل: اتحاد (union) سجلات المال الخمسة بمفتاح idempotencyKey (أو _id):
 *   payments[] / paymentHistory[] / refunds[] /
 *   itemPayments[].paymentHistory[] / sessionPayments[].payments[]
 * نفس المفتاح = نفس الحركة: تُعتمد الأحدث زمنياً، والتعادل يُحسم لصالح
 * المستند الأحدث (updatedAt). الحقول غير المالية (total/notes/orders...)
 * تبقى بسياسة LWW العادية. بعد الدمج يُعاد حساب paid/remaining/status
 * عبر Bill.hydrate + calculateRemainingAmount بدون save (لا hooks ولا إعادة بث).
 *
 * حماية من "إحياء" أصناف طلب محذوف: اتحاد itemPayments قد يُرجع أصنافاً
 * حذفها جهاز آخر (نسخة قديمة تصل متأخرة). تُستبعد الأصناف التي يوجد في
 * refunds[] مفتاح حذفها الحتمي `order-delete-refund-<orderId>` (مرحلة 3).
 *
 * الكتابة عبر raw driver (updateOne) فلا تمر بـ sync middleware ولا يُعاد
 * بث الناتج — التقارب يحدث لأن كل جهاز يدمج دفعات الجميع (اتحاد تجميعي).
 */
import mongoose from "mongoose";
import Logger from "../middleware/logger.js";
import { round2 } from "./money.js";

const HEX24 = /^[a-f0-9]{24}$/i;
const DELETE_REFUND_PREFIX = "order-delete-refund-";

function idStr(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === "string") return v || null;
    if (typeof v === "object") {
        if (typeof v.$oid === "string") return v.$oid;
        if (v._bsontype === "ObjectId" && typeof v.toString === "function") return v.toString();
    }
    if (typeof v.toString === "function") {
        const s = v.toString();
        return s && s !== "[object Object]" ? s : null;
    }
    return String(v);
}

/** مفتاح الحركة: idempotencyKey أولًا ثم _id (mongoose يولّد _id لكل subdoc). */
function entryKey(entry) {
    if (!entry || typeof entry !== "object") return null;
    const ik = entry.idempotencyKey;
    if (typeof ik === "string" && ik.trim()) return `ik:${ik.trim()}`;
    const id = idStr(entry._id);
    if (id) return `id:${id}`;
    return null;
}

function timeOf(value) {
    if (!value) return 0;
    const t = new Date(value).getTime();
    return Number.isNaN(t) ? 0 : t;
}

/** أحدث زمن على الحركة (paidAt للدفعات الجزئية، timestamp للسجلات). */
function entryTime(entry) {
    if (!entry || typeof entry !== "object") return 0;
    return Math.max(timeOf(entry.paidAt), timeOf(entry.timestamp), timeOf(entry.createdAt));
}

/** بصمة مستقرة للحركات القديمة بلا مفاتيح (تواريخ/ObjectIds تُوحَّد نصيًا). */
function stableSig(entry) {
    try {
        return JSON.stringify(entry, (_k, v) => {
            if (v instanceof Date) return v.toISOString();
            if (v && typeof v === "object") {
                if (typeof v.$oid === "string") return v.$oid;
                if (v._bsontype === "ObjectId") return String(v);
            }
            return v;
        });
    } catch {
        return String(entry);
    }
}

/**
 * اتحاد مصفوفتي حركات بمفتاح idempotencyKey/_id.
 * - مفتاح مختلف → الحركتان معًا (المال لا يُسقط أبدًا).
 * - نفس المفتاح → الأحدث زمنيًا؛ التعادل لصالح المستند الأحدث (incomingNewer).
 * - بلا مفتاح (بيانات قديمة) → إزالة تكرار بالبصمة المستقرة.
 * الناتج مرتب زمنياً ثم بالمفتاح — تقارب حتمي بغض النظر عن اتجاه الدمج.
 */
export function mergeEntryArrays(localArr, incomingArr, incomingNewer = false) {
    const local = Array.isArray(localArr) ? localArr : [];
    const incoming = Array.isArray(incomingArr) ? incomingArr : [];
    const byKey = new Map();
    const keylessSigs = new Set();
    const keyless = [];
    let added = 0;
    let updated = 0;

    const pushKeyless = (e) => {
        const sig = stableSig(e);
        if (keylessSigs.has(sig)) return false;
        keylessSigs.add(sig);
        keyless.push(e);
        return true;
    };

    for (const e of local) {
        if (!e || typeof e !== "object") continue;
        const k = entryKey(e);
        if (k) byKey.set(k, e);
        else pushKeyless(e);
    }
    for (const e of incoming) {
        if (!e || typeof e !== "object") continue;
        const k = entryKey(e);
        if (!k) {
            if (pushKeyless(e)) added++;
            continue;
        }
        const prev = byKey.get(k);
        if (!prev) {
            byKey.set(k, e);
            added++;
            continue;
        }
        const lt = entryTime(prev);
        const it = entryTime(e);
        if (it > lt || (it === lt && incomingNewer)) {
            byKey.set(k, e);
            updated++;
        }
    }

    const decorated = [...byKey.entries()].map(([k, e]) => ({ e, t: entryTime(e), k }));
    for (const e of keyless) decorated.push({ e, t: entryTime(e), k: `sig:${stableSig(e)}` });
    decorated.sort((a, b) => (a.t - b.t) || (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
    return { merged: decorated.map((d) => d.e), added, updated };
}

/** إعادة حساب بند صنف من سجله المدموج (مع سقف الكمية — تعديل كمية ناقص). */
function recomputeItemFromHistory(item) {
    const hist = Array.isArray(item.paymentHistory) ? item.paymentHistory : [];
    if (hist.length === 0) return item;
    let amt = 0;
    let qty = 0;
    let lastPaidAt = null;
    let lastT = 0;
    for (const h of hist) {
        amt += Number(h.amount) || 0;
        qty += Number(h.quantity) || 0;
        const t = timeOf(h.paidAt);
        if (t > lastT) { lastT = t; lastPaidAt = h.paidAt; }
    }
    // سقف الكمية: سجل قديم أكبر من الكمية المعدّلة لا يُضاعف المدفوع.
    const totalQty = Number(item.quantity) || 0;
    if (totalQty > 0 && qty > totalQty + 0.001) {
        amt *= totalQty / qty;
        qty = totalQty;
    }
    item.paidAmount = round2(amt);
    item.paidQuantity = Math.round(qty * 1000) / 1000;
    item.isPaid = item.paidQuantity >= totalQty - 0.001;
    if (lastPaidAt) item.paidAt = lastPaidAt;
    return item;
}

function lineKeyOf(item) {
    const oid = idStr(item.orderId);
    const iid = item.itemId === null || item.itemId === undefined ? null : String(item.itemId);
    if (!oid || !iid) return null;
    return `${oid}|${iid}`;
}

/**
 * اتحاد itemPayments بمفتاح _id، ثم بمفتاح السطر (orderId|itemId) منعًا
 * لتكرار نسختَي تهيئة لنفس الصنف. نفس البند → دمج السجلين وإعادة الحساب.
 * في النهاية تُستبعد أصناف الطلبات المحذوفة (مفاتيح استرداد الحذف).
 */
export function mergeItemPayments(localArr, incomingArr, incomingNewer, mergedRefunds = []) {
    const local = Array.isArray(localArr) ? localArr : [];
    const incoming = Array.isArray(incomingArr) ? incomingArr : [];
    const byId = new Map();
    const noId = [];
    let added = 0;
    let updated = 0;

    const absorb = (prev, next) => {
        const lt = entryTime(prev);
        const it = entryTime(next);
        const base = (it > lt || (it === lt && incomingNewer)) ? { ...next } : { ...prev };
        const r = mergeEntryArrays(prev.paymentHistory, next.paymentHistory, incomingNewer);
        base.paymentHistory = r.merged;
        added += r.added;
        updated += r.updated;
        return recomputeItemFromHistory(base);
    };

    for (const item of local) {
        if (!item || typeof item !== "object") continue;
        const id = idStr(item._id);
        if (id) byId.set(id, item);
        else noId.push(item);
    }
    for (const item of incoming) {
        if (!item || typeof item !== "object") continue;
        const id = idStr(item._id);
        if (!id) { noId.push(recomputeItemFromHistory({ ...item })); added++; continue; }
        const prev = byId.get(id);
        if (!prev) { byId.set(id, recomputeItemFromHistory({ ...item })); added++; continue; }
        byId.set(id, absorb(prev, item));
        updated++;
    }

    // إزالة تكرار سطر الطلب (تهيئة مستقلة على جهازين لنفس الصنف).
    const byLine = new Map();
    const out = [];
    for (const item of [...byId.values(), ...noId]) {
        const lk = lineKeyOf(item);
        if (!lk) { out.push(item); continue; }
        const prev = byLine.get(lk);
        if (!prev) { byLine.set(lk, item); continue; }
        byLine.set(lk, absorb(prev, item));
    }
    out.push(...byLine.values());

    // منع إحياء أصناف طلب محذوف: الاسترداد الحتمي دليل الحذف.
    const deletedOrders = new Set();
    for (const r of Array.isArray(mergedRefunds) ? mergedRefunds : []) {
        const k = r && typeof r.idempotencyKey === "string" ? r.idempotencyKey : "";
        if (k.startsWith(DELETE_REFUND_PREFIX)) deletedOrders.add(k.slice(DELETE_REFUND_PREFIX.length));
    }
    const filtered = deletedOrders.size
        ? out.filter((item) => !deletedOrders.has(idStr(item.orderId)))
        : out;
    return { merged: filtered, added, updated };
}

function sessionKeyOf(s) {
    return idStr(s.sessionId) || idStr(s._id);
}

function sessionTime(s) {
    let t = 0;
    for (const p of Array.isArray(s.payments) ? s.payments : []) t = Math.max(t, timeOf(p && p.paidAt));
    return t;
}

/** اتحاد sessionPayments بمفتاح sessionId — دمج الدفعات وإعادة حساب المتبقي. */
export function mergeSessionPayments(localArr, incomingArr, incomingNewer = false) {
    const local = Array.isArray(localArr) ? localArr : [];
    const incoming = Array.isArray(incomingArr) ? incomingArr : [];
    const byKey = new Map();
    let added = 0;
    let updated = 0;

    const absorb = (prev, next) => {
        const base = (sessionTime(next) > sessionTime(prev) || (sessionTime(next) === sessionTime(prev) && incomingNewer))
            ? { ...next } : { ...prev };
        const r = mergeEntryArrays(prev.payments, next.payments, incomingNewer);
        base.payments = r.merged;
        added += r.added;
        updated += r.updated;
        const paid = round2(r.merged.reduce((sum, p) => sum + (Number(p.amount) || 0), 0));
        const cost = Number(base.sessionCost) || 0;
        base.paidAmount = paid;
        base.remainingAmount = round2(Math.max(0, cost - paid));
        if ("isPaid" in base) base.isPaid = base.remainingAmount <= 0.005;
        return base;
    };

    for (const s of local) {
        if (!s || typeof s !== "object") continue;
        const k = sessionKeyOf(s);
        if (k) byKey.set(k, s);
    }
    for (const s of incoming) {
        if (!s || typeof s !== "object") continue;
        const k = sessionKeyOf(s);
        if (!k) continue;
        const prev = byKey.get(k);
        if (!prev) { byKey.set(k, s); added++; continue; }
        byKey.set(k, absorb(prev, s));
        updated++;
    }
    return { merged: [...byKey.values()], added, updated };
}

/**
 * دمج نسخة واردة (كاملة أو جزئية $set) مع النسخة المحلية.
 * incomingNewer: هل updatedAt الوارد >= المحلي؟ (LWW للحقول غير المالية).
 * المصفوفات المالية تُدمج دائمًا حتى لو النسخة أقدم — المال لا يُسقط.
 */
export function mergeBillPayload(existing, payload, incomingNewer = false) {
    const base = incomingNewer ? { ...existing, ...payload } : { ...existing };
    const stats = { added: 0, updated: 0 };

    const mergeFlat = (field) => {
        if (!Array.isArray(payload[field])) return;
        const r = mergeEntryArrays(existing[field], payload[field], incomingNewer);
        base[field] = r.merged;
        stats.added += r.added;
        stats.updated += r.updated;
    };
    mergeFlat("payments");
    mergeFlat("paymentHistory");
    mergeFlat("refunds");

    if (Array.isArray(payload.itemPayments)) {
        const r = mergeItemPayments(existing.itemPayments, payload.itemPayments, incomingNewer, base.refunds);
        base.itemPayments = r.merged;
        stats.added += r.added;
        stats.updated += r.updated;
    }
    if (Array.isArray(payload.sessionPayments)) {
        const r = mergeSessionPayments(existing.sessionPayments, payload.sessionPayments, incomingNewer);
        base.sessionPayments = r.merged;
        stats.added += r.added;
        stats.updated += r.updated;
    }
    return { doc: base, ...stats };
}

/**
 * إعادة حساب paid/remaining/status على المستند المدموج (بدون save).
 * hydrate لا يشغّل hooks؛ الحالة تُشتق بنفس منطق الفرع الاحتياطي في pre-save.
 * best-effort: لو الموديل غير مسجل نحتفظ بقيم المستند كما هي.
 */
export function recomputeBillMoneyInPlace(doc) {
    try {
        const Bill = mongoose.model("Bill");
        const hydrated = Bill.hydrate(doc);
        hydrated.calculateRemainingAmount();
        doc.paid = hydrated.paid;
        doc.remaining = hydrated.remaining;
        if (doc.status !== "cancelled") {
            const total = Number(doc.total) || 0;
            if (hydrated.remaining <= 0.01 && hydrated.paid > 0) doc.status = "paid";
            else if (hydrated.paid > 0 && hydrated.paid < total) doc.status = "partial";
            else if (hydrated.paid === 0) doc.status = "draft";
        }
        return true;
    } catch (e) {
        Logger.warn(`[LanMerge] تعذر إعادة حساب أموال الفاتورة ${idStr(doc && doc._id)}: ${e.message}`);
        return false;
    }
}

/**
 * نقطة التطبيق المشتركة لمسارات LAN: تدمج وتعيد الحساب وتكتب raw updateOne.
 * existing=null → لا شيء محلي؛ يكتب الوارد كما هو (upsert).
 */
export async function applyMergedBill(collection, existing, payload, { upsert = true } = {}) {
    const incomingNewer =
        new Date(payload && payload.updatedAt || 0).getTime() >=
        new Date(existing && existing.updatedAt || 0).getTime();
    const { doc, added, updated } = mergeBillPayload(existing || {}, payload, incomingNewer);
    recomputeBillMoneyInPlace(doc);
    const { _id, ...rest } = doc;
    await collection.updateOne({ _id }, { $set: rest }, { upsert });
    if (added || updated) {
        Logger.info(`[LanMerge] bills:${idStr(_id)} دمج ${added} حركة جديدة و${updated} محدثة (paid=${doc.paid})`);
    }
    return { doc, added, updated };
}

export default {
    mergeEntryArrays,
    mergeItemPayments,
    mergeSessionPayments,
    mergeBillPayload,
    recomputeBillMoneyInPlace,
    applyMergedBill,
};
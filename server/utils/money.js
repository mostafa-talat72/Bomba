/**
 * سياسة النقود الموحّدة (single source of truth) لكل حسابات الفواتير والدفعات.
 *
 * القواعد:
 * 1) أي مبلغ مالي (إجمالي/مدفوع/متبقي/خصم/دفعة) يُخزَّن بمنزلتين عشريتين
 *    عبر round2 — ولا يُقارن أبدًا بـ === بل بـ moneyEquals (هامش MONEY_EPSILON).
 * 2) تكلفة الجلسة (بلايستيشن/كمبيوتر) تُقرَّب للجنيه الكامل عبر roundSessionCost
 *    (عادة السوق المصري) — قاعدة صريحة في مكان واحد.
 * 3) نسبة الخصم تُحسب عبر percentAmount ثم تُقرَّب لمنزلتين.
 * 4) فرق تقريب الكاشير (نصف جنيه/جنيه) لا يتجاوز POS_ROUNDING_MAX ويُسوّى
 *    كـ "رصيد تقريب" على الفاتورة، لا كدفعة نقدية.
 */
export const MONEY_DECIMALS = 2;
export const MONEY_EPSILON = 0.005;
export const POS_ROUNDING_MAX = 0.5;

const toFinite = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
};

/** تقريب مبلغ لمنزلتين عشريتين (بدون انحياز الفاصلة العائمة). */
export function round2(value) {
    const n = toFinite(value);
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** تقريب مبلغ للجنيه الكامل — سياسة تكلفة الجلسات. */
export function roundSessionCost(value) {
    const n = toFinite(value);
    return Math.round(n);
}

/** مبلغ نسبة مئوية من أساس (خصم) بمنزلتين. */
export function percentAmount(base, percent) {
    const b = round2(base);
    const p = Math.min(100, Math.max(0, toFinite(percent)));
    return round2((b * p) / 100);
}

/** مبلغ غير سالب بمنزلتين. */
export function normalizeMoney(value) {
    return round2(Math.max(0, toFinite(value)));
}

/** قصّ مبلغ داخل حدود بمنزلتين. */
export function clampMoney(value, min = 0, max = Number.POSITIVE_INFINITY) {
    const n = toFinite(value);
    return round2(Math.min(Math.max(n, toFinite(min)), toFinite(max)));
}

/** مقارنة مبالغ بهامش نصف قرش. */
export function moneyEquals(a, b, epsilon = MONEY_EPSILON) {
    return Math.abs(round2(a) - round2(b)) <= epsilon;
}

/** هل المبلغ يغطي المطلوب (مع هامش)؟ */
export function coversAmount(paid, due, epsilon = MONEY_EPSILON) {
    return round2(paid) + epsilon >= round2(due);
}

export default {
    MONEY_DECIMALS,
    MONEY_EPSILON,
    POS_ROUNDING_MAX,
    round2,
    roundSessionCost,
    percentAmount,
    normalizeMoney,
    clampMoney,
    moneyEquals,
    coversAmount,
};

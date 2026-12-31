import { round2, POS_ROUNDING_MAX, moneyEquals } from './money.js';

/**
 * تخطيط دفعة على فاتورة — الخادم هو مصدر الحقيقة.
 * لا يُقبل أي مبلغ إلا بعد التحقق من المتبقي المحسوب على الخادم،
 * ولا يُسمح بأي "دفعة" تجعل المدفوع أكبر من الإجمالي.
 *
 * settleIntent: إشارة (غير موثوقة) من العميل أنه يريد تسوية الفاتورة بالكامل.
 * تُستخدم فقط للسماح بفرق تقريب الكاشير (حتى POS_ROUNDING_MAX) كرصيد تقريب.
 *
 * يُعيد:
 *  ok               نجاح التخطيط
 *  code             INVALID_AMOUNT | ALREADY_PAID | CONFLICT | SHORT_OF_DUE
 *  message          رسالة عربية جاهزة للعرض
 *  due              المتبقي على الخادم قبل الدفعة
 *  appliedAmount    المبلغ النقدي الذي سيُسجَّل فعلًا (لا يتجاوز المتبقي)
 *  roundingCredit   فرق تقريب يُضاف كرصيد تسوية (ليس نقدًا)
 *  change           الزيادة النقدية التي تُرد للعميل (لم تُسجَّل)
 *  settled          هل تصبح الفاتورة مسددة بعد هذه الدفعة؟
 */
export function planPayment({ amount, due, settleIntent = false, maxRounding = POS_ROUNDING_MAX } = {}) {
    const remaining = round2(Math.max(0, Number(due) || 0));
    const requested = round2(Number(amount) || 0);
    const roundingLimit = round2(Math.max(0, Number(maxRounding) || 0));

    if (!(requested > 0)) {
        return {
            ok: false,
            code: 'INVALID_AMOUNT',
            message: 'مبلغ الدفع يجب أن يكون أكبر من صفر',
            due: remaining,
        };
    }

    if (remaining <= 0) {
        return {
            ok: false,
            code: 'ALREADY_PAID',
            message: 'الفاتورة مدفوعة بالكامل بالفعل',
            due: remaining,
        };
    }

    // زيادة عن المتبقي: نسمح بها فقط في حدود فرق التقريب (الباقي يُرد كفكة).
    if (requested > remaining + roundingLimit + 0.0001) {
        return {
            ok: false,
            code: settleIntent ? 'CONFLICT' : 'OVERPAY',
            message: 'المبلغ أكبر من المتبقي — ربما تغيّرت الفاتورة على جهاز آخر. أعد تحميل الفاتورة وحاول مرة أخرى',
            due: remaining,
        };
    }

    const appliedAmount = round2(Math.min(requested, remaining));
    const change = round2(Math.max(0, requested - appliedAmount));

    // العميل يريد التسوية لكن الفرق أكبر من حدود التقريب — لا نخصم من حقنا بصمت.
    if (settleIntent && remaining - appliedAmount > roundingLimit + 0.0001) {
        return {
            ok: false,
            code: 'CONFLICT',
            message: 'المبلغ لا يغطي المتبقي بالكامل — ربما تغيّرت الفاتورة على جهاز آخر. أعد تحميل الفاتورة وحاول مرة أخرى',
            due: remaining,
        };
    }

    const shortfall = round2(Math.max(0, remaining - appliedAmount));
    const roundingCredit = settleIntent ? Math.min(shortfall, roundingLimit) : 0;
    const settled = moneyEquals(appliedAmount + roundingCredit, remaining) || appliedAmount + roundingCredit > remaining;

    return {
        ok: true,
        code: 'OK',
        due: remaining,
        requested,
        appliedAmount,
        roundingCredit,
        change,
        settled,
    };
}

export default { planPayment };

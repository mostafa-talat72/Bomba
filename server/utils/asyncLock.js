/**
 * قفل غير متزامن لكل مفتاح داخل نفس عملية Node.
 *
 * الغرض: منع سباق الدفعات بين أجهزة متعددة تتصل بنفس خادم السطح المكتب
 * (جهازان يدفعان نفس الفاتورة في نفس اللحظة) — الطلب الثاني ينتظر ثم
 * يعيد التحقق من المتبقي على الخادم بدل تطبيق دفعة مزدوجة.
 *
 * ملاحظة: القفل داخل العملية الواحدة. إذا شُغّل أكثر من عملية خادم على
 * نفس قاعدة البيانات تبقى الحماية النهائية عبر إعادة التحقق من المتبقي
 * (planPayment) التي ترفض أي تجاوز. لا يغيّر أي بيانات ولا يمس قاعدة البيانات.
 */

const locks = new Map();

function makeTimeoutError() {
    const err = new Error('انتهت مهلة انتظار تحديث الفاتورة — جهاز آخر يحدّثها الآن');
    err.code = 'LOCK_TIMEOUT';
    err.statusCode = 409;
    return err;
}

/**
 * ينفّذ fn بعد الحصول على قفل المفتاح (FIFO) مع مهلة انتظار.
 * @param {string} key
 * @param {() => Promise<any>} fn
 * @param {number} timeoutMs
 */
export async function withKeyLock(key, fn, timeoutMs = 10000) {
    const lockKey = String(key || 'global');
    const previous = locks.get(lockKey) || Promise.resolve();

    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    locks.set(lockKey, tail);

    let timer = null;
    const acquired = await Promise.race([
        previous.then(() => true),
        new Promise((resolve) => {
            timer = setTimeout(() => resolve(false), timeoutMs);
        }),
    ]);
    if (timer) clearTimeout(timer);

    if (!acquired) {
        // لم نمسك القفل: نحرّر موقعنا في الطابور حتى لا يتعطّل من بعدنا.
        release();
        if (locks.get(lockKey) === tail) locks.delete(lockKey);
        throw makeTimeoutError();
    }

    try {
        return await fn();
    } finally {
        release();
        if (locks.get(lockKey) === tail) locks.delete(lockKey);
    }
}

/** للاختبارات/التشخيص فقط: عدد الأقفال النشطة. */
export function activeLockCount() {
    return locks.size;
}

export default { withKeyLock, activeLockCount };

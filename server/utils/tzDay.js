/**
 * حدود الأيام بتوقيت منطقة IANA — DST-safe عبر Intl API (بلا مكتبات إضافية).
 * لماذا؟ moment() و new Date() يستخدمان توقيت السيرفر/UTC، و Africa/Cairo
 * +2 شتاءً و +3 صيفًا — فأي midnight ثابت يزيح الحدود 2-3 ساعات ويكسر DST.
 */

/* إزاحة المنطقة (ms) في لحظة معينة: UTC - wall */
const tzOffsetMs = (date, tz) => {
    const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
    const asUTC = Date.UTC(
        Number(parts.year), Number(parts.month) - 1, Number(parts.day),
        Number(parts.hour), Number(parts.minute), Number(parts.second)
    );
    return asUTC - date.getTime();
};

/**
 * بداية يوم حائط YYYY-MM-DD في منطقة tz — كلحظة UTC.
 * التكرار مرتين لالتقاط تحولات DST عند الحدود.
 */
export const wallDayStartUtc = (y, m, d, tz) => {
    let guess = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
    for (let i = 0; i < 3; i++) {
        guess = Date.UTC(y, m - 1, d, 0, 0, 0, 0) - tzOffsetMs(new Date(guess), tz);
    }
    return new Date(guess);
};

/**
 * حدود [start, end] ليوم تقويمي YYYY-MM-DD بتوقيت المنشأة.
 * end = بداية اليوم التالي − 1ms (يتحمل أيام DST ذات 23/25 ساعة تلقائيًا).
 */
export const dayBoundsInTz = (dateStr, tz = 'Africa/Cairo') => {
    const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
    const start = wallDayStartUtc(y, mo, d, tz);
    const nd = new Date(Date.UTC(y, mo - 1, d) + 24 * 3600 * 1000);
    const ny = nd.getUTCFullYear(); const nm = nd.getUTCMonth() + 1; const ndd = nd.getUTCDate();
    const nextStart = wallDayStartUtc(ny, nm, ndd, tz);
    return { start, end: new Date(nextStart.getTime() - 1) };
};

/**
 * هل النص يوم تقويمي بلا وقت؟ (YYYY-MM-DD)
 */
export const isDateOnly = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '').trim());

/** أجزاء تاريخ الحائط (y/m/d) في منطقة IANA */
export const wallHourInTz = (date, tz = 'Africa/Cairo') => {
    try {
        const p = new Intl.DateTimeFormat('en-US', {
            timeZone: tz, hourCycle: 'h23', hour: '2-digit',
        }).formatToParts(new Date(date));
        const h = p.find((x) => x.type === 'hour')?.value;
        const n = Number(h);
        return Number.isFinite(n) ? (n === 24 ? 0 : n) : new Date(date).getHours();
    } catch {
        return new Date(date).getHours();
    }
};
export const wallParts = (date, tz) => {
    const gp = (o) => Object.fromEntries(
        new Intl.DateTimeFormat('en-US', { timeZone: tz, ...o }).formatToParts(date)
            .map((x) => [x.type, x.value])
    );
    const dp = gp({ year: 'numeric', month: '2-digit', day: '2-digit' });
    const tp = gp({ hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
    return {
        y: Number(dp.year), m: Number(dp.month), d: Number(dp.day),
        h: Number(tp.hour), mi: Number(tp.minute),
    };
};

/**
 * حدود شهر تقويمي YYYY-MM بتوقيت المنشأة (بداية أول يوم → نهاية آخر يوم).
 */
export const monthBoundsInTz = (yyyyMm, tz = 'Africa/Cairo') => {
    const m = String(yyyyMm || '').match(/^(\d{4})-(\d{2})$/);
    if (!m) return null;
    const y = Number(m[1]); const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return null;
    const start = wallDayStartUtc(y, mo, 1, tz);
    const ny = mo === 12 ? y + 1 : y; const nm = mo === 12 ? 1 : mo + 1;
    const nextStart = wallDayStartUtc(ny, nm, 1, tz);
    return { start, end: new Date(nextStart.getTime() - 1) };
};

/** نهاية اليوم الحالي (23:59:59.999) بتوقيت المنشأة */
export const endOfTodayInTz = (tz = 'Africa/Cairo', now = new Date()) => {
    const w = wallParts(now, tz);
    const nd = new Date(Date.UTC(w.y, w.m - 1, w.d) + 24 * 3600 * 1000);
    const nextStart = wallDayStartUtc(nd.getUTCFullYear(), nd.getUTCMonth() + 1, nd.getUTCDate(), tz);
    return new Date(nextStart.getTime() - 1);
};

/* منطقة المنشأة من الطلب — كائن جاهز أولًا ثم بحث مخزن مؤقتًا ثم الافتراضي */
import Organization from '../models/Organization.js';
import mongoose from 'mongoose';
const tzCache = new Map(); // orgId -> { tz, at }
export const orgTzById = async (orgId, fallback = 'Africa/Cairo') => {
    try {
        const id = orgId && typeof orgId === 'object'
            ? String(orgId._id || orgId.id || '')
            : String(orgId || '');
        if (!id || !mongoose.Types.ObjectId.isValid(id)) return fallback;
        const hit = tzCache.get(id);
        if (hit && Date.now() - hit.at < 60000) return hit.tz;
        const doc = await Organization.findById(id).select('timezone').lean();
        const tz = (doc && doc.timezone) || fallback;
        tzCache.set(id, { tz, at: Date.now() });
        return tz;
    } catch {
        return fallback;
    }
};
export const orgTzFromReq = async (req, fallback = 'Africa/Cairo') => {
    try {
        const org = req?.user?.organization;
        if (org && typeof org === 'object' && org.timezone) return String(org.timezone);
        return await orgTzById(org, fallback);
    } catch {
        return fallback;
    }
};

export default { dayBoundsInTz, isDateOnly, orgTzFromReq, orgTzById, monthBoundsInTz, endOfTodayInTz, wallParts, wallHourInTz, wallDayStartUtc };

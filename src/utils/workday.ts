import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';

dayjs.extend(utc);
dayjs.extend(timezone);

/** منطقة المنشأة — Africa/Cairo افتراضيًا */
export const orgTz = (): string => {
  try {
    return localStorage.getItem('organizationTimezone') || 'Africa/Cairo';
  } catch {
    return 'Africa/Cairo';
  }
};

/**
 * يوم العمل (07:00 → 07:00 اليوم التالي) بتوقيت المنشأة — DST-safe.
 * يُرجع [start, end] ككائنات dayjs (تُرسل بـ toISOString() لحظات UTC مطلقة).
 */
export const workdayRange = (at?: Date | string | number) => {
  const tz = orgTz();
  const now = (at ? dayjs(at) : dayjs()).tz(tz);
  const start = (now.hour() < 7 ? now.subtract(1, 'day') : now)
    .hour(7).minute(0).second(0).millisecond(0);
  const end = start.add(1, 'day').subtract(1, 'millisecond');
  return [start, end] as const;
};

/**
 * بديل DST-safe لـ getEgyptTime القديم (+2 ثابت).
 * يُرجع Date حقوله المحلية = ساعة حائط المنشأة — ليتوافق مع عمليات date-fns المحلية.
 */
export const getOrgWallDate = (at?: Date, tz?: string): Date => {
  const zone = tz || orgTz();
  const now = at || new Date();
  try {
    const loc = new Date(now.toLocaleString('en-US'));
    const tw = new Date(now.toLocaleString('en-US', { timeZone: zone }));
    return new Date(now.getTime() + (tw.getTime() - loc.getTime()));
  } catch {
    return now;
  }
};

/**
 * طابع حائط 'YYYY-MM-DD HH:mm:ss' بتوقيت المنشأة — للمقارنات المعجمية الآمنة
 * (الدقة ثانية واحدة: truncates الـ ms فيزيل فجوات 999ms من الطرفين).
 */
export const wallStamp = (d: any, tz?: string): string => {
  try {
    const zone = tz || orgTz();
    const p = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(d));
    const g = (t: string) => p.find((x) => x.type === t)?.value || '';
    return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`;
  } catch {
    return '';
  }
};
export const wallDate = (d: any, tz?: string): string => wallStamp(d, tz).slice(0, 10);
export const wallMonth = (d: any, tz?: string): string => wallStamp(d, tz).slice(0, 7);
export const wallYear = (d: any, tz?: string): string => wallStamp(d, tz).slice(0, 4);

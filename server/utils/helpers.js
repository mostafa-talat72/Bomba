import moment from 'moment';
// ملاحظة: دوال المنطقة (tzWallParts/tzDayBounds/...) معرفة محليًا أدناه —
 // نسخة مطابقة لـ utils/tzDay.js (أُضيفت لتفادي دورة استيراد مع الموديلات).

// ── حدود بتوقيت IANA عبر Intl (DST-safe، بلا مكتبات — نسخة متزامنة) ──
const tzOffMs = (date, tz) => {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - date.getTime();
};
const tzWallStart = (y, m, d, tz) => {
  let guess = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
  for (let i = 0; i < 3; i++) guess = Date.UTC(y, m - 1, d, 0, 0, 0, 0) - tzOffMs(new Date(guess), tz);
  return new Date(guess);
};
const tzWallParts = (date, tz) => {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day };
};
const tzDayBounds = (y, m, d, tz) => {
  const start = tzWallStart(y, m, d, tz);
  const nd = new Date(Date.UTC(y, m - 1, d) + 86400000);
  const next = tzWallStart(nd.getUTCFullYear(), nd.getUTCMonth() + 1, nd.getUTCDate(), tz);
  return { start, end: new Date(next.getTime() - 1) };
};
const tzMonthBounds = (y, m, tz) => {
  const start = tzWallStart(y, m, 1, tz);
  const ny = m === 12 ? y + 1 : y; const nm = m === 12 ? 1 : m + 1;
  const next = tzWallStart(ny, nm, 1, tz);
  return { start, end: new Date(next.getTime() - 1) };
};

// Format currency
export const formatCurrency = (amount, currency = 'EGP') => {
  const formatter = new Intl.NumberFormat('ar-EG', {
    style: 'currency',
    currency: currency,
    minimumFractionDigits: 2
  });
  return formatter.format(amount);
};

// Calculate date range
// tz الاختياري (IANA): الحدود اليومية/الشهرية/السنوية بتوقيت المنشأة DST-safe.
// بدونه — السلوك القديم بتوقيت السيرفر (للتوافق).
export const getDateRange = (filter, tz = null) => {
  const now = moment();
  let startDate, endDate;

  // Handle direct startDate and endDate (from frontend)
  if (filter && filter.startDate && filter.endDate) {
    startDate = moment(filter.startDate);
    endDate = moment(filter.endDate);

    // Validate dates
    if (startDate.isValid() && endDate.isValid()) {
      return {
        startDate: startDate.toDate(),
        endDate: endDate.toDate()
      };
    }
  }

  // Handle old string-based period for backward compatibility
  // مع tz: اليوم/أمس/السنة الحالية بتوقيت المنشأة — الباقي (أسبوع/ربع) بتوقيت السيرفر
  if (typeof filter === 'string') {
    if (tz === true) tz = 'Africa/Cairo';
    if (typeof tz === 'string' && (filter === 'today' || filter === 'yesterday' || filter === 'year' || filter === undefined)) {
      const wallNow = tzWallParts(new Date(), tz);
      const dayB = (y, m, d) => tzDayBounds(y, m, d, tz);
      if (filter === 'yesterday') {
        const t = new Date(Date.UTC(wallNow.y, wallNow.m - 1, wallNow.d, 12) - 86400000);
        const b = dayB(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
        startDate = moment(b.start); endDate = moment(b.end);
      } else if (filter === 'year') {
        const s = tzWallStart(wallNow.y, 1, 1, tz);
        const e = tzWallStart(wallNow.y + 1, 1, 1, tz);
        startDate = moment(s); endDate = moment(new Date(e.getTime() - 1));
      } else {
        // today + default + unknown
        const b = dayB(wallNow.y, wallNow.m, wallNow.d);
        startDate = moment(b.start); endDate = moment(b.end);
      }
    } else switch (filter) {
      case 'today':
        startDate = now.clone().startOf('day');
        endDate = now.clone().endOf('day');
        break;
      case 'yesterday':
        startDate = now.clone().subtract(1, 'day').startOf('day');
        endDate = now.clone().subtract(1, 'day').endOf('day');
        break;
      case 'week':
        if (typeof tz === 'string') {
          // أسبوع التطبيق يبدأ السبت — بتوقيت المنشأة
          const zone = tz === true ? 'Africa/Cairo' : tz;
          const w = tzWallParts(new Date(), zone);
          const p2 = (n) => String(n).padStart(2, '0');
          const dow = new Date(Date.UTC(w.y, w.m - 1, w.d, 12)).getUTCDay(); // 0=Sun..6=Sat
          const back = (dow + 1) % 7;
          const wsT = new Date(Date.UTC(w.y, w.m - 1, w.d, 12) - back * 86400000);
          const weT = new Date(Date.UTC(w.y, w.m - 1, w.d, 12) + (6 - back) * 86400000);
          const bs = tzDayBounds(wsT.getUTCFullYear(), wsT.getUTCMonth() + 1, wsT.getUTCDate(), zone);
          const be = tzDayBounds(weT.getUTCFullYear(), weT.getUTCMonth() + 1, weT.getUTCDate(), zone);
          startDate = moment(bs.start); endDate = moment(be.end);
          break;
        }
        startDate = now.clone().startOf('week');
        endDate = now.clone().endOf('week');
        break;
      case 'month':
        startDate = now.clone().startOf('month');
        endDate = now.clone().endOf('month');
        break;
      case 'quarter':
        if (typeof tz === 'string') {
          const zone = tz === true ? 'Africa/Cairo' : tz;
          const w = tzWallParts(new Date(), zone);
          const q = Math.floor((w.m - 1) / 3); // 0..3
          const sm = q * 3 + 1, em = sm + 2; // نفس السنة دائمًا
          const bs = tzMonthBounds(w.y, sm, zone);
          const be = tzMonthBounds(w.y, em, zone);
          startDate = moment(bs.start); endDate = moment(be.end);
          break;
        }
        startDate = now.clone().startOf('quarter');
        endDate = now.clone().endOf('quarter');
        break;
      case 'year':
        startDate = now.clone().startOf('year');
        endDate = now.clone().endOf('year');
        break;
      default:
        startDate = now.clone().startOf('day');
        endDate = now.clone().endOf('day');
    }
  } else if (typeof filter === 'object' && filter !== null) {
    const { type, day, month, year, period, tz: filterTz } = filter;
    const otz = tz || filterTz || null;

    if (period) {
      return getDateRange(period, otz); // Recursive call for simple period
    }

    switch (type) {
      case 'daily':
        if (day) {
          if (otz) {
            const dm = String(day).match(/^(\d{4})-(\d{2})-(\d{2})/);
            if (dm) {
              const b = tzDayBounds(+dm[1], +dm[2], +dm[3], otz);
              startDate = moment(b.start); endDate = moment(b.end);
              break;
            }
          }
          const date = moment(day, 'YYYY-MM-DD');
          startDate = date.clone().startOf('day');
          endDate = date.clone().endOf('day');
        }
        break;
      case 'monthly':
        if (month) {
          if (otz) {
            const mm = String(month).match(/^(\d{4})-(\d{2})/);
            if (mm) {
              const b = tzMonthBounds(+mm[1], +mm[2], otz);
              startDate = moment(b.start); endDate = moment(b.end);
              break;
            }
          }
          const date = moment(month, 'YYYY-MM');
          startDate = date.clone().startOf('month');
          endDate = date.clone().endOf('month');
        }
        break;
      case 'yearly':
        if (year) {
          if (otz) {
            const yy = Number(String(year).slice(0, 4));
            if (yy > 0) {
              const s = tzWallStart(yy, 1, 1, otz);
              const e = tzWallStart(yy + 1, 1, 1, otz);
              startDate = moment(s); endDate = moment(new Date(e.getTime() - 1));
              break;
            }
          }
          const date = moment(year, 'YYYY');
          startDate = date.clone().startOf('year');
          endDate = date.clone().endOf('year');
        }
        break;
      default:
        // Default to today if type is unknown or not provided
        if (otz) {
          const w = tzWallParts(new Date(), otz);
          const b = tzDayBounds(w.y, w.m, w.d, otz);
          startDate = moment(b.start); endDate = moment(b.end);
        } else {
          startDate = now.clone().startOf('day');
          endDate = now.clone().endOf('day');
        }
        break;
    }
  }

  // Fallback to today if no valid filter was applied
  if (!startDate || !endDate) {
    if (typeof tz === 'string') {
      const w = tzWallParts(new Date(), tz === true ? 'Africa/Cairo' : tz);
      const b = tzDayBounds(w.y, w.m, w.d, tz === true ? 'Africa/Cairo' : tz);
      startDate = moment(b.start); endDate = moment(b.end);
    } else {
      startDate = now.clone().startOf('day');
      endDate = now.clone().endOf('day');
    }
  }

  return {
    startDate: startDate.toDate(),
    endDate: endDate.toDate()
  };
};

// Generate unique code
export const generateUniqueCode = (prefix = '', length = 6) => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let result = prefix;
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
};

// Calculate pagination
export const getPagination = (page = 1, limit = 10) => {
  const offset = (page - 1) * limit;
  return { offset, limit: parseInt(limit) };
};

// Format response
export const formatResponse = (success, message, data = null, meta = null) => {
  const response = { success, message };
  if (data !== null) response.data = data;
  if (meta !== null) response.meta = meta;
  return response;
};

// Calculate session duration
export const calculateSessionDuration = (startTime, endTime = null) => {
  const end = endTime || new Date();
  const duration = moment(end).diff(moment(startTime), 'minutes');
  return Math.max(0, duration);
};

// Calculate session cost
export const calculateSessionCost = (session) => {
  const duration = calculateSessionDuration(session.startTime, session.endTime);
  const hours = Math.ceil(duration / 60);
  
  if (session.device === 'computer') {
    return hours * 20;
  } else if (session.device === 'playstation') {
    if (session.controllerChanges && session.controllerChanges.length > 0) {
      let totalCost = 0;
      session.controllerChanges.forEach(change => {
        const baseRate = 15;
        const additionalRate = (change.controllers - 1) * 5;
        const changeHours = Math.ceil(change.duration / 60);
        totalCost += changeHours * (baseRate + additionalRate);
      });
      return totalCost;
    } else {
      const baseRate = 15;
      const additionalRate = (session.controllers - 1) * 5;
      return hours * (baseRate + additionalRate);
    }
  }
  
  return 0;
};

// Validate Arabic text
export const isArabicText = (text) => {
  const arabicRegex = /[\u0600-\u06FF]/;
  return arabicRegex.test(text);
};

// Clean and validate phone number
export const cleanPhoneNumber = (phone) => {
  if (!phone) return null;
  
  // Remove all non-digit characters
  const cleaned = phone.replace(/\D/g, '');
  
  // Egyptian phone number validation
  if (cleaned.length === 11 && cleaned.startsWith('01')) {
    return cleaned;
  } else if (cleaned.length === 13 && cleaned.startsWith('201')) {
    return cleaned.substring(2);
  }
  
  return null;
};

// Generate QR code data
export const generateQRData = (type, data) => {
  const baseUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  
  switch (type) {
    case 'bill':
      return {
        type: 'bill',
        billId: data.id,
        billNumber: data.billNumber,
        total: data.total,
        url: `${baseUrl}/bill/${data.id}`
      };
    case 'menu':
      return {
        type: 'menu',
        url: `${baseUrl}/menu`
      };
    default:
      return { url: baseUrl };
  }
};
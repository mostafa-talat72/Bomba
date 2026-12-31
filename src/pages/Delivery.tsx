import { useState, useEffect, useMemo, memo, useRef } from 'react';
import dayjs, { Dayjs } from 'dayjs';
import { ConfigProvider, DatePicker } from 'antd';
import arEG from 'antd/locale/ar_EG';
import enUS from 'antd/locale/en_US';
import frFR from 'antd/locale/fr_FR';
import LocalizedTimePicker from '../components/common/LocalizedTimePicker';
import { workdayRange } from '../utils/workday';

const getAntdLocale = (language: string) => {
  switch (language) {
    case 'ar': return arEG;
    case 'en': return enUS;
    case 'fr': return frFR;
    default: return arEG;
  }
};
import { useLocation, useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { useTranslation } from 'react-i18next';
import { io, Socket } from 'socket.io-client';
import { API_BASE_URL } from '../utils/apiBase';
import api from '../services/api';
import { Bill } from '../services/api';
import { printBill } from '../utils/printBill';
import BillItemsEditModal from '../components/tables/BillItemsEditModal';
import BillTableCard from '../components/tables/BillTableCard';
import { getShortBillNumber, localeTag, formatCurrency as formatCurrencyUtil } from '../utils/formatters';
import ChangeTableModal from '../components/tables/ChangeTableModal';
import OrderPrintSectionsModal from '../components/tables/OrderPrintSectionsModal';
import { startBillPrep, confirmBillPrep } from '../utils/orderSectionPrint';
import { getFulfillmentFlagFresh } from '../utils/freshPrintSettings';
import ItemPartialPayModal from '../components/tables/ItemPartialPayModal';
import PaymentManagementModal from '../components/tables/PaymentManagementModal';
import type { PaymentMethod } from '../utils/paymentMethod';
import type { CashDrawer } from '../utils/paymentDrawer';
import { canDeleteBill, canApplyManualDiscount, canMoveBillDeliveryToTable, canCreateDelivery, canEditDelivery, canPayFullDelivery, canPayPartialDelivery } from '../utils/permissionHelper';
import { Search, Plus, Phone, User, CalendarDays } from 'lucide-react';
import { isSoundEnabled, playWarnBeep, playDangerBeep } from '../utils/sound';
import { canViewCustomerContacts } from '../utils/permissionHelper';
import { isMobileDevice } from '../utils/deviceDetect';
import {
  type DeviceCustomer,
  loadDeviceCustomers,
  saveDeviceCustomer,
  phoneMatches,
  digitsOf,
  canonicalPhone,
  partialVariants,
  scorePhoneVariants,
} from '../utils/customerLookup';
import { toast } from 'react-toastify';
import { useInfiniteList } from '../hooks/useInfiniteList';

// In-app notice (replaces blocking browser alert): error by default.
const palert = (msg: string, ok = false) => (ok ? toast.success(msg) : toast.error(msg));

const fmtDT = (d: any) => { try { return new Date(d).toLocaleString(localeTag()); } catch { return ''; } };
const mins = (a: any, b: any) => {
  const x = new Date(a).getTime(); const y = new Date(b).getTime();
  if (isNaN(x) || isNaN(y) || y < x) return null;
  return Math.round((y - x) / 60000);
};

const buildWhatsAppText = (bill: any, t: (key: string, opts?: any) => string, orgName?: string) => {
  const lines: string[] = [];
  if (orgName) lines.push(orgName);
  lines.push(t('delivery.whatsapp.invoiceTitle', { id: String(bill.billNumber || bill._id).slice(-6) }), t('delivery.whatsapp.date', { date: fmtDT(bill.createdAt) }));
  const orders = Array.isArray(bill.orders) ? bill.orders : [];
  let n = 0;
  for (const o of orders) {
    const items = Array.isArray((o as any)?.items) ? (o as any).items : [];
    for (const it of items) {
      if (n >= 12) break;
      lines.push(`- ${it.name || ''} × ${it.quantity || 1} = ${((it.price || 0) * (it.quantity || 1)).toFixed(2)}`);
      n++;
    }
  }
  // الإجمالي المطلوب فقط — بلا مدفوع/متبقي.
  lines.push(t('delivery.whatsapp.total', { total: (bill.total || 0).toFixed(2) }));
  if (bill.deliveryInfo?.address) lines.push(t('delivery.whatsapp.address', { address: bill.deliveryInfo.address }));
  lines.push(t('delivery.whatsapp.thanks'));
  return lines.join('\n');
};

// فتح واتساب مباشرة: التطبيق على الموبايل (whatsapp://)، والمتصفح/التطبيق على الديسكتوب (wa.me).
const openWhatsAppChat = (phone: string, text: string) => {
  const digits = String(phone || '').replace(/[^0-9]/g, '');
  if (!digits) return false;
  const encoded = encodeURIComponent(text);
  try {
    if (isMobileDevice()) {
      window.location.href = `whatsapp://send?phone=${digits}&text=${encoded}`;
    } else {
      window.open(`https://wa.me/${digits}?text=${encoded}`, '_blank', 'noopener');
    }
    return true;
  } catch {
    return false;
  }
};


// شريط مالي صغير تحت كارت الطاولة الموحد (جزئي/خصم/دفع أصناف)
const FinanceStrip = memo(({ bill, method, onPartial, onDiscount, onPayItems }: {
  bill: any; method: string;
  onPartial: (b: any, amount: number, method: string) => void;
  onDiscount: (b: any, discount: number, type: 'amount' | 'percent') => void;
  onPayItems: (b: any) => void;
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [partAmount, setPartAmount] = useState('');
  const [disc, setDisc] = useState('');
  const [discType, setDiscType] = useState<'amount' | 'percent'>('percent');
  const remaining = Number(bill.remaining) || 0;
  // حساب إجمالي الخصومات من الطلبات
  const totalFixedDiscount = (bill.orders || []).reduce((sum: number, order: any) => sum + (order?.fixedDiscount?.amount || 0), 0);
  const billDiscount = Number(bill.discount) || 0;
  const totalAllDiscounts = totalFixedDiscount + billDiscount;
  if (remaining <= 0 && totalAllDiscounts <= 0) return null;
  return (
    <div className="mt-1 space-y-1">
      {totalAllDiscounts > 0 && (
        <div className="flex items-center justify-between px-2 py-1 text-[11px] bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800 rounded-lg">
          <span className="text-purple-600 dark:text-purple-400 font-bold">{t('delivery.finance.discounts')}</span>
          <span className="text-purple-700 dark:text-purple-300 font-bold">{t('delivery.finance.discountValue', { value: totalAllDiscounts.toLocaleString(localeTag()) })}</span>
        </div>
      )}
      <button onClick={() => setOpen(v => !v)} className="w-full py-1 text-[11px] font-bold bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg text-gray-500">{t('delivery.finance.toggle')}</button>
      {open && (
        <div className="mt-1 p-1.5 rounded-lg bg-gray-50 dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 space-y-1.5">
          <div className="flex gap-1">
            <input type="number" min="1" placeholder={t('delivery.finance.partialPlaceholder', { remaining: remaining.toFixed(0) })} value={partAmount} onChange={e => setPartAmount(e.target.value)} className="flex-1 px-2 py-1.5 text-xs border rounded-lg bg-white dark:bg-gray-700" />
            <button onClick={() => { const a = Number(partAmount); if (a > 0) { onPartial(bill, a, method); setPartAmount(''); } }} className="px-3 py-1.5 text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white rounded-lg">{t('delivery.finance.pay')}</button>
          </div>
          <div className="flex gap-1">
            <button onClick={() => onPayItems(bill)} className="flex-1 py-1.5 text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg">{t('delivery.finance.payItems')}</button>
          </div>
        </div>
      )}
    </div>
  );
});
FinanceStrip.displayName = 'FinanceStrip';

const loadZonesLocal = (): Array<{ name: string; fee: number }> => {
  try { const r = JSON.parse(localStorage.getItem('deliveryZones') || '[]'); return Array.isArray(r) ? r : []; } catch { return []; }
};

// دليل عملاء هذا الجهاز فقط: كل عميل يُطلب له مرة يُحفظ محلياً ويُقترح عند الكتابة.
const billMatchesQuery = (b: any, query: string): boolean => {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return true;
  const fields = [
    b?.billNumber, b?.customerName, b?.notes,
    b?.deliveryInfo?.customerName, b?.deliveryInfo?.address,
  ];
  if (fields.some((f) => String(f || '').toLowerCase().includes(needle))) return true;
  // الهاتف: مقارنة مرنة بالأرقام فقط (فواصل + كود دولة)
  if (phoneMatches(b?.customerPhone, needle) || phoneMatches(b?.deliveryInfo?.phone, needle)) return true;
  const orders = Array.isArray(b?.orders) ? b.orders : [];
  // رقم الطلب أو اسم الصنف داخل الطلبات
  return orders.some((o: any) => {
    if (String(o?.orderNumber || '').toLowerCase().includes(needle)) return true;
    return Array.isArray(o?.items) && o.items.some((it: any) => String(it?.name || '').toLowerCase().includes(needle));
  });
};

const Delivery = () => {
  const { bills, fetchBills, setBills, refreshSingleBill, user, tables, menuItems, menuSections, menuCategories, fetchMenuItems, fetchMenuSections, fetchMenuCategories } = useApp() as any;
  const { t, i18n } = useTranslation();
  const [moveBill, setMoveBill] = useState<any | null>(null);
  // طباعة أقسام التحضير (مطبخ/مشويات...) لكل طلبات الفاتورة — نفس قواعد الطاولات.
  const [prepSelection, setPrepSelection] = useState<{ bill: any; orders: any[]; sections: { id: string; name: string }[]; menuItemsMap: Map<string, any> } | null>(null);
  const [prepSelected, setPrepSelected] = useState<string[]>([]);
  const prepCtx = () => ({
    menuItems: menuItems || [],
    menuSections: menuSections || [],
    user,
    organizationName: (user as any)?.organizationName || '',
    language: i18n.language,
    t,
  });
  const handlePrepPrint = async (bill: any) => {
    try {
      const r = await startBillPrep(bill, prepCtx());
      if (r.status === 'error') { palert(r.message); return; }
      if (r.status === 'prompt') {
        setPrepSelected(r.sections.map((s) => s.id));
        setPrepSelection({ bill, orders: r.orders, sections: r.sections, menuItemsMap: r.menuItemsMap });
      }
    } catch { palert(t('delivery.notifications.prepPrintFailed')); }
  };
  const confirmPrepPrint = async () => {
    if (!prepSelection || prepSelected.length === 0) return;
    const sel = prepSelection;
    setPrepSelection(null);
    try {
      const r = await confirmBillPrep(sel.orders, prepSelected, sel.menuItemsMap, prepCtx());
      if (r.printed === 0) palert(t('delivery.notifications.noMatchingSections'));
      else palert(t('delivery.notifications.sentToPrint', { count: r.printed }), true);
    } catch { palert(t('delivery.notifications.prepPrintFailed')); }
  };

  // طباعة تلقائية عند اكتمال السداد: الفاتورة دائمًا + التحضير إن كانت المزدوجة مفعلة.
  // التحضير بالأقسام الافتراضية (أو الكل) لأن التدفق الآلي لا يسأل المستخدم.
  const autoPrintPaidBill = async (paidBill: any) => {
    try {
      if (!paidBill || Number(paidBill?.remaining) > 0) return;
      if (!(await getFulfillmentFlagFresh(user, 'autoPrintOnPayment', 'delivery'))) return;
      await printBill(paidBill, (user as any)?.organizationName, i18n.language, t, undefined, 'payment');
      if (!(await getFulfillmentFlagFresh(user, 'printBoth', 'delivery'))) return;
      const ctx = prepCtx();
      const r = await startBillPrep(paidBill, ctx);
      if (r.status === 'prompt') {
        const { getEffectivePrintSettingsFresh } = await import('../utils/freshPrintSettings');
        const { resolveFulfillmentValue } = await import('../utils/resolvePrintSettings');
        const ps = await getEffectivePrintSettingsFresh(user).catch(() => null);
        const defaults = ((resolveFulfillmentValue(ps, 'defaultOrderPrintSections', 'delivery', []) || []) as string[]).map((id) => String(id)).filter((id) => r.sections.some((s) => s.id === id));
        await confirmBillPrep(r.orders, defaults.length ? defaults : r.sections.map((s) => s.id), r.menuItemsMap, ctx);
      }
    } catch {}
  };

  const handlePrint = async (bill: any) => {
    try {
      // ختم الخروج تلقائياً عند أول طباعة (يغذي التحليلات) ثم اطبع
      let full: any = bill;
      if ((bill.deliveryInfo?.status || 'preparing') === 'preparing') {
        full = (await updateStatus(bill, 'out_for_delivery')) || { ...bill, deliveryInfo: { ...(bill.deliveryInfo || {}), status: 'out_for_delivery' } };
      }
      await printBill(full, (user as any)?.organizationName, i18n.language, t);
    } catch (e: any) { palert(e?.message || t('delivery.notifications.printFailed')); }
  };

  // نقل فاتورة دليفري/تيك أوي إلى طاولة — نفس معاملة الطاولات (دمج لو مشغولة، نقل لو فارغة)
  const handleMoveToTable = async (tableId: string) => {
    if (!moveBill) return;
    const id = moveBill._id || moveBill.id;
    try {
      const res: any = await (api as any).updateBill(id, { table: tableId, fulfillmentType: 'dine_in' });
      setMoveBill(null);
      setBills((prev: any[]) => prev.filter((b: any) => String(b._id || b.id) !== String(id)));
      feedRef.current?.remove(String(id));
        palert(res?.message || t('delivery.notifications.movedToTable'), true);
      void fetchBills();
    } catch (e: any) { palert(e?.message || t('delivery.notifications.moveFailed')); }
  };
  const canSeeContacts = canViewCustomerContacts(user);

  // تحديث فاتورة واحدة لحظياً (optimistic + تأكيد) بدل جلب المئات كل مرة —
  // يحدّث السياق العام (للطاولات) وقائمة العرض الصفحية معاً.
  const applyBill = (id: any, updated: any) => {
    const sid = String(id);
    if (updated) {
      setBills((prev: any[]) => prev.map((b: any) => String(b._id || b.id) === sid ? updated : b));
      // القائمة غير المدفوعة فقط: المدفوعة/الملغاة تخرج من العرض
      if (updated.status === 'paid' || updated.status === 'cancelled') feedRef.current?.remove(sid);
      else feedRef.current?.upsert(updated);
    } else if (refreshSingleBill) refreshSingleBill({ _id: id });
  };
  const [autoPrint, setAutoPrint] = useState(() => { try { return localStorage.getItem('deliveryAutoPrint') !== '0'; } catch { return true; } });
  const [density, setDensity] = useState(() => { try { return localStorage.getItem('deliveryDensity') || 'comfortable'; } catch { return 'comfortable'; } });
  const compact = density === 'compact';
  // لوحة الإحصائيات مطوية افتراضيًا — الطلبات أول الشاشة
  const [dashOpen, setDashOpen] = useState(() => { try { return localStorage.getItem('deliveryDashOpen') === '1'; } catch { return false; } });
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [billFilter, setBillFilter] = useState<'unpaid' | 'paid' | 'all'>('unpaid');
  const billFilterRef = useRef(billFilter);
  billFilterRef.current = billFilter;
  // فلتر التاريخ/الوقت — يُطبق فقط مع (مدفوعة/الكل) لتقليل التحميل؛ غير المدفوعة تجلب الكل
  const [dateRange, setDateRange] = useState<[Dayjs, Dayjs]>(() => {
    const [start, end] = workdayRange();
    return [start, end];
  });
  const [timeRange, setTimeRange] = useState<[Dayjs, Dayjs]>(() => ([
    dayjs().set('hour', 7).set('minute', 0).set('second', 0).set('millisecond', 0),
    dayjs().set('hour', 7).set('minute', 0).set('second', 0).set('millisecond', 0),
  ]));
  const dateRangeRef = useRef(dateRange);
  dateRangeRef.current = dateRange;
  const datedMode = billFilter !== 'unpaid';
  const handleDateChange = (newDates: [Dayjs | null, Dayjs | null] | null, type: 'start' | 'end') => {
    if (!newDates) return;
    if (type === 'start' && newDates[0]) {
      const s = newDates[0].set('hour', timeRange[0].hour()).set('minute', timeRange[0].minute()).set('second', 0).set('millisecond', 0);
      if (s.valueOf() > dateRange[1].valueOf()) return;
      setDateRange([s, dateRange[1]]);
    } else if (type === 'end' && newDates[1]) {
      const e = newDates[1].set('hour', timeRange[1].hour()).set('minute', timeRange[1].minute()).set('second', 59).set('millisecond', 999);
      if (dateRange[0].valueOf() > e.valueOf()) return;
      setDateRange([dateRange[0], e]);
    }
  };
  const handleTimeChange = (time: Dayjs | null, type: 'start' | 'end') => {
    if (!time) return;
    if (type === 'start') {
      const s = dateRange[0].set('hour', time.hour()).set('minute', time.minute()).set('second', 0).set('millisecond', 0);
      if (s.valueOf() > dateRange[1].valueOf()) return;
      setTimeRange([time, timeRange[1]]);
      setDateRange([s, dateRange[1]]);
    } else {
      const e = dateRange[1].set('hour', time.hour()).set('minute', time.minute()).set('second', 59).set('millisecond', 999);
      if (dateRange[0].valueOf() > e.valueOf()) return;
      setTimeRange([timeRange[0], time]);
      setDateRange([dateRange[0], e]);
    }
  };
  const searchRef = useRef('');
  searchRef.current = debouncedSearch;
  // فلتر مرحلة التوصيل: الكل / جديد / في الطريق / تم
  const [deliveryStatus, setDeliveryStatus] = useState<'all' | 'preparing' | 'out_for_delivery' | 'delivered'>('all');
  const deliveryStatusRef = useRef(deliveryStatus);
  deliveryStatusRef.current = deliveryStatus;
  // تحديث لحظي لمناطق التوصيل عند تعديلها من أي جهاز (LAN/Atlas)
  const zonesSocketRef = useRef<Socket | null>(null);
  useEffect(() => {
    try {
      const socketUrl = API_BASE_URL.replace(/\/api\/?$/, '');
      const socket: Socket = io(socketUrl, {
        path: '/socket.io/',
        auth: { token: localStorage.getItem('token') || undefined },
        transports: ['websocket', 'polling'],
        reconnection: true,
      });
      zonesSocketRef.current = socket;
      // ── دمج فواتير الدليفري لحظياً (إنشاء/تحديث/حذف) دون إعادة الصفحات ──
      const feedMatches = (b: any) => {
        if (!b || (b.fulfillmentType || 'dine_in') !== 'delivery') return false;
        if (!billMatchesQuery(b, searchRef.current)) return false;
        const f = billFilterRef.current;
        const searching = searchRef.current.trim().length > 0;
        // في وضع التاريخ (مدفوعة/الكل): تجاهل ما خارج النطاق الزمني
        if (f !== 'unpaid') {
          const t = new Date(b.createdAt).getTime();
          const dr = dateRangeRef.current;
          if (t < dr[0].valueOf() || t > dr[1].valueOf()) return false;
        }
        if (f === 'paid') { if (b.status !== 'paid') return false; }
        else if (f === 'all' || searching) { /* أي حالة دفع أثناء البحث */ }
        else if (['paid', 'cancelled'].includes(b.status)) return false;
        const ds = deliveryStatusRef.current;
        if (ds !== 'all' && (b.deliveryInfo?.status || 'preparing') !== ds) return false;
        return true;
      };
      const onCreated = (b: any) => { try { if (b && feedMatches(b)) feedRef.current?.prepend(b); } catch {} };
      const onUpdated = (b: any) => {
        try {
          if (!b) return;
          const id = String(b._id || b.id || '');
          if (!id) return;
          if (feedMatches(b)) feedRef.current?.upsert(b);
          else feedRef.current?.remove(id);
        } catch {}
      };
      const onDeleted = (b: any) => {
        try {
          const id = String(b?._id || b?.id || b || '');
          if (id) feedRef.current?.remove(id);
        } catch {}
      };
      const onBillUpdate = (evt: any) => {
        try {
          if (!evt) return;
          if (evt.type === 'created') onCreated(evt.bill);
          else if (evt.type === 'deleted') onDeleted(evt.bill);
          else onUpdated(evt.bill);
        } catch {}
      };
      socket.on('bill:created', onCreated);
      socket.on('bill:updated', onUpdated);
      socket.on('bill:deleted', onDeleted);
      socket.on('bill-update', onBillUpdate);
      return () => {
        try {
          socket.off('bill:created', onCreated);
          socket.off('bill:updated', onUpdated);
          socket.off('bill:deleted', onDeleted);
          socket.off('bill-update', onBillUpdate);
          socket.disconnect();
        } catch {}
        zonesSocketRef.current = null;
      };
    } catch {
      return;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // احتياطي: تحديث الصفحة الأولى كل 30ث (انقطاع سوكت/فوات مكتوم)
  useEffect(() => {
    const id = setInterval(() => {
      try { feedRef.current?.refreshFirstPage(); } catch {}
    }, 30000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [loyal, setLoyal] = useState<any | null>(null);
  const [billToEdit, setBillToEdit] = useState<any | null>(null);
  // خيار الطباعة المزدوجة (تحضير + فاتورة) الخاص بالدليفري من إعدادات الطباعة
  const [printBoth, setPrintBoth] = useState(false);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const { loadPrintBothFlag } = await import('../utils/printPrefs');
        const v = await loadPrintBothFlag('printBothDelivery');
        if (alive) setPrintBoth(v);
      } catch {}
    })();
    return () => { alive = false; };
  }, []);
  const [payMethods, setPayMethods] = useState<Record<string, string>>({});
  const [payDrawers, setPayDrawers] = useState<Record<string, string>>({});

  // No server bill exists until first save — closing without saving discards the draft locally.
  const closeItemsModal = () => {
    setBillToEdit(null);
  };

  // نفس معاملة حذف فواتير الطاولات: فحص صلاحية أولاً ثم حذف متفائل + مزامنة خلفية
  const handleDelete = async (bill: any) => {
    if (!canDeleteBill(user)) { palert(t('delivery.notifications.unauthorizedDelete')); return; }
    const id = bill._id || bill.id;
    setBills((prev: any[]) => prev.filter((b: any) => String(b._id || b.id) !== String(id)));
    feedRef.current?.remove(String(id));
    try {
      const res: any = await (api as any).deleteBill(id);
      if (res?.success) {
        palert(t('delivery.notifications.deletedSuccess'), true);
        void fetchBills();
      } else {
        palert(t('delivery.notifications.deleteFailed'));
        refreshSingleBill?.({ _id: id });
      }
    } catch (e: any) { palert(e?.message || t('delivery.notifications.deleteError')); refreshSingleBill?.({ _id: id }); }
  };
  useEffect(() => {
    (async () => {
      try {
        if (!menuItems?.length) await fetchMenuItems?.();
        if (!menuSections?.length) await fetchMenuSections?.();
        if (!menuCategories?.length) await fetchMenuCategories?.();
      } catch {}
    })();
  }, []);
  useEffect(() => { const t = setTimeout(() => setDebouncedSearch(search), 150); return () => clearTimeout(t); }, [search]);

  // ── Infinite scroll من السيرفر (25/صفحة) بدل الجلب الكامل ──
  // التاريخ يُرسل فقط مع (مدفوعة/الكل)؛ غير المدفوعة تجلب الكل كما هي
  const feed = useInfiniteList<any>({
    pageSize: 25,
    depsKey: `${debouncedSearch.trim()}|${billFilter}|${deliveryStatus}|${datedMode ? dateRange[0].toISOString() + dateRange[1].toISOString() : ''}`,
    getId: (b: any) => String(b?._id || b?.id || ''),
    fetchPage: async (pageNum, limitNum) => {
      const searching = debouncedSearch.trim().length > 0;
      const res: any = await (api as any).getBills({
        fulfillmentType: 'delivery',
        // أثناء البحث: ابحث في كل الحالات (المدفوع أيضاً) — الفلتر الصريح 'مدفوعة' يبقى كما هو
        status: billFilter === 'paid' ? 'paid' : (billFilter === 'all' || searching) ? undefined : 'draft,partial,overdue',
        all: (billFilter === 'all' || searching) ? true : undefined,
        deliveryStatus: deliveryStatus === 'all' ? undefined : deliveryStatus,
        q: debouncedSearch.trim() || undefined,
        page: pageNum,
        limit: limitNum,
        mode: 'list',
        ...(datedMode ? { startDate: dateRange[0].toISOString(), endDate: dateRange[1].toISOString() } : {}),
      });
      if (res && res.success === false) throw new Error(res.message || t('delivery.notifications.searchFailed'));
      return { items: res?.data || [], total: res?.total ?? 0, hasMore: res?.hasMore ?? false };
    },
  });
  const feedRef = useRef<any>(null);
  feedRef.current = feed;

  useEffect(() => { fetchBills(); }, [fetchBills]);
  const userRef = useRef(user);
  userRef.current = user;
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !(e.target as HTMLElement)?.matches('input,textarea,select')) { e.preventDefault(); openDirectBill(); }
      if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !(e.target as HTMLElement)?.matches('input,textarea,select')) { e.preventDefault(); document.querySelector<HTMLInputElement>('#delivery-search')?.focus(); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  // دائماً: غير مدفوع فقط (جديد + جزئي) — المدفوع بالكامل لا يظهر هنا أبداً
  const list: Bill[] = useMemo(() => (bills || []).filter((b: any) => (b.fulfillmentType || 'dine_in') === 'delivery' && b.status !== 'paid' && b.status !== 'cancelled'), [bills]);

  // تنبيه التأخر: فاتورة غير مدفوعة أقدم من 20د تحذير، ومن 45د خطر — كل 30 ثانية
  useEffect(() => {
    const id = setInterval(() => {
      if (!isSoundEnabled()) return;
      const now = Date.now();
      const unpaid = (b: any) => (Number(b.remaining) || 0) > 0;
      const danger = list.some((b: any) => unpaid(b) && now - new Date(b.createdAt).getTime() > 45 * 60000);
      const warn = !danger && list.some((b: any) => unpaid(b) && now - new Date(b.createdAt).getTime() > 20 * 60000);
      if (danger) playDangerBeep(); else if (warn) playWarnBeep();
    }, 30000);
    return () => clearInterval(id);
  }, [list]);

  // القائمة نفسها من السيرفر صفحات (feed) — أما list السياقية فللإحصائيات/الولاء/التنبيه فقط

  const stats = useMemo(() => ({
    total: list.length,
    draft: list.filter((b: any) => b.status === 'draft').length,
    partial: list.filter((b: any) => b.status === 'partial').length,
    paid: list.filter((b: any) => b.status === 'paid').length,
    fees: list.reduce((s: number, b: any) => s + (Number(b.deliveryInfo?.deliveryFee) || 0), 0),
  }), [list]);

  // لوحة متابعة الكاشير — تُحدّث كل دقيقة
  const [, setTick] = useState(0);
  useEffect(() => { const id = setInterval(() => setTick(t => t + 1), 60000); return () => clearInterval(id); }, []);
  const follow = useMemo(() => {
    const now = Date.now();
    const late = list.filter((b: any) => (Number(b.remaining) || 0) > 0 && now - +new Date(b.createdAt) > 30 * 60000).length;
    return { prep: stats.draft, out: stats.partial, late };
  }, [list, stats]);

  const analytics = useMemo(() => {
    const done = list.filter((b: any) => b.deliveryInfo?.status === 'delivered');
    const preps = done.map((b: any) => mins(b.createdAt, b.deliveryInfo?.outAt || b.updatedAt || b.createdAt)).filter((x): x is number => x !== null && x >= 0 && x < 1440);
    const dels = done.map((b: any) => mins(b.deliveryInfo?.outAt || b.createdAt, b.deliveryInfo?.deliveredAt)).filter((x): x is number => x !== null && x >= 0 && x < 1440);
    const avg = (a: number[]) => (a.length ? (a.reduce((s, x) => s + x, 0) / a.length) : null);
    const ap = avg(preps); const ad = avg(dels);
    const onTime = dels.length ? Math.round((dels.filter(x => x <= 30).length / dels.length) * 100) : null;
    return { avgPrep: ap !== null ? Math.round(ap) : null, avgDel: ad !== null ? Math.round(ad) : null, onTime, n: done.length };
  }, [list]);

  // إنشاء مباشر داخل الطلب: فاتورة مسودة محلية تُفتح في نافذة الأصناف فورًا
  // (بلا نافذة وسيطة — بيانات العميل تُكتب/تُعدل داخل النافذة، والبحث التلقائي فيها).
  // الفاتورة على السيرفر تُنشأ عند أول حفظ داخل النافذة (نفس التصميم السابق).
  const openDirectBill = (nc?: { phone?: string; customerName?: string; address?: string; deliveryFee?: number }, presetItems?: any[]) => {
    if (!canCreateDelivery(userRef.current)) {
      palert(t('common.permissionDenied'));
      return;
    }
    const draftId = `draft-${Date.now()}`;
    const presetTotal = (presetItems || []).reduce((s: number, it: any) => s + (Number(it?.price) || 0) * (Number(it?.quantity) || 0), 0);
    setBillToEdit({
      __isDraft: true,
      _id: draftId,
      id: draftId,
      fulfillmentType: 'delivery',
      billType: 'cafe',
      customerName: String(nc?.customerName || ''),
      customerPhone: String(nc?.phone || ''),
      deliveryInfo: {
        phone: String(nc?.phone || ''),
        address: String(nc?.address || ''),
        customerName: String(nc?.customerName || ''),
        deliveryFee: Math.max(0, Number(nc?.deliveryFee) || 0),
      },
      orders: presetItems?.length ? [{ items: presetItems }] : [],
      subtotal: presetTotal,
      total: presetTotal,
      discount: 0,
      paid: 0,
      remaining: presetTotal,
      status: 'draft',
    } as any);
  };

  // فتح مسودة من طلب معلّق (إعادة آخر طلب من صفحة العملاء): أصناف + عميل + رسوم
  const openFromPendingRepeat = (rep: any) => {
    const items = (Array.isArray(rep?.items) ? rep.items : [])
      .filter((it: any) => it && (it.name || it.menuItem))
      .map((it: any) => ({
        menuItem: String(it.menuItem?._id || it.menuItem?.id || it.menuItem || it.name || ''),
        name: it.name || '',
        price: Number(it.price) || 0,
        quantity: Math.max(1, Number(it.quantity) || 1),
        variant: it.variant || null,
        notes: it.notes || undefined,
        isService: it.isService === true,
        showInPrint: it.showInPrint !== false,
      }));
    const cust = {
      phone: String(rep?.customer?.phone || ''),
      customerName: String(rep?.customer?.name || ''),
      address: String(rep?.customer?.address || ''),
      deliveryFee: Number(rep?.deliveryFee) || 0,
    };
    if (items.length) {
      openDirectBill(cust, items);
      palert(t('delivery.repeatLoaded', 'تم تحميل آخر طلب — راجع الأصناف ثم احفظ'), true);
    } else if (rep?.customer) {
      openDirectBill(cust);
    }
  };

  // كاتب صامت لحالة التوصيل (ختم تلقائي في الخلفية — بلا أزرار يدوية)
  const updateStatus = async (bill: any, status: string, extra: any = {}) => {
    const id = bill._id || bill.id;
    const di: any = { ...(bill.deliveryInfo || {}), ...extra, status };
    const now = new Date().toISOString();
    if (status === 'out_for_delivery' && !di.outAt) di.outAt = now;
    if (status === 'delivered' && !di.deliveredAt) di.deliveredAt = now;
    setBills((prev: any[]) => prev.map((b: any) => String(b._id || b.id) === String(id) ? { ...b, deliveryInfo: di } : b));
    try {
      const res: any = await (api as any).updateBill(id, { deliveryInfo: di });
      applyBill(id, res?.success ? res.data : null);
      return res?.data || null;
    } catch (e: any) { refreshSingleBill?.({ _id: id }); return null; }
  };

  const optimisticPay = (bill: any, amount: number) => {
    const id = bill._id || bill.id;
    setBills((prev: any[]) => prev.map((b: any) => {
      if (String(b._id || b.id) !== String(id)) return b;
      const paid = (Number(b.paid) || 0) + amount;
      const remaining = Math.max(0, (Number(b.total) || 0) - paid);
      return { ...b, paid, remaining, status: remaining <= 0 ? 'paid' : paid > 0 ? 'partial' : b.status };
    }));
  };

  // بوابة التعديل: أي دخول لنافذة الأصناف/النقل يتطلب صلاحية تعديل الدليفري
  const guardDeliveryEdit = (fn: (b: any) => void) => (b: any) => {
    if (!canEditDelivery(user)) { palert(t('common.permissionDenied')); return; }
    fn(b);
  };
  // بوابة الدفع الجزئي (دفع أصناف) للدليفري
  const guardDeliveryPartial = (fn: (b: any) => void) => (b: any) => {
    if (!canPayPartialDelivery(user)) { palert(t('common.permissionDenied')); return; }
    fn(b);
  };

  // منع الدفع المكرر بالضغط المتتابع (سجلات مضاعفة مثبتة بالداتا)
  const payInflight = useRef<Set<string>>(new Set());
  // تحصيل مباشر (التأكيد داخل الكارت نفسه — بلا نافذة دفع).
  const handleCollect = async (bill: any, method: string, drawer: string = 'delivery') => {
    if (!canPayFullDelivery(user)) { palert(t('common.permissionDenied')); return; }
    const amount = Number(bill.remaining) || 0;
    if (amount <= 0) return;
    const id = bill._id || bill.id;
    const idStr = String(id);
    if (payInflight.current.has(idStr)) return;
    payInflight.current.add(idStr);
    optimisticPay(bill, amount);
    try {
      const res: any = await (api as any).addPayment(id, { amount, method, drawer, reference: method === 'e_wallet' ? t('delivery.payment.eWalletRef') : undefined });
      applyBill(id, res?.success ? res.data : null);
      if (res?.success) {
        palert(t('delivery.notifications.collectedSuccess'), true);
        // تحديث حالة التوصيل بعد اكتمال التحصيل
        try {
          const done = res.data || { ...bill, paid: (Number(bill.paid) || 0) + amount, remaining: 0 };
          if ((done.deliveryInfo?.status || 'preparing') !== 'delivered') {
            await updateStatus(done, 'delivered');
          }
        } catch {}
        // أتمتة الطباعة حسب نوع الفاتورة (دليفري) — عند اكتمال السداد
        await autoPrintPaidBill(res?.success ? res.data : null);
      } else {
        palert(res?.message || t('delivery.notifications.collectFailed'));
      }
    } catch (e: any) { refreshSingleBill?.({ _id: id }); }
    finally { payInflight.current.delete(idStr); }
  };

  const handlePartial = async (bill: any, amount: number, method: string, drawer: string = 'delivery') => {
    const remaining = Number(bill.remaining) || 0;
    if (!(amount > 0) || amount > remaining) { palert(t('delivery.notifications.invalidAmount')); return; }
    const id = bill._id || bill.id;
    const idStr = String(id);
    if (payInflight.current.has(idStr)) return;
    payInflight.current.add(idStr);
    optimisticPay(bill, amount);
    try {
      const res: any = await (api as any).addPayment(id, { amount, method, drawer, reference: method === 'e_wallet' ? t('delivery.payment.eWalletRef') : undefined });
      applyBill(id, res?.success ? res.data : null);
      if (!res?.success) palert(res?.message || t('delivery.notifications.collectFailed'));
    } catch (e: any) { refreshSingleBill?.({ _id: id }); }
    finally { payInflight.current.delete(idStr); }
  };

  const handleDiscount = async (bill: any, discount: number, type: 'amount' | 'percent' = 'percent') => {
    if (!canApplyManualDiscount(user)) { palert(t('common.permissionDenied')); return; }
    const id = bill._id || bill.id;
    try {
      const payload = type === 'percent' ? { discountPercentage: discount, discount: 0 } : { discount, discountPercentage: 0 };
      const res: any = await (api as any).updateBill(id, payload);
      applyBill(id, res?.success ? res.data : null);
    } catch (e: any) { palert(e?.message || t('delivery.notifications.discountFailed')); refreshSingleBill?.({ _id: id }); }
  };

  const [payItemsBill, setPayItemsBill] = useState<any | null>(null);

  // ── نافذة إدارة الدفع (تفتح حتى للمدفوع بالكامل) ──
  const [manageBill, setManageBill] = useState<any | null>(null);
  const [mPayAmount, setMPayAmount] = useState('');
  const [mPayRef, setMPayRef] = useState('');
  const [mProcessing, setMProcessing] = useState(false);
  const manageId = manageBill ? String(manageBill._id || manageBill.id) : '';
  const manageNotify = (msg: string, type?: string) => palert(msg, type === 'success');
  const openManage = (b: any) => { setManageBill(b); setMPayAmount(String(Number(b?.remaining) || '')); setMPayRef(''); };
  const handleManageSubmit = async () => {
    const b = manageBill;
    if (!b) return;
    if (!canPayFullDelivery(user)) { palert(t('common.permissionDenied')); return; }
    const amount = Number(mPayAmount) || 0;
    if (amount <= 0) return;
    const method = payMethods[manageId] || 'cash';
    const drawer = payDrawers[manageId] || 'delivery';
    const id = b._id || b.id;
    setMProcessing(true);
    try {
      const res: any = await (api as any).addPayment(id, { amount, method, drawer, reference: method === 'e_wallet' ? t('delivery.payment.eWalletRef') : undefined });
      applyBill(id, res?.success ? res.data : null);
      if (res?.success) {
        palert(t('delivery.notifications.collectedSuccess'), true);
        setManageBill(res.data);
        setMPayAmount(String(Number(res.data?.remaining) || ''));
        try {
          const done = res.data || b;
          if ((done.deliveryInfo?.status || 'preparing') !== 'delivered' && Number(done?.remaining) <= 0) {
            await updateStatus(done, 'delivered');
          }
        } catch {}
        // أتمتة الطباعة حسب النوع — عند اكتمال السداد فقط
        await autoPrintPaidBill(res?.success ? res.data : null);
      } else {
        palert(res?.message || t('delivery.notifications.collectFailed'));
      }
    } catch (e: any) { refreshSingleBill?.({ _id: id }); }
    finally { setMProcessing(false); }
  };

  // ── الدفع المقسوم بطريقتين (نفس نافذة الطاولة) ──
  const handleDeliverySplit = async (amount2: string, method2: string) => {
    const b = manageBill;
    if (!b) return;
    if (!canPayFullDelivery(user)) { palert(t('common.permissionDenied')); return; }
    const a1 = Number(mPayAmount) || 0;
    const a2 = Number(amount2) || 0;
    if (!(a1 > 0) || !(a2 > 0)) return;
    const method1 = payMethods[manageId] || 'cash';
    if (method1 === method2) { palert(t('billing.splitPayDifferentMethods')); return; }
    const drawer = payDrawers[manageId] || 'delivery';
    const id = b._id || b.id;
    setMProcessing(true);
    try {
      const r1: any = await (api as any).addPayment(id, { amount: a1, method: method1, drawer });
      if (!r1?.success) { palert(r1?.message || t('billing.notifications.paymentError')); refreshSingleBill?.({ _id: id }); return; }
      const r2: any = await (api as any).addPayment(id, { amount: a2, method: method2, drawer });
      if (!r2?.success) { palert(r2?.message || t('billing.notifications.paymentError')); refreshSingleBill?.({ _id: id }); return; }
      const nb = r2.data;
      applyBill(id, nb || null);
      if (nb) {
        setManageBill(nb);
        setMPayAmount(String(Number(nb?.remaining) || ''));
        palert(t('delivery.notifications.collectedSuccess'), true);
        try {
          if ((nb.deliveryInfo?.status || 'preparing') !== 'delivered' && Number(nb?.remaining) <= 0) {
            await updateStatus(nb, 'delivered');
          }
        } catch {}
        // أتمتة الطباعة حسب النوع — عند اكتمال السداد فقط
        await autoPrintPaidBill(nb);
      }
    } catch (e: any) { palert(e?.message || t('billing.notifications.paymentError')); refreshSingleBill?.({ _id: id }); }
    finally { setMProcessing(false); }
  };

  // فتح إدارة الدفع من إشعار "عرض الطلب" — تُجلب الفاتورة (مدفوعة غالبًا) ثم تُفتح
  // + فتح إنشاء دليفري من مكالمة واردة (تطبيق الهاتف) برقم/بيانات المتصل
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const st = (location.state as any) || {};
    // تاب جديد من مكالمة هاتف (ديسكتوب): بيانات معلقة عبر التخزين — تُفتح في الطلب مباشرة
    try {
      const pend = localStorage.getItem('mte.pendingDeliveryTab');
      if (pend) {
        localStorage.removeItem('mte.pendingDeliveryTab');
        const pd = JSON.parse(pend);
        if (pd && pd.phone) {
          openDirectBill({
            phone: String(pd.phone || ''),
            customerName: String(pd.customerName || ''),
            address: String(pd.address || ''),
          });
        }
      }
    } catch {}
    if (st?.newDeliveryCall) {
      const nc = st.newDeliveryCall as any;
      navigate(location.pathname, { replace: true, state: {} });
      try {
        openDirectBill({
          phone: String(nc?.phone || ''),
          customerName: String(nc?.customerName || ''),
          address: String(nc?.address || ''),
        });
      } catch {}
    }
    if (st?.repeatOrder) {
      // إعادة آخر طلب عميل (من صفحة العملاء) — مسار الويب العادي؛ وضع التبويبات يستهلك المعلّق أدناه
      const rep = st.repeatOrder;
      navigate(location.pathname, { replace: true, state: {} });
      openFromPendingRepeat(rep);
    }
    if (st?.openPaymentForBill) {
      const bid = String(st.openPaymentForBill);
      navigate(location.pathname, { replace: true, state: {} });
      (async () => {
        try {
          const r: any = await api.getBill(bid);
          if (r?.success && r.data) setPayItemsBill(r.data);
          else palert(t('delivery.notifications.openBillFailed'));
        } catch { palert(t('delivery.notifications.openBillFailed')); }
      })();
    }
  }, [location.state]);

  // الطلبات المعلّقة من صفحة العملاء (وضع التبويبات يفقد location.state — نفس حيلة المكالمة الواردة):
  // مراقبة المفتاح حتى يصل الطلب مهما كانت طريقة التنقل، واستهلاكه مرة واحدة.
  useEffect(() => {
    const KEY = 'mte.pendingDeliveryOrder';
    const consume = () => {
      try {
        const raw = localStorage.getItem(KEY);
        if (!raw) return;
        localStorage.removeItem(KEY);
        const pd = JSON.parse(raw);
        if (pd) openFromPendingRepeat(pd);
      } catch {}
    };
    consume();
    const iv = setInterval(consume, 700);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleWhatsApp = (bill: any) => {
    const phone = String(bill.deliveryInfo?.phone || bill.customerPhone || '').replace(/[^0-9]/g, '');
    if (!phone) { palert(t('delivery.notifications.noPhone')); return; }
    const orgName = (user as any)?.organizationName || '';
    openWhatsAppChat(phone, buildWhatsAppText(bill, t, orgName));
  };

  const openLoyalty = (bill: any) => {
    const phone = String(bill.deliveryInfo?.phone || bill.customerPhone || '').replace(/[^0-9]/g, '');
    if (!phone) return;
    const hist = (bills || []).filter((b: any) => String(b.deliveryInfo?.phone || b.customerPhone || '').replace(/[^0-9]/g, '') === phone);
    const total = hist.reduce((s: number, b: any) => s + (Number(b.total) || 0), 0);
    setLoyal({ phone, name: bill.deliveryInfo?.customerName || bill.customerName, count: hist.length, total, points: Math.floor(total / 10), recent: hist.sort((a: any, b: any) => +new Date(b.createdAt) - +new Date(a.createdAt)).slice(0, 5) });
  };

  // إعادة نفس الطلب بضغطة: فاتورة جديدة بنفس بيانات العميل + نسخ الأصناف
  const reorder = async (oldBill: any) => {
    try {
      const full: any = await (api as any).getBill(oldBill._id || oldBill.id);
      const ob = full?.data || oldBill;
      const orders = Array.isArray(ob.orders) ? ob.orders : [];
      const payloadItems: any[] = [];
      for (const o of orders) {
        const items = Array.isArray((o as any)?.items) ? (o as any).items : [];
        for (const it of items) {
          const mid = (it as any).menuItem?._id || (typeof (it as any).menuItem === 'string' ? (it as any).menuItem : undefined);
          if (mid && /^[a-f\d]{24}$/i.test(String(mid))) {
            payloadItems.push({ menuItem: String(mid), quantity: it.quantity || 1, variant: it.variant || undefined, price: it.price, notes: it.notes || undefined });
          } else if (it.name) {
            payloadItems.push({ name: it.name, price: it.price || 0, quantity: it.quantity || 1, variant: it.variant || undefined });
          }
        }
      }
      if (!payloadItems.length) { palert(t('delivery.notifications.noRepeatableItems')); return; }
      const src = ob.deliveryInfo || {};
      const body: any = {
        fulfillmentType: 'delivery', billType: 'cafe',
        deliveryInfo: { phone: src.phone || '', address: src.address || '', customerName: src.customerName || ob.customerName || t('delivery.defaults.customerName'), deliveryFee: Number(src.deliveryFee) || 0 },
      };
      if (!body.deliveryInfo.phone.trim() || !body.deliveryInfo.address.trim()) { palert(t('delivery.notifications.missingCustomerData')); return; }
      const res: any = await (api as any).createBill?.(body) || await (api as any).request('/bills', { method: 'POST', body: JSON.stringify(body) });
      const created = res?.data || res;
      const newId = created?._id || created?.id;
      if (!newId) { palert(t('delivery.notifications.invoiceCreateFailed')); return; }
      await (api as any).updateBillAggregatedItems(newId, { items: payloadItems });
      setLoyal(null);
      if (refreshSingleBill) refreshSingleBill({ _id: newId });
      feedRef.current?.prepend(created._id ? created : { ...created, _id: newId });
      void feedRef.current?.refreshFirstPage();
      setBillToEdit(created._id ? created : { ...created, _id: created.id });
    } catch (e: any) { palert(e?.message || t('delivery.notifications.reorderFailed')); }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 via-white to-indigo-50 dark:from-gray-900 dark:via-gray-800 dark:to-gray-900 p-2.5 sm:p-6 space-y-4 sm:space-y-5">
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg border border-blue-100 dark:border-gray-700 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <div className="w-10 h-10 sm:w-12 sm:h-12 bg-gradient-to-br from-blue-600 to-indigo-600 rounded-xl flex items-center justify-center shadow text-white text-xl sm:text-2xl flex-shrink-0">🛵</div>
            <div className="min-w-0">
              <h1 className="text-xl sm:text-2xl font-extrabold text-gray-900 dark:text-white">{t('delivery.title')}</h1>
              <p className="text-sm text-gray-500 dark:text-gray-400">{t('delivery.header.subtitle', { count: stats.total, fees: stats.fees.toFixed(2) })}</p>
            </div>
          </div>
          <div className="flex items-center flex-wrap gap-2 w-full sm:w-auto">
            <button onClick={() => { setDashOpen(v => { const n = !v; try { localStorage.setItem('deliveryDashOpen', n ? '1' : '0'); } catch {} return n; }); }} title={t('delivery.header.toggleStatsTitle')} className="px-3 py-2 text-xs font-bold bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl text-gray-600 dark:text-gray-300">
              📊 {dashOpen ? t('delivery.header.hide') : t('delivery.header.stats')}
            </button>
            <button onClick={() => { const v = compact ? 'comfortable' : 'compact'; setDensity(v); try { localStorage.setItem('deliveryDensity', v); } catch {} }} title={t('delivery.header.toggleViewTitle')} className="px-3 py-2 text-xs font-bold bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl text-gray-600 dark:text-gray-300">
              {compact ? t('delivery.header.comfortable') : t('delivery.header.compact')}
            </button>
            <label className="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 cursor-pointer">
              <input type="checkbox" checked={autoPrint} onChange={e => { setAutoPrint(e.target.checked); try { localStorage.setItem('deliveryAutoPrint', e.target.checked ? '1' : '0'); } catch {} }} className="w-4 h-4 accent-blue-600" />
              {t('delivery.header.autoPrint')}
            </label>
            {canCreateDelivery(user) && (
              <button onClick={() => openDirectBill()} className="flex-1 sm:flex-none px-5 py-2.5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white rounded-xl font-bold shadow flex items-center justify-center gap-2">
                <Plus className="h-4 w-4" /> {t('delivery.newOrder')}
              </button>
            )}
          </div>
        </div>
        {dashOpen && (<>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
          {[
            { label: t('delivery.stats.all'), value: stats.total },
            { label: t('delivery.stats.new'), value: stats.draft },
            { label: t('delivery.stats.partial'), value: stats.partial },
            { label: t('delivery.stats.paid'), value: stats.paid },
          ].map(s => (
            <div key={s.label} className="bg-blue-50/60 dark:bg-gray-700/50 rounded-xl p-3 text-center border border-blue-100 dark:border-gray-600">
              <div className="text-xs text-gray-500 dark:text-gray-400">{s.label}</div>
              <div className="text-xl font-extrabold text-gray-900 dark:text-white">{s.value}</div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3">
          <div className="rounded-xl p-3 text-center border bg-white dark:bg-gray-700 border-gray-200 dark:border-gray-600"><div className="text-xs text-gray-500">{t('delivery.analytics.avgPrep')}</div><div className="text-lg font-extrabold">{analytics.avgPrep !== null ? t('delivery.analytics.minutesValue', { value: analytics.avgPrep }) : '—'}</div></div>
          <div className="rounded-xl p-3 text-center border bg-white dark:bg-gray-700 border-gray-200 dark:border-gray-600"><div className="text-xs text-gray-500">{t('delivery.analytics.avgDel')}</div><div className="text-lg font-extrabold">{analytics.avgDel !== null ? t('delivery.analytics.minutesValue', { value: analytics.avgDel }) : '—'}</div></div>
          <div className="rounded-xl p-3 text-center border bg-white dark:bg-gray-700 border-gray-200 dark:border-gray-600"><div className="text-xs text-gray-500">{t('delivery.analytics.onTime')}</div><div className="text-lg font-extrabold">{analytics.onTime !== null ? `${analytics.onTime}%` : '—'}</div></div>
          <div className="rounded-xl p-3 text-center border bg-white dark:bg-gray-700 border-gray-200 dark:border-gray-600"><div className="text-xs text-gray-500">{t('delivery.analytics.delivered')}</div><div className="text-lg font-extrabold">{analytics.n}</div></div>
        </div>
      </>)}
      </div>

      {dashOpen && (<>
      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-2xl p-4 text-center border-2 bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800">
          <div className="text-xs font-bold text-amber-700 dark:text-amber-300">{t('delivery.follow.new')}</div>
          <div className="text-2xl font-extrabold">{follow.prep}</div>
        </div>
        <div className="rounded-2xl p-4 text-center border-2 bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800">
          <div className="text-xs font-bold text-blue-700 dark:text-blue-300">{t('delivery.follow.partial')}</div>
          <div className="text-2xl font-extrabold">{follow.out}</div>
        </div>
        <div className={`rounded-2xl p-4 text-center border-2 ${follow.late > 0 ? 'bg-red-50 dark:bg-red-900/30 border-red-400 animate-pulse' : 'bg-gray-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700'}`}>
          <div className={`text-xs font-bold ${follow.late > 0 ? 'text-red-700 dark:text-red-300' : 'text-gray-500'}`}>{t('delivery.follow.late')}</div>
          <div className={`text-2xl font-extrabold ${follow.late > 0 ? 'text-red-700 dark:text-red-300' : ''}`}>{follow.late}</div>
        </div>
      </div>
      </>)}

      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow border border-gray-200 dark:border-gray-700 p-3 flex flex-wrap gap-2 items-center">
        <div className="flex gap-1.5">
          {([['unpaid', t('delivery.filters.unpaid')], ['paid', t('delivery.filters.paid')], ['all', t('delivery.filters.all')]] as const).map(([v, label]) => (
            <button
              key={v}
              onClick={() => setBillFilter(v)}
              className={`px-3 py-1.5 text-xs font-bold rounded-xl border transition-colors ${billFilter === v ? 'bg-blue-600 text-white border-blue-600' : 'bg-white dark:bg-gray-700 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-600'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex gap-1.5">
          {([['all', t('delivery.statusFilter.all')], ['preparing', t('delivery.statusFilter.preparing')], ['out_for_delivery', t('delivery.statusFilter.outForDelivery')], ['delivered', t('delivery.statusFilter.delivered')]] as const).map(([v, label]) => (
            <button
              key={v}
              onClick={() => setDeliveryStatus(v)}
              className={`px-3 py-1.5 text-xs font-bold rounded-xl border transition-colors ${deliveryStatus === v ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white dark:bg-gray-700 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-600'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="ml-auto relative w-full sm:w-64">
          <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
          <input id="delivery-search" value={search} onChange={e => setSearch(e.target.value)} placeholder={t('delivery.searchPlaceholder')} className="w-full pr-9 pl-9 py-2 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 outline-none text-gray-900 dark:text-gray-100" />
          {feed.refreshing && debouncedSearch.trim() ? (
            <span className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
          ) : search ? (
            <button onClick={() => setSearch('')} className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-lg leading-none" title={t('delivery.search.clearTitle')}>×</button>
          ) : null}
        </div>
      </div>
      {/* فلتر التاريخ/الوقت — يظهر فقط مع (مدفوعة/الكل)؛ غير المدفوعة تجلب الكل */}
      {datedMode && (
        <ConfigProvider locale={getAntdLocale(i18n.language)} direction={i18n.language === 'ar' ? 'rtl' : 'ltr'}>
          <div className="grid gap-2 sm:grid-cols-2 bg-white dark:bg-gray-800 rounded-2xl shadow border border-gray-200 dark:border-gray-700 p-3">
            <div className="flex items-center gap-2 bg-gray-50 dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 rounded-xl px-3 py-2">
              <CalendarDays className="h-4 w-4 text-violet-500 flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{t('bills.from', 'من')}</div>
                <div className="flex gap-1.5 items-center">
                  <DatePicker value={dateRange[0]} onChange={(d) => handleDateChange([d, dateRange[1]], 'start')} className="flex-1 min-w-0" />
                  <LocalizedTimePicker value={timeRange[0]} onChange={(tm) => handleTimeChange(tm, 'start')} className="w-24" />
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 bg-gray-50 dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 rounded-xl px-3 py-2">
              <CalendarDays className="h-4 w-4 text-emerald-500 flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{t('bills.to', 'إلى')}</div>
                <div className="flex gap-1.5 items-center">
                  <DatePicker value={dateRange[1]} onChange={(d) => handleDateChange([dateRange[0], d], 'end')} className="flex-1 min-w-0" />
                  <LocalizedTimePicker value={timeRange[1]} onChange={(tm) => handleTimeChange(tm, 'end')} className="w-24" />
                </div>
              </div>
            </div>
          </div>
        </ConfigProvider>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {feed.items.map((bill: any) => (
              <div key={String(bill._id || bill.id)}>
                <BillTableCard bill={bill} kind="delivery" compact={compact} showPhone={canSeeContacts}
                  method={payMethods[String(bill._id || bill.id)] || 'cash'} onMethodChange={(m) => setPayMethods(p => ({ ...p, [String(bill._id || bill.id)]: m }))}
                  drawer={payDrawers[String(bill._id || bill.id)] || 'delivery'} onDrawerChange={(d) => setPayDrawers(p => ({ ...p, [String(bill._id || bill.id)]: d }))}
                  canEdit={canEditDelivery(user)}
                  canPayFull={canPayFullDelivery(user)} canPayPartial={canPayPartialDelivery(user)}
                  onOpen={guardDeliveryEdit(setBillToEdit)} onAddItems={guardDeliveryEdit(setBillToEdit)} onEditItems={guardDeliveryEdit(setBillToEdit)}
                  onCollect={handleCollect} onPrint={handlePrint} onMove={(b: any) => { if (!canMoveBillDeliveryToTable(user)) { palert(t('common.permissionDenied')); return; } guardDeliveryEdit(setMoveBill)(b); }} onWhatsApp={handleWhatsApp}
                  onDelete={handleDelete} onCustomer={openLoyalty} onPayItems={guardDeliveryPartial(setPayItemsBill)} onPrepPrint={handlePrepPrint} onManage={openManage}
                  onDriverSave={(b, name) => updateStatus(b, b.deliveryInfo?.status || 'preparing', { driver: name })} />
              </div>
            ))}
        {feed.items.length===0 && !feed.refreshing && !feed.loading && <div className="col-span-full text-center py-12 bg-white dark:bg-gray-800 rounded-2xl border border-dashed border-gray-200 dark:border-gray-700 text-gray-400">{debouncedSearch.trim() ? t('delivery.empty.noResults', { query: debouncedSearch.trim() }) : t('delivery.empty.noOrders')}</div>}
      </div>
      <div ref={feed.sentinelRef} className="h-2" />
      {feed.loading && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4 animate-pulse">
              <div className="h-5 w-24 bg-gray-200 dark:bg-gray-700 rounded mb-2" />
              <div className="h-4 w-40 bg-gray-200 dark:bg-gray-700 rounded mb-2" />
              <div className="h-9 w-full bg-gray-200 dark:bg-gray-700 rounded-xl" />
            </div>
          ))}
        </div>
      )}
      {feed.error && (
        <div className="text-center py-3">
          <span className="text-sm text-red-500">{feed.error}</span>
          <button onClick={() => feed.loadMore()} className="ml-2 text-sm font-bold text-blue-600 underline">{t('delivery.list.retry')}</button>
        </div>
      )}
      {!feed.hasMore && feed.items.length > 0 && (
        <div className="text-center text-xs text-gray-400 py-2">{t('delivery.list.shownAll', { total: feed.total })}</div>
      )}

      {prepSelection && (
        <OrderPrintSectionsModal
          billLabel={(prepSelection.bill as any)?.billNumber ? getShortBillNumber((prepSelection.bill as any).billNumber) : String((prepSelection.bill as any)?._id || '').slice(-6)}
          sections={prepSelection.sections}
          selected={prepSelected}
          onToggle={(id) => setPrepSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))}
          onToggleAll={() => setPrepSelected((cur) => (cur.length === prepSelection.sections.length ? [] : prepSelection.sections.map((s) => s.id)))}
          onConfirm={confirmPrepPrint}
          onClose={() => setPrepSelection(null)}
        />
      )}
      {moveBill && (
        <ChangeTableModal
          billLabel={moveBill.billNumber ? getShortBillNumber(moveBill.billNumber) : String(moveBill._id).slice(-6)}
          tables={tables || []}
          getSectionName={(t: any) => (typeof t.section === 'object' ? t.section?.name : '') || ''}
          changing={false}
          onConfirm={(id) => handleMoveToTable(String(id))}
          onClose={() => setMoveBill(null)}
        />
      )}

      {payItemsBill && (
        <ItemPartialPayModal
          bill={payItemsBill}
          onClose={() => setPayItemsBill(null)}
          onSuccess={(updated: any) => { applyBill(updated?._id || updated?.id || payItemsBill?._id, updated); setPayItemsBill(null); }}
          canEditPaid={canPayPartialDelivery(user)}
          onRefreshBill={(updated: any) => { if (updated) { applyBill(updated?._id || updated?.id || payItemsBill?._id, updated); setPayItemsBill(updated); } }}
        />
      )}
      {manageBill && (
        <PaymentManagementModal
          isOpen={!!manageBill}
          selectedBill={manageBill}
          user={user}
          paymentAmount={mPayAmount} setPaymentAmount={setMPayAmount}
          paymentMethod={(payMethods[manageId] || 'cash') as PaymentMethod} setPaymentMethod={(m: PaymentMethod) => setPayMethods(p => ({ ...p, [manageId]: m }))}
          paymentDrawer={(payDrawers[manageId] || 'delivery') as CashDrawer} setPaymentDrawer={(d: CashDrawer) => setPayDrawers(p => ({ ...p, [manageId]: d }))}
          paymentReference={mPayRef} setPaymentReference={setMPayRef}
          isProcessingPayment={mProcessing}
          handlePaymentSubmit={handleManageSubmit}
          onSplitSubmit={handleDeliverySplit}
          handlePartialPayment={async (b: any) => { setManageBill(null); setPayItemsBill(b); }}
          handleEndSession={async () => {}}
          handleEditItemPayment={() => { const b = manageBill; setManageBill(null); if (b) setPayItemsBill(b); }}
          handleClosePaymentModal={() => setManageBill(null)}
          setShowCancelConfirmModal={(v: boolean) => { if (v && manageBill) { const b = manageBill; setManageBill(null); void handleDelete(b); } }}
          setShowChangeTableModal={(v: boolean) => { if (v && manageBill) { const b = manageBill; setManageBill(null); guardDeliveryEdit(setMoveBill)(b); } }}
          setNewTableNumber={() => {}}
          setShowSessionPaymentModal={() => {}}
          setShowPaymentModal={(v: boolean) => { if (!v) setManageBill(null); }}
          setActiveTab={() => {}} setActiveTab3={() => {}}
          getSessionCost={() => 0}
          formatCurrency={(n: number) => formatCurrencyUtil(Number(n) || 0, i18n.language, localStorage.getItem('organizationCurrency') || 'EGP')}
          showNotification={manageNotify}
        />
      )}

      <BillItemsEditModal
        isOpen={!!billToEdit}
        onClose={closeItemsModal}
        bill={billToEdit}
        onSaveAndManage={openManage}
        menuItems={menuItems || []}
        menuSections={menuSections || []}
        menuCategories={menuCategories || []}
        onSuccess={(updated: any) => {
          const nid = String(updated?._id || updated?.id || '');
          applyBill(nid, updated);
          if (updated) {
            setBills((prev: any[]) => prev.some((b: any) => String(b._id || b.id) === nid) ? prev : [updated, ...prev]);
            if (updated.status !== 'paid' && updated.status !== 'cancelled') feedRef.current?.prepend(updated);
            try {
              const di = updated.deliveryInfo || {};
              saveDeviceCustomer(di.customerName || updated.customerName || '', di.phone || updated.customerPhone || '', di.address || '');
            } catch {}
          }
          setBillToEdit(null);
        }}
        onPrepPrint={handlePrepPrint}
        printBothTogether={printBoth}
      />

      {loyal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setLoyal(null)}>
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl p-4 sm:p-6 w-full max-w-md border" onClick={e => e.stopPropagation()}>
            <h3 className="text-xl font-extrabold text-gray-900 dark:text-white flex items-center gap-2">{t('delivery.loyalty.title')}</h3>
            <div className="mt-2 font-bold">{loyal.name} — {loyal.phone}</div>
            <div className="grid grid-cols-3 gap-2 mt-3">
              <div className="rounded-xl bg-gray-50 dark:bg-gray-700 p-3 text-center"><div className="text-xs text-gray-500">{t('delivery.loyalty.orders')}</div><div className="text-xl font-extrabold">{loyal.count}</div></div>
              <div className="rounded-xl bg-gray-50 dark:bg-gray-700 p-3 text-center"><div className="text-xs text-gray-500">{t('delivery.loyalty.total')}</div><div className="text-xl font-extrabold">{loyal.total.toFixed(0)}</div></div>
              <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 p-3 text-center"><div className="text-xs text-gray-500">{t('delivery.loyalty.points')}</div><div className="text-xl font-extrabold text-amber-600">{loyal.points}</div></div>
            </div>
            <div className="mt-3 space-y-1">
              {loyal.recent.map((b: any) => (
                <div key={b._id || b.id} className="flex justify-between items-center text-sm border-b border-gray-100 dark:border-gray-700 py-1.5">
                  <span className="font-mono">#{String(b.billNumber || b._id).slice(-6)} — {fmtDT(b.createdAt)}</span>
                  <span className="flex items-center gap-2">
                    <span className="font-bold">{(b.total || 0).toFixed(2)}</span>
                    <button onClick={() => reorder(b)} title={t('delivery.loyalty.reorderTitle')} className="px-2 py-1 text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white rounded-lg">{t('delivery.loyalty.reorder')}</button>
                  </span>
                </div>
              ))}
            </div>
            <button onClick={() => setLoyal(null)} className="mt-4 w-full py-2 bg-gray-100 dark:bg-gray-700 rounded-xl font-bold">{t('delivery.loyalty.close')}</button>
          </div>
        </div>
      )}
    </div>
  );
};
export default Delivery;

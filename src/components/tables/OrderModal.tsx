import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { ShoppingCart, Search, X, Printer, CheckCircle, Table as TableIcon, Star } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useTranslation } from 'react-i18next';
import { useLanguage } from '../../context/LanguageContext';
import type { MenuItem, MenuSection, MenuCategory, Order } from '../../services/api';
import ModalPortal from '../ModalPortal';
import { ItemCard, OrderItemRow } from './OrderItems';
import { getTableDisplay, type LocalOrderItem } from './tableHelpers';
import { formatCurrency as formatCurrencyUtil } from '../../utils/formatters';

export interface OrderModalProps {
  table: { _id: string; number: string | number; name?: string };
  orderItems: LocalOrderItem[];
  setOrderItems: React.Dispatch<React.SetStateAction<LocalOrderItem[]>>;
  orderNotes: string; setOrderNotes: (n: string) => void;
  menuSections: MenuSection[]; menuCategories: MenuCategory[]; menuItems: MenuItem[];
  expandedSections: Record<string, boolean>; expandedCategories: Record<string, boolean>;
  toggleSection: (id: string) => void; toggleCategory: (id: string) => void;
  getCategoriesForSection: (id: string) => MenuCategory[];
  getItemsForCategory: (id: string) => MenuItem[];
  addItemToOrder: (item: MenuItem, variant?: string | null) => void;
  updateItemQuantity: (id: string, delta: number, variant?: string | null) => void;
  updateItemNotes: (id: string, notes: string, variant?: string | null) => void;
  removeItemFromOrder: (id: string, variant?: string | null) => void;
  calculateTotal: () => number;
  onSaveAndPrint: () => void; onSaveAndSend: () => void; onClose: () => void;
  loading: boolean; isEdit: boolean;
  canEditPrice?: boolean;
  onEditPrice?: (index: number, item: LocalOrderItem) => void;
  // الخصم الثابت المقدر من إعدادات المنشأة
  estimatedDiscount?: number;
  // الخصم اليدوي لكل طلب
  manualDiscount?: number;
  setManualDiscount?: (v: number) => void;
  manualDiscountType?: 'amount' | 'percent';
  setManualDiscountType?: (v: 'amount' | 'percent') => void;
  // إظهار حقل الخصم اليدوي — يُمرر من الصفحة حسب صلاحية canApplyManualDiscount
  canApplyDiscount?: boolean;
}


const OrderModal: React.FC<OrderModalProps> = ({
  table, orderItems, setOrderItems, orderNotes, setOrderNotes, menuSections, menuCategories, menuItems,
  expandedSections, expandedCategories, toggleSection, toggleCategory, getCategoriesForSection,
  getItemsForCategory, addItemToOrder, updateItemQuantity, updateItemNotes, removeItemFromOrder,
  calculateTotal, onSaveAndPrint, onSaveAndSend, onClose, loading, isEdit,
  canEditPrice, onEditPrice, estimatedDiscount = 0, manualDiscount = 0, setManualDiscount, manualDiscountType = 'percent', setManualDiscountType, canApplyDiscount = false,
}) => {
  const { t, i18n } = useTranslation();
  const { isRTL } = useLanguage();
  const { orders: contextOrders } = useApp() as any;
  const [searchQuery, setSearchQuery] = useState('');
  // نص النسبة المحلي: يفصل العرض عن القيمة المحسوبة ليسمح بالكتابة الحرة
  // (مسح، كسور، أرقام جزئية) دون أن يعيد الـ render الكتابة فوق ما يُكتب.
  const [pctText, setPctText] = useState<string | null>(null);
  useEffect(() => { setPctText(null); }, [manualDiscountType]);
  // لو الإجمالي تغيّر (إضافة صنف) والنسبة مكتوبة — أعد حساب المبلغ من نفس النسبة
  const totalForPct = calculateTotal();
  useEffect(() => {
    if (manualDiscountType !== 'percent') return;
    if (pctText == null || pctText === '') return;
    const raw = parseFloat(pctText);
    if (!Number.isFinite(raw)) return;
    const pct = Math.min(100, Math.max(0, raw));
    const expect = Math.round((totalForPct * pct) / 100);
    if (expect !== manualDiscount) setManualDiscount?.(expect);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalForPct]);
  // Mobile: tabbed view (menu | order) instead of 4 squeezed columns.
  const [mobileTab, setMobileTab] = useState<'menu' | 'order'>('menu');
  const searchInputRef = useRef<HTMLInputElement>(null);

  // ── مرة واحدة، لا تتغير في كل render ──────────────────────────────
  const cur = useRef(localStorage.getItem('organizationCurrency') || 'EGP').current;
  const fmt = useCallback((n: number) => formatCurrencyUtil(n, i18n.language, cur), [i18n.language, cur]);

  // ── map الكمية: O(1) بدل O(n) في كل صنف — with variant support ───────
  const qtyMap = useMemo(() => {
    const map: Record<string, number> = {};
    orderItems.forEach(i => { map[i.menuItem] = (map[i.menuItem] || 0) + i.quantity; });
    return map;
  }, [orderItems]);
  const qtyByVariantMap = useMemo(() => {
    const map: Record<string, Record<string, number>> = {};
    orderItems.forEach(i => {
      const v = i.variant || '';
      if (!map[i.menuItem]) map[i.menuItem] = {};
      // إضافة واحدة فقط — السطر الثاني المكرر كان يجمع الكمية مرتين (1 تظهر 2)
      map[i.menuItem][v] = (map[i.menuItem][v] || 0) + i.quantity;
    });
    return map;
  }, [orderItems]);

  // ── الأقسام النشطة ───────────────────────────────────────────────────
  const activeSections = useMemo(() =>
    menuSections.filter(s => s.isActive).sort((a, b) => a.sortOrder - b.sortOrder),
  [menuSections]);

  const [activeSectionId, setActiveSectionId] = useState<string>(() =>
    menuSections.find(s => s.isActive)?._id || menuSections.find(s => s.isActive)?.id || ''
  );
  const [activeCategoryId, setActiveCategoryId] = useState<string>('all');
  useEffect(() => { setActiveCategoryId('all'); }, [activeSectionId]);
  // لو المنيو لسه بيحمل أو activeSectionId فاضي، اختار أول قسم متاح تلقائياً (يضمن التوزيع يظهر في الإضافة والتعديل)
  useEffect(() => {
    if (!activeSectionId && activeSections.length > 0) {
      const firstId = (activeSections[0] as any).id || activeSections[0]._id;
      setActiveSectionId(String(firstId));
    }
  }, [activeSections, activeSectionId]);

  const activeSectionCategories = useMemo(() => {
    if (!activeSectionId) return [];
    return getCategoriesForSection(activeSectionId);
  }, [activeSectionId, menuCategories]);

  // ── الأصناف المعروضة — توزيع كامل: أقسام → فئات → أصناف + بحث + fallback للمنيو الكامل ──
  const displayedItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q) return menuItems.filter(i => i.isAvailable && i.name.toLowerCase().includes(q));
    if (!activeSectionId) return menuItems.filter(i => i.isAvailable);
    const cats = activeCategoryId === 'all'
      ? getCategoriesForSection(activeSectionId)
      : getCategoriesForSection(activeSectionId).filter(c => c._id === activeCategoryId || c.id === activeCategoryId);
    return cats.flatMap(cat => getItemsForCategory(String(cat._id || cat.id)));
  }, [searchQuery, activeSectionId, activeCategoryId, menuItems, getCategoriesForSection, getItemsForCategory]);

  // الأصناف الأكثر طلبًا مؤخرًا (من الطلبات المحملة) — شريط إضافة سريعة أعلى القائمة
  const favoriteItems = useMemo(() => {
    const counts = new Map<string, number>();
    for (const o of (contextOrders || []).slice(-400)) {
      for (const it of o?.items || []) {
        const id = String(it?.menuItem?._id || it?.menuItem?.id || it?.menuItem || '');
        if (id) counts.set(id, (counts.get(id) || 0) + (Number(it.quantity) || 1));
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([id]) => menuItems.find((m: any) => String(m._id || m.id) === id))
      .filter(Boolean) as MenuItem[];
  }, [contextOrders, menuItems]);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const itemRefsMap = useRef<Record<string, HTMLDivElement | null>>({});
  const [flashId, setFlashId] = useState<string | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [expandedNotes, setExpandedNotes] = useState<Record<string, boolean>>({});

  const prevLengthRef = useRef(orderItems.length);
  useEffect(() => {
    if (orderItems.length > prevLengthRef.current) {
      const last = orderItems[orderItems.length - 1];
      if (last) {
        if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
        setFlashId(last.menuItem);
        flashTimerRef.current = setTimeout(() => setFlashId(null), 700);
        setTimeout(() => { itemRefsMap.current[last.menuItem]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, 30);
      }
    }
    prevLengthRef.current = orderItems.length;
  }, [orderItems.length]);

  const handleAddWithFlash = useCallback((menuItem: MenuItem, variant?: string | null) => {
    addItemToOrder(menuItem, variant);
    let effPrice = menuItem.price;
    if (menuItem.variants && menuItem.variants.length > 0) {
      if (variant) {
        const m = menuItem.variants.find(v => v.size === variant);
        if (m) effPrice = m.price;
        else effPrice = menuItem.variants[0].price;
      } else {
        effPrice = menuItem.variants[0].price;
      }
    }
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    const flashKey = `${menuItem.id}::${variant || ''}::${effPrice}`;
    const fallbackKey = variant ? `${menuItem.id}::${variant}` : menuItem.id;
    setFlashId(flashKey);
    flashTimerRef.current = setTimeout(() => setFlashId(null), 700);
    setTimeout(() => {
      const el = itemRefsMap.current[flashKey] || itemRefsMap.current[fallbackKey] || itemRefsMap.current[menuItem.id];
      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 30);
  }, [addItemToOrder]);

  useEffect(() => {
    searchInputRef.current?.focus();
  }, []);

  useEffect(() => () => { if (flashTimerRef.current) clearTimeout(flashTimerRef.current); }, []);

  return (
    <ModalPortal>
    <div
      className="fixed inset-0 z-[300] flex bg-black/50"
      data-window-title={`${isEdit ? t('cafe.orderModal.editOrderTitle') : t('cafe.orderModal.newOrderTitle')} — ${t('cafe.orderModal.table', { number: getTableDisplay(table.number, i18n.language) })}`}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-white dark:bg-gray-900 w-full flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>

        {/* HEADER — بدون بحث */}
        <div className="bg-gradient-to-r from-orange-500 to-red-500 px-3 py-2 sm:px-4 sm:py-3 flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 bg-white/15 rounded-xl flex items-center justify-center ring-1 ring-white/25 flex-shrink-0">
              <ShoppingCart className="h-4 w-4 text-white" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg sm:text-2xl font-bold text-white truncate">{isEdit ? t('cafe.orderModal.editOrderTitle') : t('cafe.orderModal.newOrderTitle')}</h2>
              <p className="text-sm sm:text-base text-orange-100 flex items-center gap-1">
                <TableIcon className="h-3 w-3 flex-shrink-0" />
                {t('cafe.orderModal.table', { number: getTableDisplay(table.number, i18n.language) })}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            {orderItems.length > 0 && (
              <div className="bg-white/15 rounded-xl px-2.5 py-1 sm:px-3 sm:py-1.5 ring-1 ring-white/25 text-center min-w-[230px] sm:min-w-[280px]">
                {(estimatedDiscount > 0 || manualDiscount > 0) ? (
                  <div className="flex items-center justify-center gap-2 sm:gap-3">
                    <span className="text-base sm:text-lg font-bold text-white/85 line-through whitespace-nowrap">{fmt(calculateTotal())}</span>
                    <span className="text-base sm:text-lg font-bold text-yellow-200 whitespace-nowrap">{t('cafe.orderModal.discount', { amount: fmt(estimatedDiscount + manualDiscount) })}</span>
                    <span className="text-base sm:text-lg font-bold text-white whitespace-nowrap">{t('cafe.orderModal.net', { amount: fmt(calculateTotal() - estimatedDiscount - manualDiscount) })}</span>
                  </div>
                ) : (
                  <>
                    <p className="text-sm sm:text-base text-orange-100 leading-none">{t('cafe.orderModal.totalTitle')}</p>
                    <p className="text-base sm:text-lg font-bold text-white">{fmt(calculateTotal())}</p>
                  </>
                )}
              </div>
            )}
            <button onClick={onClose} className="w-8 h-8 bg-white/15 hover:bg-white/25 rounded-xl flex items-center justify-center text-white ring-1 ring-white/25 transition-all">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Mobile tabs: menu | order */}
        <div className="lg:hidden flex-shrink-0 grid grid-cols-2 gap-1 p-1.5 bg-gray-100 dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700">
          <button
            type="button"
            onClick={() => setMobileTab('menu')}
            className={`py-2 rounded-lg text-sm font-bold transition-all ${mobileTab === 'menu' ? 'bg-white dark:bg-gray-700 text-orange-600 dark:text-orange-400 shadow' : 'text-gray-500 dark:text-gray-400'}`}
          >
            {t('cafe.orderModal.menuTab')}
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('order')}
            className={`py-2 rounded-lg text-sm font-bold transition-all flex items-center justify-center gap-1.5 ${mobileTab === 'order' ? 'bg-white dark:bg-gray-700 text-green-700 dark:text-green-400 shadow' : 'text-gray-500 dark:text-gray-400'}`}
          >
            {t('cafe.orderModal.orderTab')}
            {orderItems.length > 0 && (
              <span className="min-w-[20px] h-5 px-1 bg-green-500 text-white text-xs font-bold rounded-full flex items-center justify-center leading-none">{orderItems.length}</span>
            )}
          </button>
        </div>

        {/* BODY */}
        <div className="flex-1 flex overflow-hidden min-h-0">

          {/* Col 1: Sections (desktop columns; chips on mobile) */}
          {!searchQuery.trim() && (
            <div className="w-24 lg:w-28 flex-shrink-0 hidden lg:flex flex-col border-l border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
              <div className="px-2 py-2 border-b border-gray-100 dark:border-gray-700 flex-shrink-0">
                <p className="text-base font-semibold text-gray-400 dark:text-gray-500 text-center">{t('cafe.orderModal.sections')}</p>
              </div>
              <div className="flex-1 overflow-y-auto py-1.5 px-1.5 space-y-1">
                {activeSections.map(sec => {
                  const hasCats = getCategoriesForSection(sec.id).length > 0;
                  if (!hasCats) return null;
                  const isAct = activeSectionId === sec.id;
                  return (
                    <button key={sec.id} onClick={() => setActiveSectionId(sec.id)}
                      className={`w-full px-2 py-2 rounded-lg text-base font-medium transition-all text-right leading-snug ${isAct ? 'bg-orange-500 text-white shadow-sm' : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'}`}>
                      {sec.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Col 2: Categories (desktop columns; chips on mobile) */}
          {!searchQuery.trim() && activeSectionCategories.length > 1 && (
            <div className="w-24 lg:w-28 flex-shrink-0 hidden lg:flex flex-col border-l border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900">
              <div className="px-2 py-2 border-b border-gray-100 dark:border-gray-700 flex-shrink-0">
                <p className="text-base font-semibold text-gray-400 dark:text-gray-500 text-center">{t('cafe.orderModal.categories')}</p>
              </div>
              <div className="flex-1 overflow-y-auto py-1.5 px-1.5 space-y-1">
                <button onClick={() => setActiveCategoryId('all')}
                  className={`w-full px-2 py-2 rounded-lg text-base font-medium transition-all text-right ${activeCategoryId === 'all' ? 'bg-gray-800 dark:bg-gray-200 text-white dark:text-gray-900 shadow-sm' : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'}`}>
                  {t('cafe.orderModal.all')}
                </button>
                {activeSectionCategories.map(cat => {
                  const catId = cat._id || cat.id;
                  const isAct = activeCategoryId === catId;
                  const count = getItemsForCategory(cat.id).length;
                  if (count === 0) return null;
                  return (
                    <button key={catId} onClick={() => setActiveCategoryId(catId)}
                      className={`w-full px-2 py-2 rounded-lg text-base font-medium transition-all text-right leading-snug ${isAct ? 'bg-gray-800 dark:bg-gray-200 text-white dark:text-gray-900 shadow-sm' : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'}`}>
                      <span className="block">{cat.name}</span>
                      <span className={`text-base ${isAct ? 'text-white/70 dark:text-gray-700' : 'text-gray-400'}`}>{count}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Col 3: Items */}
          <div className={`flex-1 flex-col min-h-0 min-w-0 bg-gray-50 dark:bg-gray-900 ${mobileTab === 'menu' ? 'flex' : 'hidden'} lg:flex`}>

            {/* Mobile chips: sections + categories */}
            {!searchQuery.trim() && (
              <div className="lg:hidden flex-shrink-0 px-2 pt-2 space-y-1.5">
                <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                  {activeSections.map(sec => {
                    const hasCats = getCategoriesForSection(sec.id).length > 0;
                    if (!hasCats) return null;
                    const isAct = activeSectionId === sec.id;
                    return (
                      <button key={sec.id} onClick={() => setActiveSectionId(sec.id)}
                        className={`flex-shrink-0 px-3 py-1.5 rounded-full text-sm font-bold whitespace-nowrap transition-all ${isAct ? 'bg-orange-500 text-white shadow' : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-gray-700'}`}>
                        {sec.name}
                      </button>
                    );
                  })}
                </div>
                {activeSectionCategories.length > 1 && (
                  <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                    <button onClick={() => setActiveCategoryId('all')}
                      className={`flex-shrink-0 px-3 py-1.5 rounded-full text-sm font-medium whitespace-nowrap transition-all ${activeCategoryId === 'all' ? 'bg-gray-800 dark:bg-gray-200 text-white dark:text-gray-900 shadow' : 'bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 border border-gray-200 dark:border-gray-700'}`}>
                      {t('cafe.orderModal.all')}
                    </button>
                    {activeSectionCategories.map(cat => {
                      const catId = cat._id || cat.id;
                      const isAct = activeCategoryId === catId;
                      const count = getItemsForCategory(cat.id).length;
                      if (count === 0) return null;
                      return (
                        <button key={catId} onClick={() => setActiveCategoryId(catId)}
                          className={`flex-shrink-0 px-3 py-1.5 rounded-full text-sm font-medium whitespace-nowrap transition-all ${isAct ? 'bg-gray-800 dark:bg-gray-200 text-white dark:text-gray-900 shadow' : 'bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 border border-gray-200 dark:border-gray-700'}`}>
                          {cat.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* البحث داخل الأصناف */}
            <div className="px-2 pt-2 pb-1.5 flex-shrink-0">
              <div className="relative">
                <Search className={`absolute ${isRTL ? 'right-2.5' : 'left-2.5'} top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400 pointer-events-none`} />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  onKeyDown={e => {
                    // مسح باركود (ينتهي بـ Enter): مطابقة فورية بالباركود/SKU ثم الاسم الدقيق
                    if (e.key !== 'Enter') return;
                    const code = searchQuery.trim();
                    if (!code) return;
                    const byBarcode = menuItems.find((m: any) => m.isAvailable && (m.variants || []).some((v: any) => String(v.barcode || '') === code || String(v.sku || '') === code));
                    if (byBarcode) {
                      const v = ((byBarcode as any).variants || []).find((x: any) => String(x.barcode || '') === code || String(x.sku || '') === code);
                      handleAddWithFlash(byBarcode, v?.size || null);
                      setSearchQuery('');
                      return;
                    }
                    const exact = menuItems.find((m: any) => m.isAvailable && !((m as any).variants?.length > 1) && String(m.name || '').trim().toLowerCase() === code.toLowerCase());
                    if (exact) {
                      handleAddWithFlash(exact);
                      setSearchQuery('');
                    }
                  }}
                  placeholder={t('cafe.orderModal.searchPlaceholder')}
                  className={`w-full ${isRTL ? 'pr-8 pl-7' : 'pl-8 pr-7'} py-1.5 text-base rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:ring-1 focus:ring-orange-400 focus:border-orange-400 outline-none transition-all`}
                />
                {searchQuery && (
                  <button onClick={() => setSearchQuery('')} className={`absolute ${isRTL ? 'left-2' : 'right-2'} top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600`}>
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            {!searchQuery.trim() && favoriteItems.length > 0 && (
              <div className="px-2 pb-1.5 flex-shrink-0 flex items-center gap-1.5 overflow-x-auto">
                <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-600 dark:text-amber-400 whitespace-nowrap flex-shrink-0">
                  <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                  {t('billEdit.favorites', 'الأكثر طلبًا')}
                </span>
                {favoriteItems.map((it: any) => (
                  <button
                    key={String(it._id || it.id)}
                    onClick={() => handleAddWithFlash(it)}
                    className="whitespace-nowrap px-2.5 py-1.5 min-h-[36px] rounded-lg text-xs font-bold bg-amber-50 hover:bg-amber-100 dark:bg-amber-900/25 dark:hover:bg-amber-900/40 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-900/50 transition-colors flex-shrink-0"
                  >
                    {it.name} · {fmt((it.variants?.[0]?.price ?? it.price) || 0)}
                  </button>
                ))}
              </div>
            )}

            <div className="px-2 py-1 border-b border-gray-100 dark:border-gray-700 flex-shrink-0 flex items-center justify-between">
              <p className="text-base font-semibold text-gray-400 dark:text-gray-500">
                {searchQuery
                  ? t('cafe.orderModal.searchResults')
                  : (activeSectionCategories.find(c => (c._id || c.id) === activeCategoryId)?.name
                    || activeSections.find(s => s.id === activeSectionId)?.name
                    || t('cafe.orderModal.itemsFallback'))}
              </p>
              {displayedItems.length > 0 && <span className="text-base text-gray-400">{displayedItems.length}</span>}
            </div>
            <div className="flex-1 overflow-y-auto p-1.5 min-h-0">
              {displayedItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full text-gray-300 dark:text-gray-600 select-none">
                  <Search className="h-8 w-8 mb-2 opacity-30" />
                  <p className="text-base">{searchQuery ? t('cafe.orderModal.noResults') : t('cafe.orderModal.chooseSection')}</p>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 gap-1">
                  {displayedItems.map(item => (
                    <ItemCard
                      key={item.id}
                      item={item}
                      qty={qtyMap[item.id] || 0}
                      qtyByVariant={qtyByVariantMap[item.id]}
                      onAdd={handleAddWithFlash}
                      fmt={fmt}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Col 4: Order — أوسع */}
          <div className={`w-full lg:w-80 xl:w-96 flex-shrink-0 flex-col border-r border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 ${mobileTab === 'order' ? 'flex flex-1 min-h-0' : 'hidden'} lg:flex`}>
            <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-700 flex-shrink-0">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <div className="w-1 h-4 bg-gradient-to-b from-green-400 to-emerald-500 rounded-full"></div>
                  <span className="font-bold text-gray-800 dark:text-gray-100 text-base">{t('cafe.orderModal.orders')}</span>
                  {orderItems.length > 0 && (
                    <span className="min-w-[18px] h-[18px] px-1 bg-green-100 dark:bg-green-900/50 text-green-700 dark:text-green-300 text-base font-bold rounded-full flex items-center justify-center leading-none">{orderItems.length}</span>
                  )}
                </div>
              </div>
            </div>

            <div ref={scrollContainerRef} className="flex-1 overflow-y-auto px-2 py-2 space-y-1.5 min-h-0">
              {orderItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full select-none">
                  <ShoppingCart className="h-8 w-8 text-gray-200 dark:text-gray-700 mb-1" />
                  <p className="text-base text-gray-300 dark:text-gray-600">{t('cafe.orderModal.noItems')}</p>
                </div>
              ) : orderItems.map((item, idx) => {
                const compositeKey = item.variant ? `${item.menuItem}::${item.variant}::${item.price}` : `${item.menuItem}::${item.price}`;
                return (
                <div key={compositeKey + idx} ref={el => { itemRefsMap.current[compositeKey] = el as HTMLDivElement | null; if (!item.variant) itemRefsMap.current[item.menuItem] = el as HTMLDivElement | null; }}>
                  <OrderItemRow
                    item={item}
                    isFlash={flashId === compositeKey || flashId === item.menuItem}
                    isExpanded={!!expandedNotes[compositeKey]}
                    onMinus={() => setOrderItems(prev => { const cp=[...prev]; const it=cp[idx]; if(!it) return prev; const q=it.quantity-1; if(q<=0) cp.splice(idx,1); else cp[idx]={...it, quantity:q}; return cp; })}
                    onPlus={() => setOrderItems(prev => { const cp=[...prev]; const it=cp[idx]; if(!it) return prev; cp[idx]={...it, quantity:it.quantity+1}; return cp; })}
                    onQuantityChange={v => setOrderItems(prev => { const cp=[...prev]; if(cp[idx]) cp[idx]={...cp[idx], quantity:v}; return cp; })}
                    onRemove={() => setOrderItems(prev => prev.filter((_, i) => i !== idx))}
                    onToggleNote={() => setExpandedNotes(p => ({ ...p, [compositeKey]: !p[compositeKey] }))}
                    onNoteChange={v => setOrderItems(prev => { const cp=[...prev]; if(cp[idx]) cp[idx]={...cp[idx], notes:v}; return cp; })}
                    notePlaceholder={t('cafe.orderModal.itemNotesPlaceholder')}
                    fmt={fmt}
                    canEditPrice={canEditPrice}
                    onEditPrice={onEditPrice ? () => onEditPrice(idx, item) : undefined}
                  />
                </div>
                );
              })}
            </div>

            <div className="px-2 pt-2 pb-1 border-t border-gray-100 dark:border-gray-700 flex-shrink-0">
              <textarea value={orderNotes} onChange={e => setOrderNotes(e.target.value)}
                placeholder={t('cafe.orderModal.orderNotesPlaceholder')} rows={2}
                className="w-full text-base border border-gray-200 dark:border-gray-700 rounded-lg px-2 py-1.5 bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 placeholder-gray-400 resize-none focus:ring-1 focus:ring-orange-400 outline-none" />
            </div>

            {setManualDiscount && canApplyDiscount && (
              <div className="px-2 pb-1 flex-shrink-0">
                <label className="text-sm font-semibold text-gray-500 dark:text-gray-400 block mb-1">
                  {t('billing.discountPercentageLabel', 'الخصم اليدوي')}
                </label>
                <div className="flex items-center gap-1.5">
                  {manualDiscountType === 'percent' ? (
                  <input
                    type="text"
                    inputMode="decimal"
                    dir="ltr"
                    value={pctText ?? (manualDiscount > 0 && calculateTotal() > 0 ? ((manualDiscount / calculateTotal()) * 100).toFixed(1).replace(/\.0$/, '') : '')}
                    onChange={e => {
                      const text = e.target.value.replace(/[^0-9.]/g, '');
                      // اسمح بنقطة واحدة فقط
                      const parts = text.split('.');
                      const clean = parts.length > 2 ? parts[0] + '.' + parts.slice(1).join('') : text;
                      setPctText(clean);
                      const raw = parseFloat(clean);
                      if (!Number.isFinite(raw)) { setManualDiscount(0); return; }
                      const pct = Math.min(100, Math.max(0, raw));
                      const total = calculateTotal() || 0;
                      setManualDiscount(Math.round((total * pct) / 100));
                    }}
                    onBlur={() => setPctText(null)}
                    placeholder="0%"
                    className="flex-1 text-base border border-gray-200 dark:border-gray-700 rounded-lg px-2 py-1.5 bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:ring-1 focus:ring-orange-400 outline-none"
                  />
                  ) : (
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={manualDiscount || ''}
                    onChange={e => {
                      const raw = parseFloat(e.target.value) || 0;
                      setManualDiscount(Math.max(0, raw));
                    }}
                    placeholder="0"
                    className="flex-1 text-base border border-gray-200 dark:border-gray-700 rounded-lg px-2 py-1.5 bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:ring-1 focus:ring-orange-400 outline-none"
                  />
                  )}
                  {setManualDiscountType && (
                    <button
                      type="button"
                      onClick={() => { setPctText(null); setManualDiscountType(manualDiscountType === 'amount' ? 'percent' : 'amount'); }}
                      className={`px-2 py-1 text-xs font-bold rounded-lg border transition-colors ${manualDiscountType === 'percent' ? 'bg-purple-100 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400 border-purple-300' : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-600'}`}
                      title={manualDiscountType === 'amount' ? t('cafe.orderModal.toPercentTitle') : t('cafe.orderModal.toAmountTitle')}
                    >
                      {manualDiscountType === 'percent' ? '%' : t('cafe.orderModal.currency')}
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="px-2 pb-3 flex-shrink-0 space-y-1.5">
              <div className="flex gap-1.5">
                <button onClick={onSaveAndSend} disabled={loading || orderItems.length === 0}
                  className="flex-1 py-2 border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 hover:bg-gray-50 text-gray-600 dark:text-gray-300 font-medium text-base rounded-lg flex items-center justify-center gap-1 transition-all disabled:opacity-50">
                  {loading
                    ? <><svg className="animate-spin h-3 w-3" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>{t('cafe.orderModal.saving')}</>
                    : <><CheckCircle className="h-3 w-3 text-green-500" />{t('cafe.orderModal.save')}</>}
                </button>
                <button onClick={onSaveAndPrint} disabled={loading || orderItems.length === 0}
                  className="flex-1 py-2 border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/20 hover:bg-blue-100 text-blue-600 dark:text-blue-400 font-medium text-base rounded-lg flex items-center justify-center gap-1 transition-all disabled:opacity-50">
                  <Printer className="h-3 w-3" />{t('cafe.orderModal.saveAndPrint')}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
    </ModalPortal>
  );
};

export default OrderModal;

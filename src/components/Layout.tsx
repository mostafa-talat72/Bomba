import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Outlet, Link, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import appIcon from '../assets/app-icon.png';
import {
  Home,
  Truck,
  Gamepad2,
  Monitor,
  BarChart3,
  Package,
  Wallet,
  Users,
  Settings,
  Menu,
  X,
  User,
  LogOut,
  Utensils,
  Bell,
  Server,
  Moon,
  Sun,
  Package2,
  CreditCard,
  DollarSign,
  ShoppingBag,
  ChefHat,
  Warehouse as WarehouseIcon,
  Table as TableIcon,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  RefreshCw,
  Maximize2,
  Minimize2,
  Printer,
  Activity,
  ScrollText,
  Clock
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useTheme } from '../context/ThemeContext';
import { useLanguage } from '../context/LanguageContext';
import { useTablesHeader } from '../context/TablesHeaderContext';
import { API_BASE_URL, isDesktopApp } from '../utils/apiBase';
import type { ExitModalProgress } from './ExitBackupModal';
import ExitConfirmModal, { ExitBlockers } from './ExitConfirmModal';
import { runBackupWithProgress } from '../utils/exitBackup';
import { useOrganization } from '../context/OrganizationContext';
import NotificationCenter from './NotificationCenter';
import LanStatusBadge from './LanStatusBadge';
import ConnectionStatus from './ConnectionStatus';
import PermissionGuard from './PermissionGuard';
import LanguageSwitcher from './LanguageSwitcher';
import ScrollButtons from './ScrollButtons';
import OccupiedTablesWarningModal from './OccupiedTablesWarningModal';
import { getOccupiedTablesCount, getOccupiedTablesNames, getUnpaidBillsLabelsByType, hasExitBlockers } from '../utils/occupiedTablesHelper';
import { useTabs, isTabablePath, normalizeTabPath } from '../context/TabsContext';
import protectedRoutes from './ProtectedRoutes';
import DesktopTabBar from './DesktopTabBar';
import DesktopDeliveryCallListener from './DesktopDeliveryCallListener';
import DesktopRingingCard from './DesktopRingingCard';

// عرف نوع read بشكل صحيح
interface NotificationRead {
  user: string;
  readAt: string;
}

const Layout = () => {
  const { t } = useTranslation();
  const { isRTL } = useLanguage();
  const { formatDate: formatOrgDate } = useOrganization();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem('sidebarCollapsed') === 'true'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('sidebarCollapsed', String(sidebarCollapsed)); } catch {}
  }, [sidebarCollapsed]);
  const location = useLocation();
  const navigate = useNavigate();
  const tabCtx = useTabs();
  const { user, logout, sessions, orders, notifications, subscriptionStatus, tables, bills } = useApp();
  const { isDarkMode, toggleDarkMode } = useTheme();
  const tablesHeader = useTablesHeader();
  const mainContentRef = useRef<HTMLElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const [subscriptionInfo, setSubscriptionInfo] = useState<any>(null);
  const [showLogoutPrintPrompt, setShowLogoutPrintPrompt] = useState(false);
  const currentUserId = user?._id || user?.id;
  const organizationOwnerId = user?.organization?.owner;
  const canPrintConsumptionOnLogout = user?.role === 'admin'
    || String(user?.role) === 'owner'
    || Boolean(currentUserId && organizationOwnerId && String(currentUserId) === String(organizationOwnerId));

  // ارتفاع الهيدر الفعلي كمتغير CSS — تثبت تحته أشرطة الصفحات بدون أرقام ثابتة تتكسر على الموبايل
  useEffect(() => {
    const header = headerRef.current;
    const main = mainContentRef.current;
    if (!header || !main) return;
    const apply = () => {
      main.style.setProperty('--app-header-h', `${header.offsetHeight}px`);
    };
    apply();
    // WebView قديم بلا ResizeObserver: نكتفي بالقياس الأولي وإعادة القياس عند تغيير المقاس
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(apply) : null;
    observer?.observe(header);
    window.addEventListener('resize', apply);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', apply);
    };
  }, []);

  // حساب عدد الجلسات النشطة لكل نوع
  const activePlaystationSessions = sessions.filter(s => s.status === 'active' && s.deviceType === 'playstation').length;
  const activeComputerSessions = sessions.filter(s => s.status === 'active' && s.deviceType === 'computer').length;
  // عدد الإشعارات غير المقروءة
  const unreadNotifications = notifications.filter(n => !n.readBy || !n.readBy.some((read: NotificationRead) => read.user === user?.id)).length;
  // عدد الطلبات قيد التجهيز (pending/preparing)
  const preparingOrders = orders.filter(o => o.status === 'pending' || o.status === 'preparing').length;
  // عدد الطلبات الجاهزة للتسليم (ready)
  const readyOrders = orders.filter(o => o.status === 'ready').length;

  // متغيرات للسحب
  const [touchStart, setTouchStart] = useState<number | null>(null);
  const [touchEnd, setTouchEnd] = useState<number | null>(null);
  const [showSwipeIndicator, setShowSwipeIndicator] = useState(true);

  // حالة modal الطاولات المشغولة
  const [showOccupiedWarning, setShowOccupiedWarning] = useState(false);
  const [isConfirmingLogout, setIsConfirmingLogout] = useState(false);

  // الحد الأدنى للمسافة المطلوبة للسحب
  const minSwipeDistance = 50;

   // إخفاء الإشارة البصرية بعد 5 ثوانٍ
  useEffect(() => {
    const timer = setTimeout(() => {
      setShowSwipeIndicator(false);
    }, 5000);

    return () => clearTimeout(timer);
  }, []);

  // منع إغلاق المتصفح عند وجود طاولات مشغولة أو دليفري/تيك أوي غير مدفوع
  // (يُتجاوز عند تأكيد تسجيل الخروج/الإغلاق — نفس flags حارس App)
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      let bypass = false;
      try {
        bypass =
          sessionStorage.getItem('bombaLogoutInProgress') === 'true' ||
          sessionStorage.getItem('bombaDesktopQuitting') === 'true';
      } catch {}
      if (!bypass && hasExitBlockers(tables, bills)) {
        e.preventDefault();
        e.returnValue = t('tables.occupiedWarning.confirmClose') || 'There are occupied tables. Are you sure you want to close?';
        return e.returnValue;
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [tables, bills, t]);

  // In-app logout confirm (fired by AuthContext instead of window.confirm).
  useEffect(() => {
    const openWarning = () => setShowOccupiedWarning(true);
    window.addEventListener('bomba:confirm-logout', openWarning);
    return () => window.removeEventListener('bomba:confirm-logout', openWarning);
  }, []);

  // جلب معلومات الاشتراك
  useEffect(() => {
    const fetchSubscription = async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/api/billing/subscription/status`, {
          headers: {
            Authorization: `Bearer ${localStorage.getItem('token')}`
          }
        });
        if (response.ok) {
          const data = await response.json();
          if (data.subscription) {
            setSubscriptionInfo(data.subscription);
          }
        }
      } catch (error) {
        console.error('Error fetching subscription:', error);
      }
    };

    if (user) {
      fetchSubscription();
    }
  }, [user]);

  const onTouchStart = (e: React.TouchEvent) => {
    setTouchEnd(null);
    setTouchStart(e.targetTouches[0].clientX);
  };

  const onTouchMove = (e: React.TouchEvent) => {
    setTouchEnd(e.targetTouches[0].clientX);
  };

  const onTouchEnd = () => {
    if (!touchStart || !touchEnd) return;

    const distance = touchStart - touchEnd;
    const isLeftSwipe = distance > minSwipeDistance;
    const isRightSwipe = distance < -minSwipeDistance;

    // التحقق من أن الشاشة صغيرة (mobile)
    const isMobile = window.innerWidth < 1024; // lg breakpoint

    if (isMobile) {
      if (isRTL) {
        // RTL: السحب من اليمين إلى اليسار لفتح الـ sidebar
        if (isLeftSwipe && !sidebarOpen) {
          setSidebarOpen(true);
        }
        // RTL: السحب من اليسار إلى اليمين لإغلاق الـ sidebar
        else if (isRightSwipe && sidebarOpen) {
          setSidebarOpen(false);
        }
      } else {
        // LTR: السحب من اليسار إلى اليمين لفتح الـ sidebar
        if (isRightSwipe && !sidebarOpen) {
          setSidebarOpen(true);
        }
        // LTR: السحب من اليمين إلى اليسار لإغلاق الـ sidebar
        else if (isLeftSwipe && sidebarOpen) {
          setSidebarOpen(false);
        }
      }
    }
  };

  const navigation = [
    { name: t('nav.dashboard'), href: '/dashboard', icon: Home, permissions: ['dashboard'] },
    { name: t('nav.tables', 'الطاولات'), href: '/tables', icon: TableIcon, permissions: ['tables', 'cafe', 'billing'], badgePreparing: preparingOrders, badgeReady: readyOrders },
    { name: t('nav.takeaway'), href: '/takeaway', icon: Package2, permissions: ['tables', 'cafe', 'billing', 'takeaway'] },
    { name: t('nav.delivery'), href: '/delivery', icon: Truck, permissions: ['tables', 'cafe', 'billing', 'delivery'] },
    { name: t('nav.bills', 'الفواتير'), href: '/bills', icon: Receipt, permissions: ['bills'] },
    { name: t('nav.customers', 'العملاء'), href: '/customers', icon: Users, permissions: ['customers'] },
    {
      name: t('nav.devices'),
      icon: Server,
      permissions: ['playstation', 'computer'],
      children: [
        { name: t('nav.playstation'), href: '/playstation', icon: Gamepad2, permissions: ['playstation'], badge: activePlaystationSessions },
        { name: t('nav.computer'), href: '/computer', icon: Monitor, permissions: ['computer'], badge: activeComputerSessions },
      ]
    },
    { name: t('nav.menu'), href: '/menu', icon: Utensils, permissions: ['menu'] },
    { name: t('nav.reports'), href: '/reports', icon: BarChart3, permissions: ['reports'] },
    { name: t('nav.consumptionReport'), href: '/consumption-report', icon: Package2, permissions: ['reports', 'consumption'] },
    { name: t('nav.soldItems'), href: '/sold-items', icon: ShoppingBag, permissions: ['soldItems'] },
    { name: t('nav.inventory'), href: '/inventory', icon: Package, permissions: ['inventory'] },
    { name: t('nav.warehouse'), href: '/warehouse', icon: WarehouseIcon, permissions: ['warehouse'] },
    { name: t('nav.kitchenDisplay'), href: '/kitchen-display', icon: ChefHat, permissions: ['kitchenDisplay'] },
    { name: t('nav.costs'), href: '/costs', icon: Wallet, permissions: ['costs'] },
    { name: t('nav.payroll'), href: '/payroll', icon: DollarSign, permissions: ['users', 'payroll'] },
    { name: t('nav.users'), href: '/users', icon: Users, permissions: ['users'] },
    { name: t('nav.shifts'), href: '/shifts', icon: Clock, permissions: ['shifts'] },
    { name: t('nav.auditLog'), href: '/audit-log', icon: ScrollText, permissions: ['auditLog'] },
    { name: t('nav.syncStatus'), href: '/sync-status', icon: Activity, permissions: ['syncStatus'] },
    { name: t('nav.notifications'), href: '/notifications', icon: Bell, permissions: ['dashboard', 'playstation', 'computer', 'tables', 'cafe', 'menu', 'billing', 'reports', 'inventory', 'warehouse', 'costs', 'users', 'settings', 'notifications'], badge: unreadNotifications },
    { name: t('nav.subscriptions'), href: '/subscription', icon: CreditCard, permissions: ['subscription'] },
    { name: t('nav.settings'), href: '/settings', icon: Settings, permissions: ['settings'] },
  ];

  const isActive = (href?: string) => !!href && location.pathname === href;

  // مزامنة التبويبات مع الراوتر + سكرول مستقل لكل تبويب (وضع الديسكتوب)
  const lastTabPathRef = useRef<string>(normalizeTabPath(location.pathname));
  useEffect(() => {
    const p = normalizeTabPath(location.pathname);
    const el = mainContentRef.current;
    if (!tabCtx.tabsOn) {
      lastTabPathRef.current = p;
      if (el) {
        el.scrollTo(0, 0);
      } else {
        window.scrollTo(0, 0);
      }
      return;
    }
    const prev = lastTabPathRef.current;
    if (prev !== p) {
      if (el) tabCtx.saveScroll(prev, el.scrollTop);
      lastTabPathRef.current = p;
      tabCtx.syncPath(p);
    }
    const y = tabCtx.getScroll(p) ?? 0;
    requestAnimationFrame(() => { try { el?.scrollTo(0, y); } catch {} });
  }, [location.pathname]);

  // Filter navigation items based on user permissions
  const getFilteredNavigation = () => {
    if (!user) return [];

    return navigation.filter(item => {
      if (user.permissions.includes('all')) return true;
      return item.permissions.some(permission => user.permissions.includes(permission));
    });
  };

  const filteredNavigation = getFilteredNavigation();

  // روابط مسطحة (شاملة أطفال الأجهزة) لبيانات التبويبات: اسم + أيقونة
  const tabLinks = useMemo(() => {
    const out: Array<{ name: string; href: string; icon?: any }> = [];
    filteredNavigation.forEach((item: any) => {
      if (item.href) out.push({ name: item.name, href: item.href, icon: item.icon });
      (item.children || []).forEach((ch: any) => {
        if (ch.href) out.push({ name: ch.name, href: ch.href, icon: ch.icon });
      });
    });
    return out;
  }, [filteredNavigation]);

  // اعتراض روابط السايدبار في وضع التبويبات: تنقل داخل التبويب النشط نفسه
  const handleNavLink = (e: React.MouseEvent, href?: string) => {
    setSidebarOpen(false);
    if (href && tabCtx.tabsOn && isTabablePath(href)) {
      e.preventDefault();
      tabCtx.navigateInTab(href);
    }
  };

  const hasOccupiedTables = useMemo(() => {
    if (!user || !Array.isArray(tables) || tables.length === 0) {
      return false;
    }

    const activeStatuses = new Set(['occupied', 'reserved']);

    const tableIdsWithStatus = new Set(
      tables
        .filter((table: any) => table && table.isActive !== false && activeStatuses.has(String(table.status || '').toLowerCase()))
        .map((table: any) => String(table._id || table.id))
    );

    const hasOpenBill = Array.isArray(bills) && bills.some((bill: any) => {
      const tableId = bill?.table?._id || bill?.table || bill?.tableId;
      if (!tableId) return false;

      const billStatus = String(bill?.status || '').toLowerCase();
      if (['paid', 'cancelled'].includes(billStatus)) return false;

      return tableIdsWithStatus.has(String(tableId));
    });

    const hasActiveSession = Array.isArray(sessions) && sessions.some((session: any) => {
      const status = String(session?.status || '').toLowerCase();
      const tableId = session?.table?._id || session?.table || session?.tableId;
      if (status !== 'active' || !tableId) return false;
      return tables.some((table: any) => String(table._id || table.id) === String(tableId));
    });

    return tableIdsWithStatus.size > 0 || hasOpenBill || hasActiveSession || hasExitBlockers(tables, bills);
  }, [user, tables, bills, sessions]);

  const unpaidExitLabels = useMemo(() => ({
    delivery: getUnpaidBillsLabelsByType(bills, 'delivery'),
    takeaway: getUnpaidBillsLabelsByType(bills, 'takeaway'),
  }), [bills]);

  // موانع الخروج/الإغلاق للنافذة الموحدة (طاولات + دليفري/تيك أوي غير مدفوع)
  const exitBlockers: ExitBlockers = useMemo(() => ({
    occCount: getOccupiedTablesCount(tables),
    occNames: getOccupiedTablesNames(tables),
    dCount: unpaidExitLabels.delivery.length,
    dLabels: unpaidExitLabels.delivery,
    tCount: unpaidExitLabels.takeaway.length,
    tLabels: unpaidExitLabels.takeaway,
  }), [tables, unpaidExitLabels]);

  const finishLogout = async () => {
    try { sessionStorage.removeItem('bombaExitGuard'); } catch {}
    await logout();
  };

  const requestLogout = () => {
    try { sessionStorage.removeItem('bombaExitGuard'); } catch {}
    setShowLogoutPrintPrompt(false);
    navigate('/consumption-report', { replace: true, state: { printOnLogout: true } });
  };

  const handleConfirmLogoutWithOccupied = async () => {
    setIsConfirmingLogout(true);
    setShowOccupiedWarning(false);

    try {
      if (canPrintConsumptionOnLogout) {
        setShowLogoutPrintPrompt(true);
      } else {
        await finishLogout();
      }
    } finally {
      setIsConfirmingLogout(false);
    }
  };

  const handleLogout = async () => {
    // ديسكتوب: نسخة احتياطية عند تسجيل الخروج أيضًا (نافذة الموقع أولًا)
    if (isDesktopApp && !exitDecidedRef.current) {
      setExitErr('');
      setExitProg({ percent: 0, phase: 'idle', detail: '' });
      setShowExitM(true);
      return;
    }
    await handleLogoutCore();
  };

  const handleLogoutCore = async () => {
    if (hasOccupiedTables) {
      setShowOccupiedWarning(true);
      return;
    }

    if (canPrintConsumptionOnLogout) {
      setShowLogoutPrintPrompt(true);
      return;
    }
    await finishLogout();
  };

  // نافذة النسخ عند تسجيل الخروج (ديسكتوب فقط — تسأل دائمًا، بلا تذكر)
  const [showExitM, setShowExitM] = useState(false);
  const [exitBusy, setExitBusy] = useState(false);
  const [exitProg, setExitProg] = useState<ExitModalProgress>({ percent: 0, phase: 'idle', detail: '' });
  const [exitErr, setExitErr] = useState('');
  const exitDecidedRef = useRef(false);
  // إلغاء نسخة الخروج الجارية من زر × — تُتجاهل نتيجتها المتأخرة
  const exitCancelRef = useRef(false);
  const exitBackup = async () => {
    exitCancelRef.current = false;
    setExitBusy(true);
    setExitErr('');
    try {
      const r = await runBackupWithProgress((p) =>
        setExitProg({ percent: p.percent, phase: p.phase, detail: p.detail })
      );
      if (exitCancelRef.current) return;
      if (!r.ok) {
        setExitErr(r.message || t('layout.backupFailed'));
        return;
      }
    } finally {
      if (!exitCancelRef.current) setExitBusy(false);
    }
    exitDecidedRef.current = true;
    setShowExitM(false);
    // تم التأكيد في النافذة الموحدة (شملت الموانع) — لا نافذة تحذير ثانية
    if (canPrintConsumptionOnLogout) {
      setShowLogoutPrintPrompt(true);
    } else {
      await finishLogout();
    }
  };
  const exitSkip = async () => {
    exitDecidedRef.current = true;
    setShowExitM(false);
    // تم التأكيد في النافذة الموحدة (شملت الموانع) — لا نافذة تحذير ثانية
    if (canPrintConsumptionOnLogout) {
      setShowLogoutPrintPrompt(true);
    } else {
      await finishLogout();
    }
  };
  // إلغاء من الموحدة: أثناء النسخ يُلغيها ويبقى، وإلا يغلق النافذة فقط
  const exitCancel = () => {
    if (exitBusy) {
      exitCancelRef.current = true;
      setExitBusy(false);
      setExitErr('');
      setExitProg({ percent: 0, phase: 'idle', detail: '' });
    }
    setShowExitM(false);
  };

  // حالة فتح قائمة الأجهزة
  const [devicesOpen, setDevicesOpen] = useState(false);

  return (
    <div className="flex flex-col h-screen bg-gray-50 dark:bg-gray-900 relative overflow-hidden container-responsive">
      <DesktopDeliveryCallListener />
      <DesktopRingingCard />
      {/* شريط التبويبات — أعلى التطبيق وفوق كل النوافذ المنبثقة */}
      {tabCtx.tabsOn && (
        <div className="relative z-[11000] flex-shrink-0">
          <DesktopTabBar links={tabLinks} />
        </div>
      )}
      <div className="flex flex-1 min-h-0 min-w-0 relative">
      {/* Sidebar Overlay (Mobile) */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black bg-opacity-50 dark:bg-opacity-70 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      {/* Sidebar */}
      <div
        className={`
          fixed inset-y-0 ${isRTL ? 'right-0' : 'left-0'} z-40 bg-white dark:bg-gray-950 shadow-lg transform transition-all duration-300 ease-in-out
          flex flex-col overflow-hidden
          ${sidebarCollapsed ? 'w-20' : 'w-64'}
          ${sidebarOpen ? 'translate-x-0' : (isRTL ? 'translate-x-full' : '-translate-x-full')}
          lg:relative lg:translate-x-0 ${sidebarCollapsed ? 'lg:w-20' : 'lg:w-64'} lg:z-10
        `}
        style={{ direction: isRTL ? 'rtl' : 'ltr' }}
      >
        {/* Sidebar Header */}
        <div className="flex items-center justify-between h-16 px-3 bg-orange-600 dark:bg-orange-700 text-white flex-shrink-0">
          <div className={"flex items-center min-w-0 " + (sidebarCollapsed ? "justify-center w-full" : "")}>
            <img src={appIcon} alt="MTE Systems" className={"h-11 w-11 sm:h-12 sm:w-12 rounded-xl shadow flex-shrink-0 object-contain " + (sidebarCollapsed ? "" : (isRTL ? "mr-2" : "ml-2"))} />
            {!sidebarCollapsed && <h1 className="text-lg sm:text-xl font-bold truncate ms-2">MTE Systems</h1>}
          </div>
          <div className="flex items-center gap-1 flex-shrink-0">
            <button
              onClick={() => setSidebarOpen(false)}
              className="lg:hidden flex-shrink-0 p-1 hover:bg-white/20 rounded-lg"
            >
              <X className="h-6 w-6 text-white" />
            </button>
          </div>
        </div>
        {/* User Info - collapsed: icon only */}
        <div className={"border-b border-gray-200 dark:border-gray-700 flex-shrink-0 " + (sidebarCollapsed ? "p-2 flex flex-col items-center gap-2" : "p-3 sm:p-4")}>
          <div className={"flex items-center min-w-0 " + (sidebarCollapsed ? "flex-col gap-1" : "")}>
            <div className="flex-shrink-0">
              <div className="w-8 h-8 sm:w-9 sm:h-9 bg-orange-100 dark:bg-orange-900 rounded-full flex items-center justify-center">
                <User className="h-4 w-4 text-orange-600 dark:text-orange-400" />
              </div>
            </div>
            {!sidebarCollapsed && (
              <>
                <div className={`${isRTL ? 'mr-2 sm:mr-3' : 'ml-2 sm:ml-3'} flex-1 min-w-0`}>
                  <p className="text-xs sm:text-sm font-medium text-gray-900 dark:text-gray-100 truncate">{user?.name}</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                    {user?.role === 'admin' ? t('roles.admin') :
                     user?.role === 'staff' ? t('roles.staff') :
                     user?.role === 'cashier' ? t('roles.cashier') :
                     user?.role === 'kitchen' ? t('roles.kitchen') : t('roles.staff')}
                  </p>
                </div>
                <div className={`flex items-center ${isRTL ? 'space-x-1 space-x-reverse' : 'space-x-1'}`}>
                  <button
                    onClick={() => { void toggleDarkMode(); }}
                    className="p-1 text-gray-400 hover:text-orange-600 dark:text-orange-400 dark:hover:text-orange-300 transition-colors duration-200 flex-shrink-0"
                    title={isDarkMode ? t('theme.switchToLight') : t('theme.switchToDark')}
                  >
                    {isDarkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                  </button>
                  <button
                    onClick={handleLogout}
                    className="p-1 text-gray-400 hover:text-red-600 dark:hover:text-red-400 transition-colors duration-200 flex-shrink-0"
                    title={t('auth.logout')}
                  >
                    <LogOut className="h-4 w-4" />
                  </button>
                </div>
              </>
            )}
            {sidebarCollapsed && (
              <div className="flex flex-col gap-1 mt-1">
                <button onClick={() => { void toggleDarkMode(); }} className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg" title={isDarkMode ? t('theme.switchToLight') : t('theme.switchToDark')}>
                  {isDarkMode ? <Sun className="h-4 w-4 text-gray-600 dark:text-gray-300" /> : <Moon className="h-4 w-4 text-gray-600 dark:text-gray-300" />}
                </button>
                <button onClick={handleLogout} className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg" title={t('auth.logout')}>
                  <LogOut className="h-4 w-4 text-gray-600 dark:text-gray-300" />
                </button>
              </div>
            )}
          </div>
        </div>
        {/* Navigation */}
        <nav className="mt-4 flex-1 overflow-y-auto pb-4">
          <div className="px-2 sm:px-3 space-y-1">
            {filteredNavigation.length === 0 ? (
              <div className="p-3 text-center">
                <div className="w-8 h-8 bg-red-100 dark:bg-red-900 rounded-full flex items-center justify-center mx-auto mb-2">
                  <svg className="w-4 h-4 text-red-600 dark:text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L3.732 16.5c-.77.833.192 2.5 1.732 2.5z" />
                  </svg>
                </div>
                <p className="text-xs text-red-600 dark:text-red-400 font-medium">{t('nav.noPages')}</p>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{t('nav.noPermissions')}</p>
              </div>
            ) : (
              filteredNavigation.map((item) => {
                if (item.name === t('nav.devices') && item.children) {
                  return (
                    <div key={item.name}>
                      <button
                        title={sidebarCollapsed ? item.name : undefined}
                        className={`group flex items-center w-full py-2 text-xs sm:text-sm font-medium rounded-md transition-colors duration-200 min-w-0 text-gray-700 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-gray-100 ${devicesOpen ? `bg-orange-50 dark:bg-orange-900/20 text-orange-700 dark:text-orange-300 ${isRTL ? 'border-r-4' : 'border-l-4'} border-orange-600` : ''} ${sidebarCollapsed ? 'justify-center px-2' : 'px-2 sm:px-3'}`}
                        onClick={() => setDevicesOpen((open) => !open)}
                      >
                        <item.icon className={`${sidebarCollapsed ? '' : (isRTL ? 'ml-2 sm:ml-3' : 'mr-2 sm:mr-3')} h-4 w-4 sm:h-5 sm:w-5 flex-shrink-0 ${sidebarCollapsed ? 'mx-auto' : ''}`} />
                        {!sidebarCollapsed && <span className="truncate">{item.name}</span>}
                        {!sidebarCollapsed && (
                          <span className={isRTL ? 'ml-auto' : 'mr-auto'}>
                            <svg className={`w-4 h-4 transition-transform duration-200 ${devicesOpen ? 'transform rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                            </svg>
                          </span>
                        )}
                      </button>
                      {devicesOpen && (
                        <div className={sidebarCollapsed ? 'flex flex-col items-center gap-1 mt-1' : 'pl-6 space-y-1'}>
                          {item.children.map((child) => (
                            <PermissionGuard
                              key={child.name}
                              requiredPermissions={child.permissions}
                              showIfNoPermission={false}
                            >
                              <Link
                                to={child.href}
                                title={sidebarCollapsed ? child.name : undefined}
                                className={`${isActive(child.href)
                                    ? `bg-orange-50 dark:bg-orange-900/20 text-orange-700 dark:text-orange-300 ${isRTL ? 'border-r-4' : 'border-l-4'} border-orange-600`
                                    : 'text-gray-700 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-gray-100'
                                    } group flex items-center py-2 text-xs sm:text-sm font-medium rounded-md transition-colors duration-200 min-w-0 ${sidebarCollapsed ? 'justify-center px-2' : 'px-2 sm:px-3'}`}
                                onClick={(e) => handleNavLink(e, child.href)}
                              >
                                <child.icon className={`${sidebarCollapsed ? '' : (isRTL ? 'ml-2 sm:ml-3' : 'mr-2 sm:mr-3')} h-4 w-4 sm:h-5 sm:w-5 flex-shrink-0 ${sidebarCollapsed ? 'mx-auto' : ''}`} />
                                {!sidebarCollapsed && <span className="truncate">{child.name}</span>}
                                {!sidebarCollapsed && (child.badge ?? 0) > 0 && (
                                  <span className={`${isRTL ? 'ml-2' : 'mr-2'} inline-flex items-center justify-center px-2 py-0.5 rounded-full text-xs font-bold bg-red-500 text-white`}>
                                    {child.badge}
                                  </span>
                                )}
                                {sidebarCollapsed && (child.badge ?? 0) > 0 && (
                                  <span className="absolute -top-1 -right-1 w-2 h-2 bg-red-500 rounded-full border-2 border-white dark:border-gray-950"></span>
                                )}
                              </Link>
                            </PermissionGuard>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                }
                const Icon = item.icon;
                return (
                  <PermissionGuard
                    key={item.name}
                    requiredPermissions={item.permissions}
                    showIfNoPermission={false}
                  >
                    <Link
                      to={item.href || '/'}
                      title={sidebarCollapsed ? item.name : undefined}
                      className={`${isActive(item.href)
                        ? `bg-orange-50 dark:bg-orange-900/20 text-orange-700 dark:text-orange-300 ${isRTL ? 'border-r-4' : 'border-l-4'} border-orange-600`
                        : 'text-gray-700 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-gray-100'
                        } group flex items-center py-2 text-xs sm:text-sm font-medium rounded-md transition-colors duration-200 min-w-0 relative ${sidebarCollapsed ? 'justify-center px-2' : 'px-2 sm:px-3'}`}
                      onClick={(e) => handleNavLink(e, item.href || '/')}
                    >
                      <Icon className={`${sidebarCollapsed ? '' : (isRTL ? 'ml-2 sm:ml-3' : 'mr-2 sm:mr-3')} h-4 w-4 sm:h-5 sm:w-5 flex-shrink-0 ${sidebarCollapsed ? 'mx-auto' : ''}`} />
                      {!sidebarCollapsed && <span className="truncate">{item.name}</span>}
                      {!sidebarCollapsed && (item.badge ?? 0) > 0 && (
                        <span className={`${isRTL ? 'ml-2' : 'mr-2'} inline-flex items-center justify-center px-2 py-0.5 rounded-full text-xs font-bold bg-red-500 text-white`}>
                          {item.badge}
                        </span>
                      )}
                      {sidebarCollapsed && (item.badge ?? 0) > 0 && (
                        <span className="absolute top-1 right-1 w-2 h-2 bg-red-500 rounded-full border border-white dark:border-gray-950"></span>
                      )}
                      {!sidebarCollapsed && Number(item.badgePreparing) > 0 && (
                        <span className={`${isRTL ? 'ml-1' : 'mr-1'} inline-flex items-center justify-center px-2 py-0.5 rounded-full text-xs font-bold bg-orange-500 text-white`}>
                          {item.badgePreparing}
                        </span>
                      )}
                      {sidebarCollapsed && Number(item.badgePreparing) > 0 && (
                        <span className="absolute top-1 left-1 w-1.5 h-1.5 bg-orange-500 rounded-full"></span>
                      )}
                      {!sidebarCollapsed && Number(item.badgeReady) > 0 && (
                        <span className={`${isRTL ? 'ml-1' : 'mr-1'} inline-flex items-center justify-center px-2 py-0.5 rounded-full text-xs font-bold bg-green-600 text-white`}>
                          {item.badgeReady}
                        </span>
                      )}
                      {sidebarCollapsed && Number(item.badgeReady) > 0 && (
                        <span className="absolute bottom-1 right-1 w-1.5 h-1.5 bg-green-600 rounded-full"></span>
                      )}
                    </Link>
                  </PermissionGuard>
                );
              })
            )}
          </div>
        </nav>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0">

        {/* Page Content (header lives inside the scroller as true sticky) */}
        <main
          ref={mainContentRef}
          className="flex-1 overflow-auto min-w-0 container-responsive bg-gray-50 dark:bg-gray-900"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        >
          {/* Subscription Warning Banner (scrolls away) */}
          {subscriptionInfo && subscriptionStatus === 'active' && (() => {
            const endDate = new Date(subscriptionInfo.endDate);
            const now = new Date();
            const daysLeft = Math.ceil((endDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

            if (daysLeft <= 5 && daysLeft > 0) {
              return (
                <div className="bg-yellow-50 dark:bg-yellow-900 border-b-2 border-yellow-400 dark:border-yellow-600 px-3 sm:px-4 py-2.5 flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-3 flex-1 min-w-0">
                    <svg className="h-5 w-5 text-yellow-600 dark:text-yellow-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                    </svg>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-yellow-800 dark:text-yellow-200">
                        ⚠️ {t('subscription.warning', { days: daysLeft })}
                      </p>
                    </div>
                  </div>
                  <a
                    href="/subscription"
                    className="inline-flex items-center px-3 py-1.5 border border-transparent text-xs font-medium rounded-md text-yellow-800 bg-yellow-100 hover:bg-yellow-200 dark:bg-yellow-800 dark:text-yellow-100 dark:hover:bg-yellow-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-yellow-500 flex-shrink-0"
                  >
                    {t('subscription.renewNow')}
                  </a>
                </div>
              );
            }
            return null;
          })()}

          {/* Top Bar — sticky inside the scroller: never overlaps content */}
          <header ref={headerRef} className="bg-white dark:bg-gray-800 shadow-sm border-b border-gray-200 dark:border-gray-700 sticky top-0 z-30">
            <div className="flex items-center justify-between gap-2 flex-wrap px-3 sm:px-6 py-2 sm:h-16 sm:py-0">
              <div className="flex items-center min-w-0">
                <button
                  onClick={() => setSidebarOpen(!sidebarOpen)}
                  className="lg:hidden p-2 rounded-md hover:bg-orange-50 dark:hover:bg-orange-900/20 flex-shrink-0"
                >
                  <Menu className="h-6 w-6 text-gray-900 dark:text-gray-100" />
                </button>
                <button
                  onClick={() => setSidebarCollapsed(v => !v)}
                  className="hidden lg:flex p-2 rounded-md hover:bg-gray-100 dark:hover:bg-gray-700 flex-shrink-0 ms-1"
                  title={sidebarCollapsed ? t('layout.showSidebar') : t('layout.hideSidebar')}
                >
                  {sidebarCollapsed ? <PanelLeftOpen className="h-5 w-5 text-gray-700 dark:text-gray-300" /> : <PanelLeftClose className="h-5 w-5 text-gray-700 dark:text-gray-300" />}
                </button>
                <h2 className="mr-2 sm:mr-4 text-base sm:text-xl font-semibold text-gray-900 dark:text-gray-100 truncate">
                  {filteredNavigation.find(item => isActive(item.href))?.name ||
                   (filteredNavigation.length === 0 ? t('nav.noPages') : t('nav.dashboard'))}
                </h2>
                {/* إشارة بصرية للسحب على الشاشات الصغيرة */}
                {showSwipeIndicator && (
                  <div className="lg:hidden hidden sm:flex items-center mr-2 text-xs text-gray-500 dark:text-gray-400 flex-shrink-0">
                    <span className="mr-1">{t('nav.swipeToOpen')}</span>
                    <div className="w-1 h-1 bg-gray-400 dark:bg-gray-500 rounded-full animate-pulse"></div>
                  </div>
                )}
              </div>

              <div className="flex items-center space-x-2 sm:space-x-4 space-x-reverse flex-shrink-0">
                {tablesHeader.actions && (
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <button onClick={tablesHeader.actions.openManagement}
                      className="bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors text-sm">
                      <Settings className="h-4 w-4" />
                      <span className="hidden sm:inline">{t('cafe.manageTables')}</span>
                    </button>
                    <button onClick={tablesHeader.actions.toggleFullscreen}
                      className="bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 p-2 rounded-lg flex items-center transition-colors" title={tablesHeader.actions.isFullscreen ? t('layout.exitFullscreen') : t('layout.fullscreen')}>
                      {tablesHeader.actions.isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                    </button>
                    <button onClick={tablesHeader.actions.refresh}
                      className="bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors text-sm" title={t('cafe.refresh')}>
                      <RefreshCw className="h-4 w-4" />
                      <span className="hidden sm:inline">{t('cafe.refresh')}</span>
                    </button>
                  </div>
                )}
                <LanguageSwitcher />
                <ConnectionStatus />
                <LanStatusBadge />
                <PermissionGuard requiredPermissions={['dashboard', 'playstation', 'computer', 'cafe', 'menu', 'billing', 'reports', 'inventory', 'costs', 'users', 'settings']}>
                  <NotificationCenter />
                </PermissionGuard>
                <div className="hidden sm:block text-sm text-gray-500 dark:text-gray-400">
                  {formatOrgDate(new Date(), {
                    weekday: 'long',
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric'
                  })}
                </div>
              </div>
            </div>
          </header>

          <div className="px-3 sm:px-6 py-2 pb-20 md:pb-2 w-full">
            {tabCtx.tabsOn ? (
              tabCtx.tabs.map((tb) => (
                <div key={tb.id} style={{ display: tb.id === tabCtx.activeId ? undefined : 'none' }}>
                  <Routes location={tb.path}>
                    {protectedRoutes}
                  </Routes>
                </div>
              ))
            ) : (
              <Outlet />
            )}
          </div>
        </main>
        </div>
      </div>
      {/* شريط تنقّل سفلي سريع للموبايل/التابلت (POS) */}
      <nav className="fixed bottom-0 inset-x-0 z-40 md:hidden bg-white/95 dark:bg-gray-800/95 backdrop-blur border-t border-gray-200 dark:border-gray-700" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <div className="grid grid-cols-5">
          {[
            { href: '/', label: t('layout.home', 'الرئيسية'), icon: Home },
            { href: '/tables', label: t('cafe.tables', 'الطاولات'), icon: TableIcon },
            { href: '/takeaway', label: t('layout.takeaway', 'تيك أوي'), icon: ShoppingBag },
            { href: '/bills', label: t('bills.title', 'الفواتير'), icon: Receipt },
            { href: '/customers', label: t('customers.title', 'العملاء'), icon: Users },
          ].map((item) => {
            const active = item.href === '/' ? location.pathname === '/' : location.pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <button
                key={item.href}
                onClick={(e) => handleNavLink(e, item.href)}
                className={`flex flex-col items-center justify-center gap-0.5 py-2 min-h-[56px] text-[11px] font-bold transition-colors ${active ? 'text-violet-600 dark:text-violet-400' : 'text-gray-500 dark:text-gray-400'}`}
              >
                <Icon className="h-5 w-5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
      <ScrollButtons mainContentRef={mainContentRef} />
      
      {/* Occupied Tables Warning Modal */}
      <OccupiedTablesWarningModal
        isOpen={showOccupiedWarning}
        occupiedTablesCount={getOccupiedTablesCount(tables)}
        occupiedTablesNames={getOccupiedTablesNames(tables)}
        unpaidDeliveryLabels={unpaidExitLabels.delivery}
        unpaidTakeawayLabels={unpaidExitLabels.takeaway}
        unpaidDeliveryCount={unpaidExitLabels.delivery.length}
        unpaidTakeawayCount={unpaidExitLabels.takeaway.length}
        onConfirm={handleConfirmLogoutWithOccupied}
        onCancel={() => setShowOccupiedWarning(false)}
        isLoading={isConfirmingLogout}
        actionType="logout"
      />
      {showLogoutPrintPrompt && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl dark:bg-gray-900">
            <div className="mb-4 flex items-center gap-3">
              <div className="rounded-full bg-blue-100 p-3 dark:bg-blue-900/30"><Printer className="h-6 w-6 text-blue-600" /></div>
              <h2 className="text-xl font-bold text-gray-900 dark:text-white">{t('auth.logout', 'تسجيل الخروج')}</h2>
            </div>
            <p className="mb-6 text-gray-600 dark:text-gray-300">
              {t('consumptionReport.logoutPrintPrompt', 'هل تريد طباعة تقرير الاستهلاك قبل تسجيل الخروج؟')}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <button onClick={finishLogout} className="rounded-lg bg-gray-100 px-4 py-2.5 font-semibold text-gray-900 dark:bg-gray-800 dark:text-white">
                {t('common.no', 'لا')}
              </button>
              <button onClick={requestLogout} className="rounded-lg bg-blue-600 px-4 py-2.5 font-semibold text-white">
                {t('common.yes', 'نعم، اطبع')}
              </button>
            </div>
          </div>
        </div>
      )}
      <ExitConfirmModal
        open={showExitM}
        mode="logout"
        busy={exitBusy}
        progress={exitProg}
        error={exitErr}
        blockers={exitBlockers}
        remember={false}
        setRemember={() => {}}
        showRemember={false}
        onBackup={() => void exitBackup()}
        onSkip={() => void exitSkip()}
        onCancel={() => exitCancel()}
      />
    </div>
  );
};

export default Layout;
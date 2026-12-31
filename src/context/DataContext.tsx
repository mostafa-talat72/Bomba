import React, { createContext, useContext, useState, useEffect, useRef, useCallback, ReactNode } from 'react';
import { io, Socket } from 'socket.io-client';
import { API_BASE_URL } from '../utils/apiBase';
import { getId, sameId } from '../utils/id';
import api, { Session, Order, InventoryItem, WarehouseItem, Bill, Cost, Device, MenuItem, MenuSection, MenuCategory, BillItem, User, Table, TableSection } from '../services/api';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from './AuthContext';
import { buildActivityToast } from '../utils/activityToast';
import { isToastKindEnabled, isKitchenAlarmOn, isSmartAlertsOn } from '../utils/notificationPrefs';
import { startKitchenAlarm, stopKitchenAlarm } from '../utils/kitchenAlarm';
import { setDataActionsRef } from './dataActionsRef';
import { safeGet, safeSet, safeSetJSON } from '../utils/safeStorage';

const toArabicNumbers = (num: number | string): string => {
  const arabicNumbers = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  return String(num).replace(/[0-9]/g, (digit) => arabicNumbers[parseInt(digit)]);
};

const formatNumber = (num: number | string, lang: string): string => {
  return lang === 'ar' ? toArabicNumbers(num) : String(num);
};

interface Notification {
  _id: string;
  id: string;
  title: string;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error' | 'session' | 'order' | 'inventory' | 'billing' | 'system';
  category: 'session' | 'order' | 'inventory' | 'billing' | 'system' | 'security' | 'backup';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  actionRequired: boolean;
  actionUrl?: string;
  actionText?: string;
  createdAt: string;
  readBy: Array<{ user: string; readAt: string }>;
  createdBy: { name: string };
}

export type Filter = {
  period?: 'today' | 'yesterday' | 'week' | 'month' | 'year';
  type?: 'daily' | 'monthly' | 'yearly';
  day?: string;
  month?: string;
  year?: string;
};

interface DataContextType {
  sessions: Session[];
  orders: Order[];
  inventory: InventoryItem[];
  bills: Bill[];
  costs: Cost[];
  devices: Device[];
  menuItems: MenuItem[];
  menuSections: MenuSection[];
  menuCategories: MenuCategory[];
  tableSections: any[];
  tables: any[];
  settings: any;
  inventoryItems: InventoryItem[];
  warehouseItems: WarehouseItem[];
  users: User[];
  notifications: any[];

  fetchSessions: () => Promise<void>;
  fetchOrders: () => Promise<void>;
  fetchInventory: () => Promise<void>;
  fetchBills: () => Promise<void>;
  fetchCosts: () => Promise<void>;
  fetchDashboardData: () => Promise<void>;
  setBills: React.Dispatch<React.SetStateAction<Bill[]>>;
  setOrders: React.Dispatch<React.SetStateAction<Order[]>>;
  setTables: React.Dispatch<React.SetStateAction<Table[]>>;
  setTableSections: React.Dispatch<React.SetStateAction<TableSection[]>>;
  fetchMenuItems: () => Promise<void>;
  fetchAvailableMenuItems: () => Promise<void>;
  fetchMenuSections: () => Promise<void>;
  fetchMenuCategories: (sectionId?: string) => Promise<void>;
  fetchDevices: () => Promise<void>;
  fetchInventoryItems: () => Promise<void>;
  fetchUsers: () => Promise<void>;
  fetchSettings: () => Promise<void>;
  fetchWarehouseItems: () => Promise<void>;

  refreshData: () => Promise<void>;
  forceRefreshData: () => Promise<void>;
  refreshSingleBill: (billRef: any) => void;

  createSession: (sessionData: any) => Promise<Session | null>;
  updateSession: (id: string, updates: any) => Promise<Session | null>;
  endSession: (id: string, customerName?: string) => Promise<Session | null>;

  createOrder: (orderData: any) => Promise<Order | null>;
  updateOrder: (id: string, updates: any) => Promise<Order | null>;
  deleteOrder: (id: string) => Promise<boolean>;

  createInventoryItem: (itemData: any) => Promise<InventoryItem | null>;
  updateInventoryItem: (id: string, updates: any) => Promise<InventoryItem | null>;
  updateStock: (id: string, stockData: any) => Promise<InventoryItem | null>;

  createWarehouseItem: (itemData: any) => Promise<WarehouseItem | null>;
  updateWarehouseItem: (id: string, updates: any) => Promise<WarehouseItem | null>;
  updateWarehouseStock: (id: string, stockData: any) => Promise<WarehouseItem | null>;
  transferToInventory: (data: { warehouseItemId: string; inventoryItemId?: string; quantity: number; price?: number; date?: string; reason?: string }) => Promise<boolean>;
  returnToWarehouse: (data: { inventoryItemId: string; warehouseItemId: string; quantity: number; price?: number; date?: string; reason?: string }) => Promise<boolean>;

  createBill: (billData: any) => Promise<Bill | null>;
  updateBill: (id: string, updates: any) => Promise<Bill | null>;
  addPayment: (id: string, paymentData: any) => Promise<Bill | null>;
  cancelBill: (id: string) => Promise<boolean>;
  getBillItems: (id: string) => Promise<BillItem[]>;
  addPartialPayment: (id: string, paymentData: any) => Promise<Bill | null>;
  addPartialPaymentAggregated: (id: string, paymentData: any) => Promise<Bill | null>;
  payForItems: (id: string, paymentData: any) => Promise<Bill | null>;
  paySessionPartial: (id: string, paymentData: any) => Promise<Bill | null>;
  updateBillAggregatedItems: (id: string, data: any) => Promise<Bill | null>;
  deleteBill: (id: string) => Promise<boolean>;

  createCost: (costData: any) => Promise<Cost | null>;
  updateCost: (id: string, updates: any) => Promise<Cost | null>;
  deleteCost: (id: string) => Promise<boolean>;

  createDevice: (deviceData: any) => Promise<Device | null>;
  updateDevice: (id: string, updates: any) => Promise<Device | null>;
  updateDeviceStatus: (id: string, status: string) => Promise<Device | null>;
  deleteDevice: (id: string) => Promise<boolean>;
  getDeviceStats: () => Promise<any>;

  createMenuItem: (itemData: any) => Promise<MenuItem | null>;
  updateMenuItem: (id: string, updates: any) => Promise<MenuItem | null>;
  deleteMenuItem: (id: string) => Promise<boolean>;
  mergeMenuItems: (itemIds: string[], name?: string) => Promise<MenuItem | null>;
  getMenuItemsByCategory: (category: string) => Promise<MenuItem[]>;
  getPopularMenuItems: (limit?: number) => Promise<MenuItem[]>;
  getMenuStats: () => Promise<any>;

  createMenuSection: (sectionData: any) => Promise<MenuSection | null>;
  updateMenuSection: (id: string, updates: any) => Promise<MenuSection | null>;
  deleteMenuSection: (id: string) => Promise<boolean>;

  createMenuCategory: (categoryData: any) => Promise<MenuCategory | null>;
  updateMenuCategory: (id: string, updates: any) => Promise<MenuCategory | null>;
  deleteMenuCategory: (id: string) => Promise<boolean>;

  fetchTableSections: () => Promise<any>;
  createTableSection: (sectionData: any) => Promise<any>;
  updateTableSection: (id: string, updates: any) => Promise<any>;
  deleteTableSection: (id: string) => Promise<boolean>;

  fetchTables: (sectionId?: string) => Promise<any>;
  getTableStatus: (id: string) => Promise<{ table: any; hasUnpaidOrders: boolean; orders: Order[]; bills?: Bill[] } | null>;
  createTable: (tableData: any) => Promise<any>;
  updateTable: (id: string, updates: any) => Promise<any>;
  deleteTable: (id: string) => Promise<boolean>;

  createUser: (userData: any) => Promise<User | null>;
  updateUser: (id: string, updates: any) => Promise<User | null>;
  deleteUser: (id: string) => Promise<boolean>;

  showNotification: (message: string, type?: 'success' | 'error' | 'warning' | 'info') => void;

  updateOrderItemPrepared: (orderId: string, itemIndex: number, data: { preparedCount: number }) => Promise<Order | null>;
  updateOrderStatus: (orderId: string, status: 'pending' | 'preparing' | 'ready' | 'delivered' | 'cancelled') => Promise<Order | null>;
  deliverItem: (orderId: string, itemIndex: number) => Promise<Order | null>;
  deliverOrderSection: (orderId: string, sectionId: string) => Promise<Order | null>;
  cancelOrder: (orderId: string, reason?: string) => Promise<Order | null>;
  createSessionWithExistingBill: (sessionData: any) => Promise<Session | null>;
  changeSessionTable: (sessionId: string, newTableId: string, options?: { silent?: boolean }) => Promise<any>;
  linkSessionToTable: (sessionId: string, tableId: string, options?: { silent?: boolean }) => Promise<any>;
  unlinkTableFromSession: (sessionId: string, customerName?: string, options?: { silent?: boolean }) => Promise<any>;
  updateSessionTimes: (sessionId: string, data: { startTime: string; endTime: string }, options?: { silent?: boolean }) => Promise<Session | null>;
  updateSessionStartTime: (sessionId: string, data: { startTime: string }) => Promise<Session | null>;
  updateControllersPeriodTime: (sessionId: string, periodIndex: number, newStartTime: string, newEndTime?: string, options?: { silent?: boolean }) => Promise<Session | null>;
  updateSessionCost: (sessionId: string) => Promise<any>;
  getRecentActivity: (limit?: number) => Promise<any[]>;

  getSalesReport: (filter: Filter, groupBy?: string) => Promise<any>;
  getSessionsReport: (filter: Filter, device?: string) => Promise<any>;
  getInventoryReport: (category?: string) => Promise<any>;
  getFinancialReport: (filter: Filter) => Promise<any>;

  getNotifications: (options?: { category?: string; unreadOnly?: boolean; limit?: number }) => Promise<Notification[]>;
  getNotificationStats: () => Promise<unknown>;
  markNotificationAsRead: (notificationId: string) => Promise<boolean>;
  markAllNotificationsAsRead: () => Promise<boolean>;
  deleteNotification: (notificationId: string) => Promise<boolean>;
  createNotification: (notificationData: any) => Promise<any>;
  sendNotificationToRole: (role: string, notificationData: any) => Promise<any>;
  sendNotificationToPermission: (permission: string, notificationData: any) => Promise<any>;
  broadcastNotification: (notificationData: any) => Promise<any>;
  forceRefreshNotifications: () => Promise<void>;

  exportReportToExcel: (reportType: string, filter: Filter) => Promise<void>;
  exportReportToPDF: (reportType: string, filter: Filter) => Promise<void>;

  updateUserProfile: (profileData: any) => Promise<boolean>;
  updateMyPrintSettings: (data: { useCustomPrintSettings?: boolean; printSettings?: Record<string, any> }) => Promise<boolean>;
  changePassword: (passwordData: any) => Promise<boolean>;
  updateNotificationSettings: (settings: any) => Promise<boolean>;
  updateGeneralSettings: (settings: any) => Promise<boolean>;
  getNotificationSettings: () => Promise<any>;
  getGeneralSettings: () => Promise<any>;

  getOrganization: () => Promise<any>;
  updateOrganization: (organizationData: any) => Promise<boolean>;
  updateOrganizationPermissions: (permissions: any) => Promise<boolean>;
  canEditOrganization: () => Promise<any>;
  getAvailableManagers: () => Promise<any>;

  getReportSettings: () => Promise<any>;
  updateReportSettings: (settings: any) => Promise<boolean>;
  canManageReports: () => Promise<any>;
  sendReportNow: () => Promise<boolean>;
  getReportDeliveryStatus: () => Promise<any>;
  retryReportDelivery: (id: string) => Promise<any>;

  canManagePayroll: () => Promise<any>;
  updatePayrollPermissions: (permissions: any) => Promise<boolean>;
}

const DataContext = createContext<DataContextType | undefined>(undefined);

export const DataProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { user, setUser, setIsAuthenticated, setIsLoggingOut, setError: authSetError, setNotification: authSetNotification, setSubscriptionStatus, showNotification, updateNotificationToast } = useAuth();

  // Data state
  const [sessions, setSessions] = useState<Session[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [bills, setBills] = useState<Bill[]>([]);
  const [costs, setCosts] = useState<Cost[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [menuSections, setMenuSections] = useState<MenuSection[]>([]);
  const [menuCategories, setMenuCategories] = useState<MenuCategory[]>([]);
  const [tableSections, setTableSections] = useState<any[]>([]);
  const [tables, setTables] = useState<any[]>([]);
  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>([]);
  const [warehouseItems, setWarehouseItems] = useState<WarehouseItem[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [settings, setSettings] = useState<any>({});
  const [notifications, setNotifications] = useState<any[]>([]);

  const isApplyingSettingsRef = useRef(false);

  // Populate the shared ref so AuthProvider can clear data on logout
  useEffect(() => {
    setDataActionsRef({
      clearAllData: () => {
        setSessions([]);
        setOrders([]);
        setInventory([]);
        setBills([]);
        setCosts([]);
        setDevices([]);
        setMenuItems([]);
        setInventoryItems([]);
        setUsers([]);
        setNotifications([]);
        setSettings({});
      },
      setSessions, setOrders, setInventory, setBills, setCosts, setDevices,
      setMenuItems, setInventoryItems, setUsers, setNotifications, setSettings,
      setError: authSetError,
      setNotification: authSetNotification,
    });
  }, []);

  const loadAndApplySettings = async (): Promise<void> => {
    if (!user || !safeGet('token')) return;
    if (isApplyingSettingsRef.current) return;

    try {
      isApplyingSettingsRef.current = true;

      const generalSettingsResponse = await api.getGeneralSettings();
      if (generalSettingsResponse.success && generalSettingsResponse.data) {
        const { theme, language } = generalSettingsResponse.data;

        if (theme) {
          if (theme === 'dark') {
            document.documentElement.classList.add('dark');
            safeSet('darkMode', 'true');
          } else if (theme === 'light') {
            document.documentElement.classList.remove('dark');
            safeSet('darkMode', 'false');
          } else if (theme === 'auto') {
            const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
            if (prefersDark) {
              document.documentElement.classList.add('dark');
            } else {
              document.documentElement.classList.remove('dark');
            }
            safeSet('darkMode', prefersDark.toString());
          }
        }

        if (language && window.i18n) {
          safeSet('language', language);

          const rtlLanguages = ['ar', 'he', 'fa', 'ur', 'ps', 'yi', 'sd', 'ug', 'dv', 'ku'];
          const isRTL = rtlLanguages.includes(language);

          document.documentElement.dir = isRTL ? 'rtl' : 'ltr';
          document.body.dir = isRTL ? 'rtl' : 'ltr';
          document.documentElement.lang = language;

          if (window.i18n.language !== language) {
            await window.i18n.changeLanguage(language);
          }
        }
      }

      const orgResponse = await api.getOrganization();
      if (orgResponse.success && orgResponse.data) {
        const { currency, timezone } = orgResponse.data;
        if (currency) safeSet('organizationCurrency', currency);
        if (timezone) safeSet('organizationTimezone', timezone);
      }
    } catch (error) {
      console.error('loadAndApplySettings: Error loading and applying settings:', error);
    } finally {
      setTimeout(() => {
        isApplyingSettingsRef.current = false;
      }, 1000);
    }
  };

  useEffect(() => {
    loadAndApplySettings();
  }, [user]);

  const clearData = () => {
    setSessions([]);
    setOrders([]);
    setInventory([]);
    setBills([]);
    setCosts([]);
    setDevices([]);
    setMenuItems([]);
    setInventoryItems([]);
    setUsers([]);
    setNotifications([]);
    setSettings(null);
  };

  const updateNotificationCount = (increment: number = 0) => {
    const badge = document.querySelector('.notification-badge') as HTMLElement;
    if (badge) {
      const currentCount = parseInt(badge.textContent || '0');
      const newCount = Math.max(0, currentCount + increment);
      badge.textContent = newCount > 99 ? '99+' : newCount.toString();
      badge.style.display = newCount > 0 ? 'flex' : 'none';
    }
  };

  // Data fetching methods
  // ── منع الطلبات المكررة المتزامنة: التنقل السريع بين الصفحات + أحداث السوكت
  // كان يشغّل نفس الجلب عدة مرات بالتوازي (كل نسخة ~1 ثانية/1.6MB للطلبات) —
  // المتزامنون الآن يتشاركون نفس الوعد بدل ضرب السيرفر.
  const inFlightRef = useRef<Map<string, Promise<unknown>>>(new Map());
  // كبح التكرار: نفس المفتاح لا يُجلب أكثر من مرة كل 1.5 ثانية — أي حلقة
  // render/effect أو فيض أحداث تنهار هنا بدل قصف السيرفر (429). السوكت يغطي اللحظية.
  const lastFetchAtRef = useRef<Map<string, number>>(new Map());
  const FETCH_MIN_INTERVAL_MS = 1500;
  const withInFlight = <T,>(key: string, fn: () => Promise<T>): Promise<T> => {
    const existing = inFlightRef.current.get(key);
    if (existing) return existing as Promise<T>;
    const now = Date.now();
    const last = lastFetchAtRef.current.get(key) || 0;
    if (now - last < FETCH_MIN_INTERVAL_MS) {
      return Promise.resolve(undefined as unknown as T);
    }
    lastFetchAtRef.current.set(key, now);
    const p: Promise<T> = fn().finally(() => {
      if (inFlightRef.current.get(key) === p) inFlightRef.current.delete(key);
    });
    inFlightRef.current.set(key, p);
    return p;
  };

  const fetchSessionsInner = async (): Promise<void> => {
    if (!user) return;

    try {
      const response = await api.getActiveSessions();
      if (response.success && response.data) {
        setSessions(response.data);
      } else {
        setSessions([]);
      }
    } catch (error) {
      setSessions([]);
    }
  };
  // هوية ثابتة (تتغير مع المستخدم فقط) — useEffect(..., [fetchX]) في الصفحات كان يعيد الجلب كل render = فيض 429.
  const fetchSessions = useCallback((): Promise<void> => withInFlight("sessions", fetchSessionsInner), [user]);

  const fetchOrdersInner = async (): Promise<void> => {
    if (!user) return;

    try {
      const response = await api.getOrders();
      if (response.success && response.data) {
        const filteredOrders = response.data.filter((order: any) => {
          if (!order.bill) return true;
          if (typeof order.bill === 'object' && order.bill !== null) {
            const billStatus = order.bill.status;
            return billStatus !== 'paid' && billStatus !== 'cancelled';
          }
          return true;
        });

        setOrders(filteredOrders);
      } else {
        setOrders([]);
      }
    } catch (error) {
      if (user) {
        console.warn('Failed to fetch orders:', error);
        setOrders([]);
      }
    }
  };
  const fetchOrders = useCallback((): Promise<void> => withInFlight("orders", fetchOrdersInner), [user]);

  const fetchInventory = async (): Promise<void> => {
    try {
      const response = await api.getInventoryItems();
      if (response.success && response.data) {
        setInventory(response.data);
      }
    } catch (error) {
    }
  };

  // الجلب الأساسي: الفواتير غير المدفوعة فقط (draft/partial/overdue) —
  // بدون all/limit/_fresh. السيرفر يرجعها افتراضياً مع كاش 10 ثوانٍ (سريع).
  // المدفوعة/الكل تُجلب عند الطلب فقط (فلتر النافذة، التقرير اليومي).
  // دمج لا استبدال: نحتفظ بالمدفوعة/الملغاة المدمجة من النوافذ، ونسخة السيرفر
  // أحدث دائماً عند التعارض. وعند الفشل نُبقي القديم (لا مسح!).
  const UNPAID_BILL_STATUSES = ['draft', 'partial', 'overdue'];
  const fetchBillsInner = async (): Promise<void> => {
    if (!user) return;

    try {
      const response = await api.getBills({});
      if (response.success && response.data) {
        const fresh = response.data;
        setBills((prev: any[]) => {
          if (!Array.isArray(prev) || prev.length === 0) return fresh;
          const freshIds = new Set(fresh.map((b: any) => String(b._id || b.id)));
          const kept = prev.filter((b: any) => {
            const id = String(b._id || b.id);
            if (freshIds.has(id)) return false;
            return !UNPAID_BILL_STATUSES.includes((b as any).status);
          });
          return [...fresh, ...kept];
        });
      }
    } catch (error) {
      if (user) {
        console.warn('Failed to fetch bills:', error);
      }
    }
  };
  // كاشف الحلقات: أكثر من 20 طلب فواتير/دقيقة = حلقة render/effect — اطبع المصدر مرة واحدة.
  const billsFloodRef = useRef<{ count: number; windowStart: number; reported: boolean }>({ count: 0, windowStart: 0, reported: false });
  const fetchBills = useCallback((): Promise<void> => {
    try {
      const now = Date.now();
      const w = billsFloodRef.current;
      if (now - w.windowStart > 60000) {
        w.count = 0;
        w.windowStart = now;
        w.reported = false;
      }
      w.count += 1;
      if (w.count > 20 && !w.reported) {
        w.reported = true;
        console.error(`[flood-guard] fetchBills called ${w.count}x within a minute — probable render/effect loop. Stack:`, new Error('trace').stack);
      }
    } catch {}
    return withInFlight("bills", fetchBillsInner);
  }, [user]);

  const fetchCosts = async (): Promise<void> => {
    try {
      const response = await api.getCosts();
      if (response.success && response.data) {
        setCosts(response.data);
      }
    } catch (error) {
    }
  };

  const fetchMenuItems = async (): Promise<void> => {
    try {
      const response = await api.getMenuItems();
      if (response.success && response.data) {
        setMenuItems(response.data);
      }
    } catch (error) {
    }
  };

  const fetchAvailableMenuItems = async (): Promise<void> => {
    try {
      const response = await api.getMenuItems({ checkStock: false });
      if (response.success && response.data) {
        setMenuItems(response.data);
      }
    } catch (error) {
      console.error('Error fetching menu items:', error);
    }
  };

  const fetchDevices = async (): Promise<void> => {
    try {
      const response = await api.getDevices();
      if (response.success && response.data) {
        setDevices(response.data);
      }
    } catch (error) {
    }
  };

  const fetchInventoryItems = async (): Promise<void> => {
    try {
      const response = await api.getInventoryItems();
      if (response.success && response.data) {
        setInventoryItems(response.data);
      }
    } catch (error) {
    }
  };

  const fetchWarehouseItems = async (): Promise<void> => {
    try {
      const response = await api.getWarehouseItems();
      if (response.success && response.data) {
        setWarehouseItems(response.data);
      }
    } catch (error) {
    }
  };

  const createWarehouseItem = async (itemData: any): Promise<WarehouseItem | null> => {
    try {
      const response = await api.createWarehouseItem(itemData);
      if (response.success && response.data) {
        setWarehouseItems(prev => [...prev, response.data!]);
        showNotification(t('toast.inventory.added'), 'success');
        return response.data;
      }
      showNotification(response.message || t('toast.inventory.addError'), 'error');
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.inventory.addError'), 'error');
      return null;
    }
  };

  const updateWarehouseItem = async (id: string, updates: any): Promise<WarehouseItem | null> => {
    try {
      const response = await api.updateWarehouseItem(id, updates);
      if (response.success && response.data) {
        setWarehouseItems(prev => prev.map(item => item.id === id ? response.data! : item));
        showNotification(t('toast.inventory.updated'), 'success');
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.inventory.updateError'), 'error');
      return null;
    }
  };

  const updateWarehouseStock = async (id: string, stockData: any): Promise<WarehouseItem | null> => {
    try {
      const response = await api.updateWarehouseStock(id, stockData);
      if (response.success && response.data) {
        setWarehouseItems(prev => prev.map(item => item.id === id ? response.data! : item));
        showNotification(t('toast.inventory.stockUpdated'), 'success');
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.inventory.stockError'), 'error');
      return null;
    }
  };

  const transferToInventory = async (data: { warehouseItemId: string; inventoryItemId?: string; quantity: number; price?: number; date?: string; reason?: string }): Promise<boolean> => {
    try {
      const response = await api.transferToInventory(data);
      if (response.success) {
        showNotification(t('toast.inventory.transferred'), 'success');
        await fetchWarehouseItems();
        await fetchInventoryItems();
        return true;
      }
      showNotification(response.message || t('toast.inventory.transferError'), 'error');
      return false;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.inventory.transferError'), 'error');
      return false;
    }
  };

  const returnToWarehouse = async (data: { inventoryItemId: string; warehouseItemId: string; quantity: number; price?: number; date?: string; reason?: string }): Promise<boolean> => {
    try {
      const response = await api.returnToWarehouse(data);
      if (response.success) {
        showNotification(t('toast.inventory.returned'), 'success');
        await fetchInventoryItems();
        await fetchWarehouseItems();
        return true;
      }
      showNotification(response.message || t('toast.inventory.returnError'), 'error');
      return false;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.inventory.returnError'), 'error');
      return false;
    }
  };

  const fetchUsers = async (): Promise<void> => {
    try {
      const response = await api.getUsers();
      if (response.success && response.data) {
        setUsers(response.data);
      }
    } catch (error) {
    }
  };

  const fetchSettings = async (): Promise<void> => {
    try {
      const response = await api.getAllSettings();
      if (response.success && response.data) {
        setSettings(response.data);
      }
    } catch (error) {
    }
  };

  const createSession = async (sessionData: any): Promise<Session | null> => {
    // ⚡ إدراج متفائل فوري: الجلسة والطاولة يتحدثان لحظياً قبل رد السيرفر.
    let tempId: string | null = null;
    try {
      tempId = `temp-session-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const optimistic: any = {
        ...sessionData,
        _id: tempId,
        id: tempId,
        deviceName: sessionData.deviceName,
        deviceType: sessionData.deviceType,
        status: 'active',
        startTime: sessionData.startTime || new Date(),
        _optimistic: true,
      };
      setSessions(prev => [optimistic, ...prev]);
      const tempTableId = sessionData.table
        ? String((sessionData.table as any)?._id || (sessionData.table as any)?.id || sessionData.table)
        : null;
      if (tempTableId) {
        setTables(prev => prev.map((table: any) =>
          String(table._id || table.id) === tempTableId ? { ...table, status: 'occupied' } : table
        ));
      }
      const response = await api.createSession(sessionData);
      if (response.success && response.data) {
        const data = response.data as any;
        const session = data.session;
        const bill = data.bill;

        setSessions(prev => {
          const without = tempId ? prev.filter((s: any) => String(s._id || s.id) !== String(tempId)) : prev;
          const sid = String(session._id || session.id);
          const exists = without.some((s: any) => String(s._id || s.id) === sid);
          return exists
            ? without.map((s: any) => String(s._id || s.id) === sid ? { ...s, ...session } : s)
            : [session, ...without];
        });

        if (bill) {
          applyResponseBill(bill);
          if (session.table) {
            const tid = String((session.table as any)?._id || (session.table as any)?.id || session.table);
            setTables(prev => prev.map((table: any) =>
              String(table._id || table.id) === tid ? { ...table, status: 'occupied' } : table
            ));
          }
          showNotification(t('toast.session.startedWithBill', { deviceName: session.deviceName, billNumber: bill.billNumber }), 'success');
        } else {
          showNotification(t('toast.session.started', { deviceName: session.deviceName }), 'success');
        }

        updateNotificationCount(1);
        return session;
      }
      if (tempId) setSessions(prev => prev.filter((s: any) => String(s._id || s.id) !== String(tempId)));
      // مسار الفشل نادر: صحح حالة الطاولة من السيرفر في الخلفية دون حجب الواجهة.
      try { void fetchTables(); } catch {}
      return null;
    } catch (error: unknown) {
      if (tempId) setSessions(prev => prev.filter((s: any) => String(s._id || s.id) !== String(tempId)));
      try { void fetchTables(); } catch {}
      const err = error as { message?: string };
      showNotification(err.message || t('toast.session.createError'), 'error');
      return null;
    }
  };

  const updateSession = async (id: string, updates: any): Promise<Session | null> => {
    // ⚡ تحديث متفائل فوري مع استرجاع عند الفشل.
    let snapshot: any = null;
    try {
      setSessions(prev => {
        snapshot = prev.find((s: any) => String(s._id || s.id) === String(id)) || null;
        return prev.map(session =>
          String((session as any)._id || (session as any).id) === String(id) ? { ...session, ...updates } : session
        );
      });
      const response = await api.updateSession(id, updates);
      if (response.success && response.data) {
        setSessions(prev => prev.map(session =>
          String((session as any)._id || (session as any).id) === String(id) ? response.data! : session
        ));
        showNotification(t('toast.session.updated'), 'success');
        return response.data;
      }
      if (snapshot) setSessions(prev => prev.map(session =>
        String((session as any)._id || (session as any).id) === String(id) ? snapshot : session
      ));
      return null;
    } catch (error: unknown) {
      if (snapshot) setSessions(prev => prev.map(session =>
        String((session as any)._id || (session as any).id) === String(id) ? snapshot : session
      ));
      const err = error as { message?: string };
      showNotification(err.message || t('toast.session.updateError'), 'error');
      return null;
    }
  };

  // حارس الطابع الزمني: لا تطبق بيانات فاتورة أقدم من الحالة الحالية (يمنع انعكاس التزامن)
  const isNewerBill = (incoming: any, current: any): boolean => {
    try {
      if (!current) return true;
      const a = incoming?.updatedAt ? new Date(incoming.updatedAt).getTime() : 0;
      const b = current?.updatedAt ? new Date(current.updatedAt).getTime() : 0;
      if (!a || !b) return true;
      return a >= b;
    } catch { return true; }
  };

  // دمج ذكي لفاتورة واردة: يحمي المصفوفات المعبأة من النسخ الخام (ids فقط)
  // فلا تُمحى طلبات/جلسات معروضة عند وصول حمولة جزئية — مع حارس زمني.
  const mergeBillResponse = (current: any, incoming: any): any => {
    const out = { ...current, ...incoming };
    try {
      for (const k of ['orders', 'sessions', 'itemPayments', 'sessionPayments', 'payments']) {
        const iv = incoming?.[k];
        const cv = current?.[k];
        if (Array.isArray(iv) && iv.length > 0 && iv.every((x: any) => typeof x !== 'object' || x === null)) {
          if (Array.isArray(cv) && cv.some((x: any) => typeof x === 'object' && x !== null)) out[k] = cv;
        }
      }
    } catch {}
    return out;
  };
  // تطبيق فاتورة رد/حدث مباشرة: رحلة واحدة للفاعل — دمج محروس زمنيًا وذكي المصفوفات
  const applyResponseBill = (bill: any): void => {
    try {
      if (!bill) return;
      const bid = bill._id || bill.id;
      if (!bid) return;
      const id = String(bid);
      setBills(prev => {
        const idx = prev.findIndex((b: any) => String(b._id || b.id) === id);
        if (idx === -1) return [...prev, { ...bill, id, _id: id }];
        if (!isNewerBill(bill, prev[idx])) return prev;
        const copy = [...prev] as any[];
        const merged = mergeBillResponse(copy[idx], { ...bill, id, _id: id });
        if (merged && typeof merged === 'object') delete (merged as any)._optimistic;
        copy[idx] = merged;
        return copy;
      });
    } catch {}
  };

  const endSession = async (id: string, customerName?: string): Promise<Session | null> => {
    let snapshot: Session[] = [];
    let ended: Session | null = null;
    try {
      setSessions(prev => {
        snapshot = [...prev];
        const found = prev.find((s: any) => String(s._id || s.id) === String(id));
        if (found) ended = found as any;
        return prev.map((s: any) => String(s._id || s.id) === String(id) ? { ...s, status: 'completed', endTime: new Date(), _optimistic: true } as any : s);
      });
      // optimistic bill update: mark session completed inside bill
      setBills(prev => prev.map((b: any) => ({ ...b, sessions: (b.sessions || []).map((s: any) => String(s._id || s.id || s) === String(id) ? { ...(typeof s === 'object' ? s : { _id: s }), status: 'completed', endTime: new Date() } : s) })));
      const response = await api.endSession(id, customerName);
      if (response.success && response.data) {
        const data = response.data as any;
        const session = data.session;
        const bill = data.bill;
        setSessions(prev => prev.filter((s: any) => String(s._id || s.id) !== String(id)));
        // update bills with server bill
        if (bill) {
          applyResponseBill(bill);
          if (bill.table) {
            const tid = String((bill.table as any)?._id || (bill.table as any)?.id || bill.table);
            // keep table occupied until bill paid — but if session ended, table may still be occupied via other sessions/orders
            // socket will correct; optimistic keep occupied
          }
          showNotification(t('toast.session.ended', { deviceName: session.deviceName, cost: session.finalCost }), 'success');
        } else {
          showNotification(t('toast.session.endedSuccess', { deviceName: session.deviceName }), 'success');
        }
        return session;
      }
      // revert on failure
      setSessions(snapshot);
      setBills(prev => prev); // revert bills via re-fetch? For now restore snapshot bills via snapshot fetchBills
      fetchBills().catch(()=>{});
      throw new Error((response as any).message || t('toast.session.endError'));
    } catch (error: unknown) {
      setSessions(snapshot);
      fetchBills().catch(()=>{});
      const err = error as { message?: string };
      showNotification(err.message || t('toast.session.endError'), 'error');
      throw error;
    }
  };
  const createSessionWithExistingBill = async (sessionData: any): Promise<Session | null> => {
    let tempId: string | null = null;
    try {
      tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2,7)}`;
      const optimistic: any = { _id: tempId, id: tempId, deviceName: sessionData.deviceName, deviceType: sessionData.deviceType, status: 'active', startTime: new Date(), controllers: sessionData.controllers || 1, _optimistic: true, bill: sessionData.billId };
      setSessions(prev => [optimistic, ...prev]);
      const response = await api.createSessionWithExistingBill(sessionData);
      if (response.success && response.data) {
        const data = response.data as any;
        const session = data.session;
        const bill = data.bill;
        setSessions(prev => {
          const without = prev.filter((s: any) => String(s._id || s.id) !== String(tempId));
          const exists = without.some((s: any) => String(s._id || s.id) === String(session._id || session.id));
          if (exists) return without.map((s: any) => String(s._id || s.id) === String(session._id || session.id) ? { ...s, ...session } : s);
          return [session, ...without];
        });
        if (bill) applyResponseBill(bill);
        showNotification(t('toast.session.startedWithBill', { deviceName: session.deviceName, billNumber: bill?.billNumber || '' }), 'success');
        return session;
      }
      if (tempId) setSessions(prev => prev.filter((s: any) => String(s._id || s.id) !== String(tempId)));
      return null;
    } catch (e: unknown) {
      if (tempId) setSessions(prev => prev.filter((s: any) => String(s._id || s.id) !== String(tempId)));
      const err = e as { message?: string };
      showNotification(err.message || t('toast.session.createError'), 'error');
      return null;
    }
  };
  const changeSessionTable = async (sessionId: string, newTableId: string, options?: { silent?: boolean }): Promise<any> => {
    const silent = options?.silent === true;
    let snapSessions: Session[] = [];
    let snapBills: Bill[] = [];
    let snapTables: any[] = [];
    try {
      setSessions(prev => { snapSessions = [...prev]; return prev.map((s: any) => String(s._id || s.id) === String(sessionId) ? { ...s, table: newTableId, _optimistic: true } : s); });
      setBills(prev => { snapBills = [...prev]; return prev.map((b: any) => ({ ...b, sessions: (b.sessions || []).map((s: any) => String(s._id || s.id || s) === String(sessionId) ? { ...(typeof s === 'object' ? s : { _id: s }), table: newTableId } : s) })); });
      setTables(prev => { snapTables = [...prev]; return prev.map((t: any) => String(t._id || t.id) === String(newTableId) ? { ...t, status: 'occupied' } : t); });
      const response = await api.changeSessionTable(sessionId, newTableId);
      if (response.success && response.data) {
        const { session, bill } = response.data as any;
        if (session) setSessions(prev => prev.map((s: any) => String(s._id || s.id) === String(sessionId) ? { ...s, ...session, _optimistic: undefined } : s));
        if (bill) applyResponseBill(bill);
        if (!silent) showNotification(t('toast.session.transferred'), 'success');
        return response.data;
      }
      setSessions(snapSessions); setBills(snapBills); setTables(snapTables);
      return null;
    } catch (e: unknown) {
      setSessions(snapSessions); setBills(snapBills); setTables(snapTables);
      const err = e as { message?: string };
      if (!silent) showNotification(err.message || t('toast.session.transferError'), 'error');
      return null;
    }
  };
  const linkSessionToTable = async (sessionId: string, tableId: string, options?: { silent?: boolean }): Promise<any> => {
    const silent = options?.silent === true;
    let snapSessions: Session[] = []; let snapBills: Bill[] = [];
    try {
      setSessions(prev => { snapSessions = [...prev]; return prev.map((s: any) => String(s._id || s.id) === String(sessionId) ? { ...s, table: tableId, _optimistic: true } : s); });
      setBills(prev => { snapBills = [...prev]; return prev; });
      setTables(prev => prev.map((t: any) => String(t._id || t.id) === String(tableId) ? { ...t, status: 'occupied' } : t));
      const response = await api.linkSessionToTable(sessionId, tableId);
      if (response.success && response.data) {
        const { session, bill } = response.data as any;
        if (session) setSessions(prev => prev.map((s: any) => String(s._id || s.id) === String(sessionId) ? { ...s, ...session, _optimistic: undefined } : s));
        if (bill) applyResponseBill(bill);
        if (!silent) showNotification(t('toast.session.linked'), 'success');
        return response.data;
      }
      setSessions(snapSessions); setBills(snapBills);
      return null;
    } catch (e: unknown) {
      setSessions(snapSessions); setBills(snapBills);
      const err = e as { message?: string };
      if (!silent) showNotification(err.message || t('toast.session.linkError'), 'error');
      return null;
    }
  };
  const unlinkTableFromSession = async (sessionId: string, customerName?: string, options?: { silent?: boolean }): Promise<any> => {
    const silent = options?.silent === true;
    let snapSessions: Session[] = []; let snapBills: Bill[] = [];
    try {
      setSessions(prev => { snapSessions = [...prev]; return prev.map((s: any) => String(s._id || s.id) === String(sessionId) ? { ...s, table: null, customerName: customerName || s.customerName, _optimistic: true } : s); });
      setBills(prev => { snapBills = [...prev]; return prev; });
      const response = await api.unlinkTableFromSession(sessionId, customerName);
      if (response.success && response.data) {
        const { session, bill } = response.data as any;
        if (session) setSessions(prev => prev.map((s: any) => String(s._id || s.id) === String(sessionId) ? { ...s, ...session, _optimistic: undefined } : s));
        if (bill) applyResponseBill(bill);
        if (!silent) showNotification(t('toast.session.unlinked'), 'success');
        return response.data;
      }
      setSessions(snapSessions); setBills(snapBills);
      return null;
    } catch (e: unknown) {
      setSessions(snapSessions); setBills(snapBills);
      const err = e as { message?: string };
      if (!silent) showNotification(err.message || t('toast.session.unlinkError'), 'error');
      return null;
    }
  };
  const updateSessionTimes = async (sessionId: string, data: { startTime: string; endTime: string }, options?: { silent?: boolean }): Promise<Session | null> => {
    const silent = options?.silent === true;
    let snapshot: Session[] = [];
    let didOptimistic = false;
    try {
      setSessions(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((s: any) => String(s._id || s.id) === String(sessionId));
        if (idx !== -1) { didOptimistic = true; const copy = [...prev] as any[]; copy[idx] = { ...copy[idx], startTime: new Date(data.startTime), endTime: new Date(data.endTime), _optimistic: true }; return copy; }
        return prev;
      });
      // also update bills sessions nested
      setBills(prev => prev.map((b: any) => ({ ...b, sessions: (b.sessions || []).map((s: any) => String(s._id || s.id || s) === String(sessionId) ? { ...(typeof s === 'object' ? s : { _id: s }), startTime: new Date(data.startTime), endTime: new Date(data.endTime) } : s) })));
      const response = await api.updateSessionTimes(sessionId, data);
      if (response.success && response.data) {
        setSessions(prev => prev.map((s: any) => String(s._id || s.id) === String(sessionId) ? { ...s, ...response.data, _optimistic: undefined } : s));
        applyResponseBill((response as any).bill);
        const sess = response.data as any;
        if (sess.bill) setBills(prev => prev.map((b: any) => String(b._id || b.id) === String(sess.bill?._id || sess.bill) ? { ...b, sessions: (b.sessions || []).map((ss: any) => String(ss._id || ss.id || ss) === String(sessionId) ? sess : ss) } : b));
        if (!silent) showNotification(t('toast.session.timesUpdated'), 'success');
        return response.data;
      }
      if (didOptimistic) setSessions(snapshot);
      return null;
    } catch (e: unknown) {
      if (didOptimistic) setSessions(snapshot);
      const err = e as { message?: string };
      if (!silent) showNotification(err.message || t('toast.session.timeUpdateError'), 'error');
      return null;
    }
  };
  const updateSessionStartTime = async (sessionId: string, data: { startTime: string }): Promise<Session | null> => {
    let snapshot: Session[] = [];
    let didOptimistic = false;
    try {
      setSessions(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((s: any) => String(s._id || s.id) === String(sessionId));
        if (idx !== -1) { didOptimistic = true; const copy = [...prev] as any[]; copy[idx] = { ...copy[idx], startTime: new Date(data.startTime), _optimistic: true }; return copy; }
        return prev;
      });
      setBills(prev => prev.map((b: any) => ({ ...b, sessions: (b.sessions || []).map((s: any) => String(s._id || s.id || s) === String(sessionId) ? { ...(typeof s === 'object' ? s : { _id: s }), startTime: new Date(data.startTime) } : s) })));
      const response = await api.updateSessionStartTime(sessionId, data);
      if (response.success && response.data) {
        setSessions(prev => prev.map((s: any) => String(s._id || s.id) === String(sessionId) ? { ...s, ...response.data, _optimistic: undefined } : s));
        applyResponseBill((response as any).bill);
        showNotification(t('toast.session.startTimeUpdated'), 'success');
        return response.data;
      }
      if (didOptimistic) setSessions(snapshot);
      return null;
    } catch (e: unknown) {
      if (didOptimistic) setSessions(snapshot);
      const err = e as { message?: string };
      showNotification(err.message || t('toast.session.timeUpdateError'), 'error');
      return null;
    }
  };
  const updateControllersPeriodTime = async (sessionId: string, periodIndex: number, newStartTime: string, newEndTime?: string, options?: { silent?: boolean }): Promise<Session | null> => {
    const silent = options?.silent === true;
    let snapshot: Session[] = [];
    let didOptimistic = false;
    try {
      setSessions(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((s: any) => String(s._id || s.id) === String(sessionId));
        if (idx !== -1 && Array.isArray((prev[idx] as any).controllersHistory)) {
          didOptimistic = true;
          const copy = [...prev] as any[];
          const sess: any = { ...copy[idx] };
          const hist = [...sess.controllersHistory];
          if (hist[periodIndex]) {
            hist[periodIndex] = { ...hist[periodIndex], from: new Date(newStartTime), ...(newEndTime ? { to: new Date(newEndTime) } : {}) };
            // also adjust adjacent periods optimistically
            if (periodIndex > 0 && hist[periodIndex - 1]) hist[periodIndex - 1] = { ...hist[periodIndex - 1], to: new Date(newStartTime) };
            if (newEndTime && hist[periodIndex + 1]) hist[periodIndex + 1] = { ...hist[periodIndex + 1], from: new Date(newEndTime) };
            sess.controllersHistory = hist;
            copy[idx] = { ...sess, _optimistic: true };
            return copy;
          }
        }
        return prev;
      });
      const response = await api.updateControllersPeriodTime(sessionId, periodIndex, newStartTime, newEndTime, true);
      if (response.success && response.data) {
        setSessions(prev => prev.map((s: any) => String(s._id || s.id) === String(sessionId) ? { ...s, ...response.data, _optimistic: undefined } : s));
        applyResponseBill((response as any).bill);
        if (!silent) showNotification(t('toast.session.periodUpdated'), 'success');
        return response.data;
      }
      if (didOptimistic) setSessions(snapshot);
      // if conflict 409, revert and show message
      return null;
    } catch (e: unknown) {
      if (didOptimistic) setSessions(snapshot);
      const err = e as { message?: string };
      if (!silent) showNotification(err.message || t('toast.session.periodError'), 'error');
      return null;
    }
  };
  const updateSessionCost = async (sessionId: string): Promise<any> => {
    let snapshot: Session[] = [];
    try {
      setSessions(prev => { snapshot = [...prev]; return prev.map((s: any) => String(s._id || s.id) === String(sessionId) ? { ...s, _optimistic: true } : s); });
      const response = await api.updateSessionCost(sessionId);
      if (response.success && response.data) {
        const data: any = response.data;
        setSessions(prev => prev.map((s: any) => String(s._id || s.id) === String(sessionId) ? { ...s, totalCost: data.totalCost, finalCost: data.currentCost, _optimistic: undefined } : s));
        // رحلة واحدة: طبّق فاتورة الرد، والجلب احتياطي فقط
        const costRespBill = (response as any).bill;
        if (costRespBill && (costRespBill._id || costRespBill.id)) applyResponseBill(costRespBill);
        else if (data.billUpdated) fetchBills().catch(()=>{});
        return response.data;
      }
      setSessions(snapshot);
      return null;
    } catch (e: unknown) { setSessions(snapshot); const err = e as { message?: string }; showNotification(err.message || t('toast.session.costError'), 'error'); return null; }
  };

  // ⚡ تحديث فاتورة واحدة بالضبط بدل fetchBills الكامل (10k) بعد عمليات الطلبات —
  // إجماليات الكارت/النافذة تتحدث لحظياً من السيرفر دون انتظار السوكيت.
  const refreshSingleBill = (billRef: any): void => {
    try {
      const bid = String(billRef?._id || billRef?.id || billRef || '');
      if (!bid || bid.startsWith('temp-')) return;
      api.getBill(bid).then((r: any) => {
        if (r?.success && r.data) {
          setBills(prev => {
            const exists = prev.some((b: any) => String(b._id || b.id) === bid);
            return exists
              ? prev.map((b: any) => String(b._id || b.id) === bid ? r.data : b)
              : [r.data, ...prev];
          });
        }
      }).catch(() => {});
    } catch {}
  };

  const createOrder = async (orderData: any): Promise<Order | null> => {
    let optimisticId: string | null = null;
    let optimisticOrder: any = null;
    let optimisticBillId: any = null;
    let optimisticAmt = 0;
    let optimisticTableId: any = null;
    try {
      if (!orderData.customerName || !orderData.items || orderData.items.length === 0) {
        showNotification(t('toast.order.incompleteData'), 'error');
        return null;
      }

      for (const item of orderData.items) {
        if (!item.name || typeof item.price !== 'number' || typeof item.quantity !== 'number') {
          showNotification(t('toast.order.incompleteItems'), 'error');
          return null;
        }
      }

      if (orderData.table && typeof orderData.table !== 'string') {
        showNotification(t('toast.order.invalidTable'), 'error');
        return null;
      }

      // ── Optimistic UI — instant (<100ms) before API response ──
      optimisticId = `temp-${Date.now()}-${Math.random().toString(36).slice(2,7)}`;
      optimisticOrder = {
        _id: optimisticId,
        id: optimisticId,
        orderNumber: `TMP-${optimisticId.slice(-4)}`,
        status: 'pending',
        items: orderData.items,
        table: orderData.table ? { _id: orderData.table, number: orderData.table } : undefined,
        customerName: orderData.customerName,
        createdAt: new Date(),
        subtotal: orderData.items.reduce((s: number, it: any) => s + (it.price || 0) * (it.quantity || 1), 0),
        _optimistic: true,
      } as any;
      setOrders(prev => [optimisticOrder, ...prev]);
      // optimistic bill totals if order linked to existing bill
      try {
        const bid = (orderData as any).bill ? getId((orderData as any).bill) : null;
        const amt = Number(optimisticOrder.subtotal) || 0;
        optimisticBillId = bid;
        optimisticAmt = amt;
        optimisticTableId = orderData.table ? getId(orderData.table) : null;
        if (bid && amt) {
          setBills(prev => prev.map((b: any) => sameId(b, bid) ? { ...b, subtotal: Number(b.subtotal||0)+amt, total: Number(b.total||0)+amt, remaining: Number(b.remaining||0)+amt, updatedAt: new Date().toISOString(), orders: [...(b.orders||[]), optimisticOrder] } : b));
        } else if (amt && optimisticTableId) {
          const tid = optimisticTableId;
          // find unpaid bill for this table
          setBills(prev => prev.map((b: any) => {
            const bt = getId((b as any).table);
            if (bt && tid && bt === tid && !['paid','cancelled'].includes(b.status)) {
              return { ...b, subtotal: Number(b.subtotal||0)+amt, total: Number(b.total||0)+amt, remaining: Number(b.remaining||0)+amt, updatedAt: new Date().toISOString(), orders: [...(b.orders||[]), optimisticOrder] };
            }
            return b;
          }));
        }
      } catch {}

      const response = await api.createOrder(orderData);

      if (response.success && response.data) {
        const newOrder = response.data as any;
        // replace optimistic with real, dedupe
        setOrders(prev => {
          const withoutOptimistic = prev.filter((o: any) => o._id !== optimisticId && o.id !== optimisticId);
          // if socket already inserted real order, replace
          const exists = withoutOptimistic.some((o: any) => o._id === newOrder._id || o.id === newOrder.id || o._id === newOrder.id);
          if (exists) {
            return withoutOptimistic.map((o: any) => (o._id === newOrder._id || o.id === newOrder.id || o._id === newOrder.id || o.id === newOrder._id) ? newOrder : o);
          }
          return [newOrder, ...withoutOptimistic];
        });

        // رحلة واحدة: طبّق فاتورة الرد مباشرة (مع حارس الزمن) بدل جلب إضافي
        const respBill = (response as any).bill;
        if (respBill && (respBill._id || respBill.id)) {
          applyResponseBill(respBill);
        } else {
          refreshSingleBill((orderData as any).bill || (newOrder as any).bill);
        }

        showNotification(t('toast.order.created', { orderNumber: newOrder.orderNumber }), 'success');
        updateNotificationCount(1);
        return newOrder;
      } else {
        // remove optimistic on any failure — also revert bill
        if (optimisticId) {
          setOrders(prev => prev.filter((o: any) => o._id !== optimisticId && o.id !== optimisticId));
          try {
            if (optimisticBillId && optimisticAmt) {
              setBills(prev => prev.map((b: any) => sameId(b, optimisticBillId) ? { ...b, subtotal: Math.max(0, Number(b.subtotal||0)-optimisticAmt), total: Math.max(0, Number(b.total||0)-optimisticAmt), remaining: Math.max(0, Number(b.remaining||0)-optimisticAmt), orders: (b.orders||[]).filter((o:any)=>!sameId(o, optimisticId)) } : b));
            } else if (optimisticTableId && optimisticAmt) {
              const tid = optimisticTableId;
              setBills(prev => prev.map((b: any) => {
                const bt = getId((b as any).table);
                if (bt && tid && bt===tid && !['paid','cancelled'].includes(b.status)) {
                  return { ...b, subtotal: Math.max(0, Number(b.subtotal||0)-optimisticAmt), total: Math.max(0, Number(b.total||0)-optimisticAmt), remaining: Math.max(0, Number(b.remaining||0)-optimisticAmt), orders: (b.orders||[]).filter((o:any)=>!sameId(o, optimisticId)) };
                }
                return b;
              }));
            }
          } catch {}
        }
        const responseWithErrors = response as any;
        const currentLang = window.i18n?.language || 'ar';
        if (response.data && typeof response.data === 'object' && 'details' in response.data && Array.isArray((response.data as any).details) && (response.data as any).details.length > 0) {
          const detailsMessage = (response.data as any).details
            .map((d: any) => `${d.name}: ${t('common.required')} ${formatNumber(d.required, currentLang)} ${d.unit}, ${t('common.available')} ${formatNumber(d.available, currentLang)} ${d.unit}`)
            .join('\n');
          showNotification(`${t('toast.order.insufficientStock')}\n\n${detailsMessage}`, 'error');
        } else if (response.data && typeof response.data === 'object' && 'errors' in response.data && Array.isArray((response.data as any).errors) && (response.data as any).errors.length > 0) {
          const errorsArray = (response.data as any).errors;
          const errorsMessage = typeof errorsArray[0] === 'object' && errorsArray[0] !== null
            ? errorsArray.map((e: any) => e.message || e.msg || JSON.stringify(e)).join('\n')
            : errorsArray.join('\n');
          showNotification(`${t('toast.order.insufficientStock')}\n\n${errorsMessage}`, 'error');
        } else if (responseWithErrors.errors && Array.isArray(responseWithErrors.errors) && responseWithErrors.errors.length > 0) {
          const errorsArray = responseWithErrors.errors;
          const errorsMessage = typeof errorsArray[0] === 'object' && errorsArray[0] !== null
            ? errorsArray.map((e: any) => e.message || e.msg || JSON.stringify(e)).join('\n')
            : errorsArray.join('\n');
          showNotification(`${t('toast.order.insufficientStock')}\n\n${errorsMessage}`, 'error');
        } else if (responseWithErrors.details && Array.isArray(responseWithErrors.details) && responseWithErrors.details.length > 0) {
          const detailsMessage = responseWithErrors.details
            .map((d: any) => `${d.name}: ${t('common.required')} ${formatNumber(d.required, currentLang)} ${d.unit}, ${t('common.available')} ${formatNumber(d.available, currentLang)} ${d.unit}`)
            .join('\n');
          showNotification(`${t('toast.order.insufficientStock')}\n\n${detailsMessage}`, 'error');
        } else {
          // remove optimistic on failure (non-exception)
          if (optimisticId) setOrders(prev => prev.filter((o: any) => o._id !== optimisticId && o.id !== optimisticId));
          const errorMessage = response.message || t('toast.order.createError');
          showNotification(errorMessage, 'error');
        }
        return null;
      }
    } catch (error: unknown) {
      // remove optimistic on error — also revert bill
      if (optimisticId) {
        setOrders(prev => prev.filter((o: any) => o._id !== optimisticId && o.id !== optimisticId));
        try {
          if (optimisticBillId && optimisticAmt) {
            setBills(prev => prev.map((b: any) => sameId(b, optimisticBillId) ? { ...b, subtotal: Math.max(0, Number(b.subtotal||0)-optimisticAmt), total: Math.max(0, Number(b.total||0)-optimisticAmt), remaining: Math.max(0, Number(b.remaining||0)-optimisticAmt), orders: (b.orders||[]).filter((o:any)=>!sameId(o, optimisticId)) } : b));
          } else if (optimisticTableId && optimisticAmt) {
            const tid = optimisticTableId;
            setBills(prev => prev.map((b: any) => {
              const bt = getId((b as any).table);
              if (bt && tid && bt===tid && !['paid','cancelled'].includes(b.status)) {
                return { ...b, subtotal: Math.max(0, Number(b.subtotal||0)-optimisticAmt), total: Math.max(0, Number(b.total||0)-optimisticAmt), remaining: Math.max(0, Number(b.remaining||0)-optimisticAmt), orders: (b.orders||[]).filter((o:any)=>!sameId(o, optimisticId)) };
              }
              return b;
            }));
          }
        } catch {}
      }
      const err = error as { message?: string; response?: { data?: any } };
      const currentLang = window.i18n?.language || 'ar';

      if (err.response?.data) {
        const errorData = err.response.data;
        if (errorData.details && Array.isArray(errorData.details) && errorData.details.length > 0) {
          const detailsMessage = errorData.details
            .map((d: any) => `${d.name}: ${t('common.required')} ${formatNumber(d.required, currentLang)} ${d.unit}, ${t('common.available')} ${formatNumber(d.available, currentLang)} ${d.unit}`)
            .join('\n');
          showNotification(`${t('toast.order.insufficientStock')}\n\n${detailsMessage}`, 'error');
        } else if (errorData.errors && Array.isArray(errorData.errors) && errorData.errors.length > 0) {
          const errorsMessage = errorData.errors.join('\n');
          showNotification(`${t('toast.order.insufficientStock')}\n\n${errorsMessage}`, 'error');
        } else {
          showNotification(errorData.message || err.message || t('toast.order.createError'), 'error');
        }
      } else {
        showNotification(err.message || t('toast.order.createError'), 'error');
      }
      return null;
    }
  };

  const updateOrder = async (id: string, updates: any): Promise<Order | null> => {
    let snapshot: Order[] = [];
    let didOptimistic = false;
    let optBillId: any = null;
    let optDelta = 0;
    try {
      // ── optimistic <50ms ──
      setOrders(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((o: any) => String(o._id || o.id) === String(id));
        if (idx !== -1) {
          didOptimistic = true;
          const old: any = prev[idx];
          const copy = [...prev];
          copy[idx] = { ...copy[idx], ...updates, _optimistic: true } as any;
          // compute delta for bill totals
          try {
            optBillId = getId(old.bill) || getId((copy[idx] as any).bill) || getId((updates as any).bill);
            const oldAmt = Number(old.finalAmount ?? old.total ?? 0) || 0;
            let newAmt = oldAmt;
            if (Array.isArray((updates as any).items)) {
              newAmt = (updates as any).items.reduce((s: number, it: any) => s + (Number(it.price) || 0) * (Number(it.quantity) || 1), 0);
              // include manual discount if present in updates
              if (typeof (updates as any).discount === 'number') newAmt -= Number((updates as any).discount);
            } else if (typeof (updates as any).finalAmount === 'number') {
              newAmt = Number((updates as any).finalAmount);
            }
            optDelta = newAmt - oldAmt;
          } catch {}
          return copy;
        }
        return prev;
      });
      if (optBillId && optDelta !== 0) {
        setBills(prev => prev.map((b: any) => {
          if (!sameId(b, optBillId)) return b;
          const patched: any = { ...b };
          patched.subtotal = Number(b.subtotal || 0) + optDelta;
          patched.total = Number(b.total || 0) + optDelta;
          patched.remaining = Number(b.remaining || 0) + optDelta;
          patched.updatedAt = new Date().toISOString();
          return patched;
        }));
      }
      const response = await api.updateOrder(id, updates);
      if (response.success && response.data) {
        setOrders(prev => prev.map((order: any) =>
          String(order._id || order.id) === String(id) ? { ...order, ...response.data, _optimistic: undefined } : order
        ));
        // also update bills if order belongs to a bill — instant cross-collection sync
        if ((response.data as any).bill) {
          setBills(prev => prev.map((b: any) => {
            const bid = (response.data as any).bill?._id || (response.data as any).bill;
            if (String(b._id || b.id) === String(bid)) {
              return { ...b, orders: (b.orders || []).map((o: any) => String(o._id || o.id) === String(id) ? response.data : o) };
            }
            return b;
          }));
        }
        // إجماليات الفاتورة من الرد مباشرة (رحلة واحدة) بدل الجلب الكامل — مع احتياطي.
        const updRespBill = (response as any).bill;
        if (updRespBill && (updRespBill._id || updRespBill.id)) applyResponseBill(updRespBill);
        else refreshSingleBill((response.data as any).bill || (updates as any)?.bill);
        showNotification(t('toast.order.updated'), 'success');
        return response.data;
      }
      if (didOptimistic) setOrders(snapshot);
      if (response && !response.success) {
        const responseWithErrors = response as any;
        const currentLang = window.i18n?.language || 'ar';
        if (response.data && typeof response.data === 'object' && 'details' in response.data && Array.isArray((response.data as any).details) && (response.data as any).details.length > 0) {
          const detailsMessage = (response.data as any).details
            .map((d: any) => `${d.name}: ${t('common.required')} ${formatNumber(d.required, currentLang)} ${d.unit}, ${t('common.available')} ${formatNumber(d.available, currentLang)} ${d.unit}`)
            .join('\n');
          showNotification(`${t('toast.order.insufficientStock')}\n\n${detailsMessage}`, 'error');
        } else if (response.data && typeof response.data === 'object' && 'errors' in response.data && Array.isArray((response.data as any).errors) && (response.data as any).errors.length > 0) {
          const errorsArray = (response.data as any).errors;
          const errorsMessage = typeof errorsArray[0] === 'object' && errorsArray[0] !== null
            ? errorsArray.map((e: any) => e.message || e.msg || JSON.stringify(e)).join('\n')
            : errorsArray.join('\n');
          showNotification(`${t('toast.order.insufficientStock')}\n\n${errorsMessage}`, 'error');
        } else if (responseWithErrors.errors && Array.isArray(responseWithErrors.errors) && responseWithErrors.errors.length > 0) {
          const errorsArray = responseWithErrors.errors;
          const errorsMessage = typeof errorsArray[0] === 'object' && errorsArray[0] !== null
            ? errorsArray.map((e: any) => e.message || e.msg || JSON.stringify(e)).join('\n')
            : errorsArray.join('\n');
          showNotification(`${t('toast.order.insufficientStock')}\n\n${errorsMessage}`, 'error');
        } else if (responseWithErrors.details && Array.isArray(responseWithErrors.details) && responseWithErrors.details.length > 0) {
          const detailsMessage = responseWithErrors.details
            .map((d: any) => `${d.name}: ${t('common.required')} ${formatNumber(d.required, currentLang)} ${d.unit}, ${t('common.available')} ${formatNumber(d.available, currentLang)} ${d.unit}`)
            .join('\n');
          showNotification(`${t('toast.order.insufficientStock')}\n\n${detailsMessage}`, 'error');
        } else {
          showNotification(response.message || t('toast.order.updateError'), 'error');
        }
        return null;
      }

      return null;
    } catch (error: unknown) {
      if (didOptimistic) setOrders(snapshot);
      const err = error as { message?: string };
      showNotification(err.message || t('toast.order.updateError'), 'error');
      return null;
    }
  };

  const updateOrderItemPrepared = async (orderId: string, itemIndex: number, data: { preparedCount: number }): Promise<Order | null> => {
    let snapshot: Order[] = [];
    let didOptimistic = false;
    try {
      setOrders(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((o: any) => String(o._id || o.id) === String(orderId));
        if (idx !== -1) {
          didOptimistic = true;
          const copy = [...prev] as any[];
          const orderCopy: any = { ...copy[idx] };
          if (Array.isArray(orderCopy.items) && orderCopy.items[itemIndex]) {
            const itemsCopy = [...orderCopy.items];
            itemsCopy[itemIndex] = { ...itemsCopy[itemIndex], preparedCount: data.preparedCount };
            orderCopy.items = itemsCopy;
          }
          orderCopy._optimistic = true;
          copy[idx] = orderCopy;
          return copy;
        }
        return prev;
      });
      const response = await api.updateOrderItemPrepared(orderId, itemIndex, data);
      if (response.success && response.data) {
        setOrders(prev => prev.map((order: any) =>
          String(order._id || order.id) === String(orderId) ? { ...order, ...response.data, _optimistic: undefined } : order
        ));
        showNotification(t('toast.order.preparingUpdated'), 'success');
        return response.data;
      }
      if (didOptimistic) setOrders(snapshot);
      return null;
    } catch (error: unknown) {
      if (didOptimistic) setOrders(snapshot);
      const err = error as { message?: string };
      showNotification(err.message || t('toast.order.preparingError'), 'error');
      return null;
    }
  };

  const updateOrderStatus = async (orderId: string, status: 'pending' | 'preparing' | 'ready' | 'delivered' | 'cancelled'): Promise<Order | null> => {
    let snapshot: Order[] = [];
    let didOptimistic = false;
    try {
      setOrders(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((o: any) => String(o._id || o.id) === String(orderId));
        if (idx !== -1) {
          didOptimistic = true;
          const copy = [...prev] as any[];
          copy[idx] = { ...copy[idx], status, _optimistic: true };
          return copy;
        }
        return prev;
      });
      const response = await api.updateOrderStatus(orderId, status);
      if (response.success && response.data) {
        setOrders(prev => prev.map((order: any) => String(order._id || order.id) === String(orderId) ? { ...order, ...response.data, _optimistic: undefined } : order));
        applyResponseBill((response as any).bill);
        const statusKey = `toast.order.status${status.charAt(0).toUpperCase() + status.slice(1)}`;
        showNotification(t(statusKey), 'success');
        updateNotificationCount(1);
        return response.data;
      }
      if (didOptimistic) setOrders(snapshot);
      return null;
    } catch (error: unknown) {
      if (didOptimistic) setOrders(snapshot);
      const err = error as { message?: string };
      showNotification(err.message || t('toast.order.statusError'), 'error');
      return null;
    }
  };

  const deleteOrder = async (id: string): Promise<boolean> => {
    let snapshot: Order[] = [];
    let deleted: Order | null = null;
    try {
      setOrders(prev => {
        snapshot = [...prev];
        const found = prev.find((o: any) => String(o._id || o.id) === String(id));
        if (found) deleted = found as any;
        return prev.filter((order: any) => String(order._id || order.id) !== String(id));
      });
      const response = await api.deleteOrder(id);
      if (response && response.success === true) {
        // also remove from bills optimistically
        setBills(prev => prev.map((b: any) => ({ ...b, orders: (b.orders || []).filter((o: any) => String(o._id || o.id || o) !== String(id)) })));
        // رحلة واحدة: طبّق فاتورة الرد (قد تكون null لو حُذفت الفاتورة — السوكيت يعالجه)
        const delRespBill = (response as any)?.bill;
        if (delRespBill && (delRespBill._id || delRespBill.id)) applyResponseBill(delRespBill);
        else refreshSingleBill((deleted as any)?.bill);
        return true;
      }
      if (deleted) setOrders(snapshot);
      return false;
    } catch (error: unknown) {
      if (deleted) setOrders(snapshot);
      const err = error as { message?: string };
      console.error('Error deleting order:', err);
      return false;
    }
  };

  const deliverItem = async (orderId: string, itemIndex: number): Promise<Order | null> => {
    let snapshot: Order[] = [];
    let didOptimistic = false;
    try {
      setOrders(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((o: any) => String(o._id || o.id) === String(orderId));
        if (idx !== -1 && Array.isArray((prev[idx] as any).items)) {
          didOptimistic = true;
          const copy = [...prev] as any[];
          const oc: any = { ...copy[idx] };
          const items = [...oc.items];
          if (items[itemIndex]) items[itemIndex] = { ...items[itemIndex], deliveredCount: items[itemIndex].quantity, preparedCount: items[itemIndex].quantity };
          oc.items = items;
          // if all items delivered, mark order delivered
          if (items.every((it: any) => (it.deliveredCount || 0) >= (it.quantity || 0))) oc.status = 'delivered';
          copy[idx] = { ...oc, _optimistic: true };
          return copy;
        }
        return prev;
      });
      const response = await api.deliverItem(orderId, itemIndex);
      if (response.success && response.data) {
        setOrders(prev => prev.map((o: any) => String(o._id || o.id) === String(orderId) ? { ...o, ...response.data, _optimistic: undefined } : o));
        return response.data;
      }
      if (didOptimistic) setOrders(snapshot);
      return null;
    } catch (e: unknown) {
      if (didOptimistic) setOrders(snapshot);
      const err = e as { message?: string };
      showNotification(err.message || 'delivery error', 'error');
      return null;
    }
  };
  const deliverOrderSection = async (orderId: string, sectionId: string): Promise<Order | null> => {
    let snapshot: Order[] = [];
    let didOptimistic = false;
    try {
      setOrders(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((o: any) => String(o._id || o.id) === String(orderId));
        if (idx !== -1) {
          didOptimistic = true;
          const copy = [...prev] as any[];
          const oc: any = { ...copy[idx] };
          if (Array.isArray(oc.items)) {
            oc.items = oc.items.map((it: any) => (String(it.section) === String(sectionId) ? { ...it, deliveredCount: it.quantity, preparedCount: it.quantity } : it));
            if (oc.items.every((it: any) => (it.deliveredCount || 0) >= (it.quantity || 0))) oc.status = 'delivered';
          }
          copy[idx] = { ...oc, _optimistic: true };
          return copy;
        }
        return prev;
      });
      const response = await api.deliverOrderSection(orderId, sectionId);
      if (response.success && response.data) {
        setOrders(prev => prev.map((o: any) => String(o._id || o.id) === String(orderId) ? { ...o, ...response.data, _optimistic: undefined } : o));
        return response.data;
      }
      if (didOptimistic) setOrders(snapshot);
      return null;
    } catch (e: unknown) {
      if (didOptimistic) setOrders(snapshot);
      const err = e as { message?: string };
      showNotification(err.message || 'delivery error', 'error');
      return null;
    }
  };
  const cancelOrder = async (orderId: string, reason?: string): Promise<Order | null> => {
    let snapshot: Order[] = [];
    let didOptimistic = false;
    try {
      setOrders(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((o: any) => String(o._id || o.id) === String(orderId));
        if (idx !== -1) {
          didOptimistic = true;
          const copy = [...prev] as any[];
          copy[idx] = { ...copy[idx], status: 'cancelled', _optimistic: true };
          return copy;
        }
        return prev;
      });
      const response = await api.cancelOrder(orderId);
      if (response.success && response.data) {
        setOrders(prev => prev.map((o: any) => String(o._id || o.id) === String(orderId) ? { ...o, ...response.data, _optimistic: undefined } : o));
        applyResponseBill((response as any).bill);
        return response.data;
      }
      if (didOptimistic) setOrders(snapshot);
      return null;
    } catch (e: unknown) {
      if (didOptimistic) setOrders(snapshot);
      const err = e as { message?: string };
      showNotification(err.message || 'cancel error', 'error');
      return null;
    }
  };

  const createInventoryItem = async (itemData: any): Promise<InventoryItem | null> => {
    try {
      const response = await api.createInventoryItem(itemData);
      if (response.success && response.data) {
        setInventory(prev => [...prev, response.data!]);
        showNotification(t('toast.inventory.added'), 'success');
        updateNotificationCount(1);
        return response.data;
      }
      const responseWithErrors = response as any;
      if (responseWithErrors.errors && Array.isArray(responseWithErrors.errors)) {
        const errorMessages = responseWithErrors.errors.map((e: any) => `${e.field}: ${e.message}`).join('\n');
        showNotification(`${response.message}\n${errorMessages}`, 'error');
      } else {
        showNotification(response.message || t('toast.inventory.addError'), 'error');
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.inventory.addError'), 'error');
      return null;
    }
  };

  const updateInventoryItem = async (id: string, updates: any): Promise<InventoryItem | null> => {
    try {
      const response = await api.updateInventoryItem(id, updates);
      if (response.success && response.data) {
        setInventory(prev => prev.map(item =>
          item.id === id ? response.data! : item
        ));
        showNotification(t('toast.inventory.updated'), 'success');
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.inventory.updateError'), 'error');
      return null;
    }
  };

  const updateStock = async (id: string, stockData: any): Promise<InventoryItem | null> => {
    try {
      const response = await api.updateStock(id, stockData);
      if (response.success && response.data) {
        setInventory(prev => prev.map(item => item.id === id ? response.data! : item));
        setInventoryItems(prev => prev.map(item => item.id === id ? response.data! : item));

        const { quantity, operation } = stockData;
        const operationKey = operation === 'add' ? 'stockAdded' : operation === 'subtract' ? 'stockSubtracted' : 'stockUpdated';
        showNotification(t(`toast.inventory.${operationKey}`, { quantity }), 'success');
        updateNotificationCount(1);
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.inventory.stockError'), 'error');
      return null;
    }
  };

  const createBill = async (billData: any): Promise<Bill | null> => {
    try {
      const response = await api.createBill(billData);
      if (response.success && response.data) {
        applyResponseBill(response.data as any);
        showNotification(t('toast.bill.created'), 'success');
        updateNotificationCount(1);
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.bill.createError'), 'error');
      return null;
    }
  };

  const updateBill = async (id: string, updates: any): Promise<Bill | null> => {
    let snapshot: Bill[] = [];
    let didOptimistic = false;
    try {
      setBills(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((b: any) => String(b._id || b.id) === String(id));
        if (idx !== -1) {
          didOptimistic = true;
          const copy = [...prev] as any[];
          copy[idx] = { ...copy[idx], ...updates, _optimistic: true };
          return copy;
        }
        return prev;
      });
      // optimistic table status if table changed
      if (updates.table) {
        setTables(prev => prev.map((t: any) => String(t._id || t.id) === String(updates.table) ? { ...t, status: 'occupied' } : t));
      }
      const response = await api.updateBill(id, updates);
      if (response.success && response.data) {
        applyResponseBill(response.data as any);
        if ((response.data as any).table) {
          const tid = String((response.data as any).table?._id || (response.data as any).table?.id || (response.data as any).table);
          if (tid) setTables(prev => prev.map((t: any) => String(t._id || t.id) === tid ? { ...t, status: (response.data as any).status === 'paid' || (response.data as any).status === 'cancelled' ? 'empty' : 'occupied' } : t));
        }
        showNotification(t('toast.bill.updated'), 'success');
        return response.data;
      }
      if (didOptimistic) setBills(snapshot);
      return null;
    } catch (error: unknown) {
      if (didOptimistic) setBills(snapshot);
      const err = error as { message?: string };
      showNotification(err.message || t('toast.bill.updateError'), 'error');
      return null;
    }
  };

  const addPayment = async (id: string, paymentData: any): Promise<Bill | null> => {
    let snapshot: Bill[] = [];
    let didOptimistic = false;
    try {
      setBills(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((b: any) => String(b._id || b.id) === String(id));
        if (idx !== -1) {
          didOptimistic = true;
          const copy = [...prev] as any[];
          const b: any = { ...copy[idx] };
          const amt = Number(paymentData.amount || paymentData.paymentAmount || 0);
          b.paid = (Number(b.paid) || 0) + amt;
          b.remaining = Math.max(0, (Number(b.total) || 0) - b.paid);
          if (b.remaining <= 0) b.status = 'paid'; else if (b.paid > 0) b.status = 'partial';
          copy[idx] = { ...b, _optimistic: true };
          return copy;
        }
        return prev;
      });
      const response = await api.addPayment(id, paymentData);
      if (response.success && response.data) {
        applyResponseBill(response.data as any);
        const { amount, method } = paymentData;
        const methodText = t(`toast.paymentMethods.${method}`, method);
        showNotification(t('toast.bill.paymentAdded', { amount, method: methodText }), 'success');
        updateNotificationCount(1);
        // table status update optimistically
        const tbl = (response.data as any).table;
        if (tbl) {
          const tid = String((tbl as any)._id || (tbl as any).id || tbl);
          setTables(prev => prev.map((t: any) => String(t._id || t.id) === tid ? { ...t, status: (response.data as any).status === 'paid' ? 'empty' : 'occupied' } : t));
        }
        return response.data;
      }
      if (didOptimistic) setBills(snapshot);
      showNotification((response as any)?.message || t('toast.bill.paymentError'), 'error');
      return null;
    } catch (error: unknown) {
      if (didOptimistic) setBills(snapshot);
      const err = error as { message?: string };
      showNotification(err.message || t('toast.bill.paymentError'), 'error');
      return null;
    }
  };

  const cancelBill = async (id: string): Promise<boolean> => {
    let snapshot: Bill[] = [];
    let didOptimistic = false;
    try {
      setBills(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((b: any) => String(b._id || b.id) === String(id));
        if (idx !== -1) {
          didOptimistic = true;
          const copy = [...prev] as any[];
          copy[idx] = { ...copy[idx], status: 'cancelled' as const, _optimistic: true };
          return copy;
        }
        return prev;
      });
      const response = await api.cancelBill(id);
      if (response.success) {
        setBills(prev => prev.map((bill: any) =>
          String(bill._id || bill.id) === String(id) ? { ...bill, status: 'cancelled' as const, _optimistic: undefined } : bill
        ));
        showNotification(t('toast.bill.cancelled'), 'success');
        return true;
      } else {
        if (didOptimistic) setBills(snapshot);
        return false;
      }
    } catch (error: unknown) {
      if (didOptimistic) setBills(snapshot);
      const err = error as { message?: string };
      showNotification(err.message || t('toast.bill.cancelError'), 'error');
      return false;
    }
  };

  const getBillItems = async (id: string): Promise<BillItem[]> => {
    try {
      const response = await api.getBillItems(id);
      return response.success && response.data ? response.data : [];
    } catch (error) {
      return [];
    }
  };

  const addPartialPayment = async (id: string, paymentData: any): Promise<Bill | null> => {
    let snapshot: Bill[] = [];
    let didOptimistic = false;
    try {
      setBills(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((b: any) => String(b._id || b.id) === String(id));
        if (idx !== -1 && paymentData?.items) {
          didOptimistic = true;
          const copy = [...prev] as any[];
          const b: any = { ...copy[idx] };
          const addAmt = (paymentData.items || []).reduce((s: number, it: any) => s + (Number(it.price || 0) * Number(it.quantity || 0) || 0), 0);
          // fallback: if no price in paymentData.items, estimate via bill items
          b.paid = (Number(b.paid) || 0) + (addAmt || 0);
          b.remaining = Math.max(0, (Number(b.total) || 0) - b.paid);
          if (b.remaining <= 0) b.status = 'paid'; else if (b.paid > 0) b.status = 'partial';
          copy[idx] = { ...b, _optimistic: true };
          return copy;
        } else if (idx !== -1) {
          didOptimistic = true;
          const copy = [...prev] as any[];
          copy[idx] = { ...copy[idx], _optimistic: true };
          return copy;
        }
        return prev;
      });
      const response = await api.addPartialPayment(id, paymentData);
      if (response.success && response.data) {
        applyResponseBill(response.data as any);
        showNotification(t('toast.bill.partialPayment'), 'success');
        return response.data;
      }
      if (didOptimistic) setBills(snapshot);
      showNotification((response as any)?.message || t('toast.bill.partialPaymentError'), 'error');
      return null;
    } catch (error: unknown) {
      if (didOptimistic) setBills(snapshot);
      const err = error as { message?: string };
      showNotification(err.message || t('toast.bill.partialPaymentError'), 'error');
      return null;
    }
  };
  const addPartialPaymentAggregated = async (id: string, paymentData: any): Promise<Bill | null> => {
    let snapshot: Bill[] = [];
    let didOptimistic = false;
    try {
      setBills(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((b: any) => String(b._id || b.id) === String(id));
        if (idx !== -1) { didOptimistic = true; const copy = [...prev] as any[]; copy[idx] = { ...copy[idx], _optimistic: true }; return copy; }
        return prev;
      });
      const response = await api.addPartialPaymentAggregated(id, paymentData);
      if (response.success && response.data) {
        applyResponseBill(response.data as any);
        showNotification(t('toast.bill.partialPayment'), 'success');
        return response.data;
      }
      if (didOptimistic) setBills(snapshot);
      showNotification((response as any)?.message || t('toast.bill.partialPaymentError'), 'error');
      return null;
    } catch (e: unknown) { if (didOptimistic) setBills(snapshot); const err = e as { message?: string }; showNotification(err.message || t('toast.bill.partialPaymentError'), 'error'); return null; }
  };
  const payForItems = async (id: string, paymentData: any): Promise<Bill | null> => {
    let snapshot: Bill[] = [];
    let didOptimistic = false;
    try {
      setBills(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((b: any) => String(b._id || b.id) === String(id));
        if (idx !== -1) { didOptimistic = true; const copy = [...prev] as any[]; copy[idx] = { ...copy[idx], _optimistic: true }; return copy; }
        return prev;
      });
      const response = await api.payForItems(id, paymentData);
      if (response.success && response.data) {
        applyResponseBill(response.data as any);
        showNotification(t('toast.bill.partialPayment'), 'success');
        return response.data;
      }
      if (didOptimistic) setBills(snapshot);
      showNotification((response as any)?.message || t('toast.bill.partialPaymentError'), 'error');
      return null;
    } catch (e: unknown) { if (didOptimistic) setBills(snapshot); const err = e as { message?: string }; showNotification(err.message || t('toast.bill.partialPaymentError'), 'error'); return null; }
  };
  const paySessionPartial = async (id: string, paymentData: any): Promise<Bill | null> => {
    let snapshot: Bill[] = [];
    let didOptimistic = false;
    try {
      setBills(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((b: any) => String(b._id || b.id) === String(id));
        if (idx !== -1) { didOptimistic = true; const copy = [...prev] as any[]; const b:any = { ...copy[idx] }; b.paid = (Number(b.paid)||0) + Number(paymentData.amount||0); b.remaining = Math.max(0, (Number(b.total)||0)-b.paid); if (b.remaining<=0) b.status='paid'; else if (b.paid>0) b.status='partial'; copy[idx] = { ...b, _optimistic: true }; return copy; }
        return prev;
      });
      const response = await api.paySessionPartial(id, paymentData);
      if (response.success && response.data) {
        applyResponseBill(response.data as any);
        showNotification(t('toast.bill.partialPayment'), 'success');
        return response.data;
      }
      if (didOptimistic) setBills(snapshot);
      showNotification((response as any)?.message || t('toast.bill.partialPaymentError'), 'error');
      return null;
    } catch (e: unknown) { if (didOptimistic) setBills(snapshot); const err = e as { message?: string }; showNotification(err.message || t('toast.bill.partialPaymentError'), 'error'); return null; }
  };
  const updateBillAggregatedItems = async (id: string, data: any): Promise<Bill | null> => {
    let snapshot: Bill[] = [];
    let didOptimistic = false;
    try {
      setBills(prev => {
        snapshot = [...prev];
        const idx = prev.findIndex((b: any) => String(b._id || b.id) === String(id));
        if (idx !== -1) {
          didOptimistic = true;
          const copy = [...prev] as any[];
          const cur: any = copy[idx];
          const items: any[] = Array.isArray(data?.items) ? data.items : [];
          const estSubtotal = items.reduce((s: number, it: any) => s + (Number(it.price) || 0) * (Number(it.quantity) || 1), 0);
          const estDiscount = Number(data?.discount || 0) || 0;
          // optimistic totals: show new remaining instantly, corrected by server response / socket
          const optimistic: any = { ...cur, _optimistic: true };
          if (items.length > 0) {
            // approximate: fixed discount not known without org settings; keep current fixed portion
            const fixedAmt = Number(cur.fixedDiscount?.amount || 0) || 0;
            optimistic.subtotal = estSubtotal;
            const discTotal = estSubtotal - fixedAmt - estDiscount;
            optimistic.total = Math.max(0, discTotal);
            optimistic.remaining = Math.max(0, discTotal - Number(cur.paid || 0));
            optimistic.updatedAt = new Date().toISOString();
          }
          copy[idx] = optimistic;
          return copy;
        }
        return prev;
      });
      const response = await api.updateBillAggregatedItems(id, data);
      if (response.success && response.data) {
        applyResponseBill(response.data as any);
        showNotification(t('toast.bill.updated'), 'success');
        return response.data;
      }
      if (didOptimistic) setBills(snapshot);
      return null;
    } catch (e: unknown) { if (didOptimistic) setBills(snapshot); const err = e as { message?: string }; showNotification(err.message || t('toast.bill.updateError'), 'error'); return null; }
  };
  const deleteBill = async (id: string): Promise<boolean> => {
    let snapshot: Bill[] = [];
    let deleted: Bill | null = null;
    try {
      setBills(prev => {
        snapshot = [...prev];
        const found = prev.find((b: any) => String(b._id || b.id) === String(id));
        if (found) deleted = found as any;
        return prev.filter((b: any) => String(b._id || b.id) !== String(id));
      });
      const response = await api.deleteBill(id);
      if (response.success) {
        showNotification(t('toast.bill.deleted'), 'success');
        // update tables optimistically to empty if no other unpaid bills for that table
        if ((deleted as any)?.table) {
          const tid = String(((deleted as any).table as any)?._id || ((deleted as any).table as any)?.id || (deleted as any).table);
          setTables(prev => prev.map((t: any) => String(t._id || t.id) === tid ? { ...t, status: 'empty' } : t));
        }
        return true;
      }
      if (deleted) setBills(snapshot);
      return false;
    } catch (e: unknown) { if (deleted) setBills(snapshot); const err = e as { message?: string }; showNotification(err.message || 'delete error', 'error'); return false; }
  };

  const createCost = async (costData: any): Promise<Cost | null> => {
    try {
      const response = await api.createCost(costData);
      if (response.success && response.data) {
        setCosts(prev => [...prev, response.data!]);
        showNotification(t('toast.cost.added'), 'success');
        updateNotificationCount(1);
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.cost.addError'), 'error');
      return null;
    }
  };

  const updateCost = async (id: string, updates: any): Promise<Cost | null> => {
    try {
      const response = await api.updateCost(id, updates);
      if (response.success && response.data) {
        setCosts(prev => prev.map(cost =>
          cost.id === id ? response.data! : cost
        ));
        showNotification(t('toast.cost.updated'), 'success');
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.cost.updateError'), 'error');
      return null;
    }
  };

  const deleteCost = async (id: string): Promise<boolean> => {
    try {
      const response = await api.deleteCost(id);
      if (response.success) {
        setCosts(prev => prev.filter(cost => cost.id !== id));
        showNotification(t('toast.cost.deleted'), 'success');
        return true;
      }
      return false;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.cost.deleteError'), 'error');
      return false;
    }
  };

  const createDevice = async (deviceData: any): Promise<Device | null> => {
    try {
      const response = await api.createDevice(deviceData);
      if (response.success && response.data) {
        setDevices(prev => [...prev, response.data!]);
        showNotification(t('toast.device.added'), 'success');
        updateNotificationCount(1);
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.device.addError'), 'error');
      return null;
    }
  };

  const updateDevice = async (id: string, updates: any): Promise<Device | null> => {
    try {
      const response = await api.updateDevice(id, updates);
      if (response.success && response.data) {
        setDevices(prev => prev.map(device =>
          device.id === id ? response.data! : device
        ));
        showNotification(t('toast.device.updated'), 'success');
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.device.updateError'), 'error');
      return null;
    }
  };

  const updateDeviceStatus = async (id: string, status: string): Promise<Device | null> => {
    try {
      const response = await api.updateDeviceStatus(id, { status });
      if (response.success && response.data) {
        setDevices(prev => prev.map(device =>
          device.id === id ? response.data! : device
        ));
        showNotification(t('toast.device.statusUpdated'), 'success');
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.device.statusError'), 'error');
      return null;
    }
  };

  const deleteDevice = async (id: string): Promise<boolean> => {
    try {
      const response = await api.deleteDevice(id);
      if (response.success) {
        await fetchDevices();
        showNotification(t('toast.device.deleted'), 'success');
        return true;
      }
      return false;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.device.deleteError'), 'error');
      return false;
    }
  };

  const getDeviceStats = async (): Promise<any> => {
    try {
      const response = await api.getDeviceStats();
      return response.success ? response.data : null;
    } catch (error) {
      return null;
    }
  };

  const createMenuItem = async (itemData: any): Promise<MenuItem | null> => {
    try {
      const response = await api.createMenuItem(itemData);
      if (response.success && response.data) {
        await fetchMenuItems();
        showNotification(t('toast.menu.itemAdded'), 'success');
        updateNotificationCount(1);
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.menu.itemAddError'), 'error');
      return null;
    }
  };

  const updateMenuItem = async (id: string, updates: any): Promise<MenuItem | null> => {
    try {
      const response = await api.updateMenuItem(id, updates);
      if (response.success && response.data) {
        await fetchMenuItems();
        showNotification(t('toast.menu.itemUpdated'), 'success');
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.menu.itemUpdateError'), 'error');
      return null;
    }
  };

  const deleteMenuItem = async (id: string): Promise<boolean> => {
    try {
      const response = await api.deleteMenuItem(id);
      if (response.success) {
        await fetchMenuItems();
        showNotification(t('toast.menu.itemDeleted'), 'success');
        return true;
      }
      return false;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.menu.itemDeleteError'), 'error');
      return false;
    }
  };

  const mergeMenuItems = async (itemIds: string[], name?: string): Promise<MenuItem | null> => {
    try {
      const response = await api.mergeMenuItems(itemIds, name);
      if (response.success && response.data) {
        await fetchMenuItems();
        showNotification(t('toast.menu.itemsMerged'), 'success');
        return response.data;
      }
      showNotification((response as any).message || t('toast.menu.mergeError'), 'error');
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.menu.mergeError'), 'error');
      return null;
    }
  };

  const getMenuItemsByCategory = async (category: string): Promise<MenuItem[]> => {
    try {
      const response = await api.getMenuItemsByCategory(category);
      return response.success && response.data ? response.data : [];
    } catch (error) {
      return [];
    }
  };

  const getPopularMenuItems = async (limit?: number): Promise<MenuItem[]> => {
    try {
      const response = await api.getPopularMenuItems(limit);
      return response.success && response.data ? response.data : [];
    } catch (error) {
      return [];
    }
  };

  const getMenuStats = async (): Promise<any> => {
    try {
      const response = await api.getMenuStats();
      return response.success ? response.data : null;
    } catch (error) {
      return null;
    }
  };

  const fetchMenuSections = async (): Promise<void> => {
    try {
      const response = await api.getMenuSections();
      if (response.success && response.data) {
        setMenuSections(response.data);
      }
    } catch (error) {
    }
  };

  const createMenuSection = async (sectionData: any): Promise<MenuSection | null> => {
    try {
      const response = await api.createMenuSection(sectionData);
      if (response.success && response.data) {
        await fetchMenuSections();
        showNotification(t('toast.menuSection.added'), 'success');
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.menuSection.addError'), 'error');
      return null;
    }
  };

  const updateMenuSection = async (id: string, updates: any): Promise<MenuSection | null> => {
    try {
      const response = await api.updateMenuSection(id, updates);
      if (response.success && response.data) {
        await fetchMenuSections();
        showNotification(t('toast.menuSection.updated'), 'success');
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.menuSection.updateError'), 'error');
      return null;
    }
  };

  const deleteMenuSection = async (id: string): Promise<boolean> => {
    try {
      const response = await api.deleteMenuSection(id);
      if (response.success) {
        await fetchMenuSections();
        showNotification(t('toast.menuSection.deleted'), 'success');
        return true;
      }
      return false;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.menuSection.deleteError'), 'error');
      return false;
    }
  };

  const fetchMenuCategories = async (sectionId?: string): Promise<void> => {
    try {
      const response = await api.getMenuCategories(sectionId ? { section: sectionId } : undefined);
      if (response.success && response.data) {
        setMenuCategories(response.data);
      }
    } catch (error) {
    }
  };

  const createMenuCategory = async (categoryData: any): Promise<MenuCategory | null> => {
    try {
      const response = await api.createMenuCategory(categoryData);
      if (response.success && response.data) {
        await fetchMenuCategories();
        showNotification(t('toast.menuCategory.added'), 'success');
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.menuCategory.addError'), 'error');
      return null;
    }
  };

  const updateMenuCategory = async (id: string, updates: any): Promise<MenuCategory | null> => {
    try {
      const response = await api.updateMenuCategory(id, updates);
      if (response.success && response.data) {
        await fetchMenuCategories();
        showNotification(t('toast.menuCategory.updated'), 'success');
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.menuCategory.updateError'), 'error');
      return null;
    }
  };

  const deleteMenuCategory = async (id: string): Promise<boolean> => {
    try {
      const response = await api.deleteMenuCategory(id);
      if (response.success) {
        await fetchMenuCategories();
        showNotification(t('toast.menuCategory.deleted'), 'success');
        return true;
      }
      return false;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.menuCategory.deleteError'), 'error');
      return false;
    }
  };

  const fetchTableSections = async () => {
    try {
      const response = await api.getTableSections();
      if (response.success && response.data) {
        const normalized = response.data.map((s: any) => ({ ...s, _id: s._id || s.id, id: s._id || s.id }));
        const unique = Array.from(new Map(normalized.filter((s: any) => s.id).map((s: any) => [String(s.id), s])).values());
        setTableSections(unique);
        return unique;
      }
      throw new Error(response.message || 'Failed to load table sections');
    } catch (error) {
      console.error('Failed to load table sections:', error);
      throw error;
    }
  };

  const createTableSection = async (sectionData: any): Promise<any> => {
    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const optimisticSection: any = {
      _id: tempId,
      id: tempId,
      name: sectionData.name?.trim() || sectionData.name,
      description: sectionData.description ?? null,
      sortOrder: sectionData.sortOrder ?? 0,
      isActive: true,
      createdAt: new Date().toISOString(),
      _optimistic: true,
    };
    setTableSections(prev => [...prev, optimisticSection]);
    try {
      const response = await api.createTableSection(sectionData);
      if (response.success && response.data) {
        const real: any = { ...response.data, _id: response.data._id || response.data.id, id: response.data._id || response.data.id };
        setTableSections(prev => {
          if (prev.some((s: any) => String(s._id || s.id) === tempId)) {
            return prev.map((s: any) => String(s._id || s.id) === tempId ? { ...real } : s);
          }
          if (prev.some((s: any) => String(s._id || s.id) === String(real._id || real.id))) {
            return prev.map((s: any) => String(s._id || s.id) === String(real._id || real.id) ? { ...s, ...real } : s).filter((s: any) => String(s._id || s.id) !== tempId);
          }
          return [...prev.filter((s: any) => String(s._id || s.id) !== tempId), real];
        });
        showNotification(t('toast.tableSection.added'), 'success');
        return response.data;
      }
      setTableSections(prev => prev.filter((s: any) => String(s._id || s.id) !== tempId));
      showNotification((response as any)?.message || t('toast.tableSection.addError'), 'error');
      return null;
    } catch (error: unknown) {
      setTableSections(prev => prev.filter((s: any) => String(s._id || s.id) !== tempId));
      const err = error as { message?: string };
      showNotification(err.message || t('toast.tableSection.addError'), 'error');
      return null;
    }
  };

  const updateTableSection = async (id: string, updates: any): Promise<any> => {
    let revertData: any = null;
    setTableSections(prev => {
      const found = prev.find((s: any) => String(s._id || s.id) === String(id));
      if (found) revertData = { ...found };
      return prev.map((s: any) => String(s._id || s.id) === String(id) ? { ...s, ...updates } : s);
    });
    try {
      const response = await api.updateTableSection(id, updates);
      if (response.success && response.data) {
        const real: any = { ...response.data, _id: response.data._id || response.data.id, id: response.data._id || response.data.id };
        setTableSections(prev => prev.map((s: any) => String(s._id || s.id) === String(id) ? { ...s, ...real } : s));
        showNotification(t('toast.tableSection.updated'), 'success');
        return response.data;
      }
      if (revertData) setTableSections(prev => prev.map((s: any) => String(s._id || s.id) === String(id) ? revertData : s));
      showNotification((response as any)?.message || t('toast.tableSection.updateError'), 'error');
      return null;
    } catch (error: unknown) {
      if (revertData) setTableSections(prev => prev.map((s: any) => String(s._id || s.id) === String(id) ? revertData : s));
      const err = error as { message?: string };
      showNotification(err.message || t('toast.tableSection.updateError'), 'error');
      return null;
    }
  };

  const deleteTableSection = async (id: string): Promise<boolean> => {
    let deleted: any = null;
    setTableSections(prev => {
      deleted = prev.find((s: any) => String(s._id || s.id) === String(id));
      return prev.filter((s: any) => String(s._id || s.id) !== String(id));
    });
    try {
      const response = await api.deleteTableSection(id);
      if (response.success) {
        showNotification(t('toast.tableSection.deleted'), 'success');
        return true;
      }
      if (deleted) setTableSections(prev => [...prev, deleted]);
      showNotification((response as any)?.message || t('toast.tableSection.deleteError'), 'error');
      return false;
    } catch (error: unknown) {
      if (deleted) setTableSections(prev => [...prev, deleted]);
      const err = error as { message?: string };
      showNotification(err.message || t('toast.tableSection.deleteError'), 'error');
      return false;
    }
  };

  const fetchTablesInner = async (sectionId?: string) => {
    try {
      const response = await api.getTables(sectionId ? { section: sectionId } : undefined);
      if (response.success && response.data) {
        const uniqueTables = Array.from(
          new Map(
            response.data
              .map((table: any) => ({
                ...table,
                id: table._id || table.id,
              }))
              .filter((table: any) => table.id)
              .map((table: any) => [String(table.id), table])
          ).values()
        );
        setTables(uniqueTables);
        return uniqueTables;
      }
      throw new Error(response.message || 'Failed to load tables');
    } catch (error) {
      console.error('Failed to load tables:', error);
      throw error;
    }
  };
  const fetchTables = useCallback((sectionId?: string) =>
    withInFlight(`tables:${sectionId || "all"}`, () => fetchTablesInner(sectionId)), []);

  const getTableStatus = async (id: string): Promise<{ table: any; hasUnpaidOrders: boolean; orders: Order[]; bills?: Bill[] } | null> => {
    try {
      const response = await api.getTableStatus(id);
      if (response.success && response.data) {
        const tableBills = bills.filter(bill =>
          bill.table &&
          (bill.table as any)._id === id &&
          bill.status !== 'paid' &&
          bill.status !== 'cancelled'
        );

        return {
          ...response.data,
          bills: tableBills
        };
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.table.statusError'), 'error');
      return null;
    }
  };

  const createTable = async (tableData: any): Promise<any> => {
    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const optimisticTable: any = {
      _id: tempId,
      id: tempId,
      number: typeof tableData.number === 'string' ? tableData.number.trim() : tableData.number,
      section: tableData.section,
      status: 'empty',
      isActive: true,
      createdAt: new Date().toISOString(),
      _optimistic: true,
    };
    setTables(prev => [...prev, optimisticTable]);
    try {
      const response = await api.createTable(tableData);
      if (response.success && response.data) {
        const real: any = { ...response.data, _id: response.data._id || response.data.id, id: response.data._id || response.data.id };
        // ensure section id is normalized
        setTables(prev => {
          if (prev.some((t: any) => String(t._id || t.id) === tempId)) {
            return prev.map((t: any) => String(t._id || t.id) === tempId ? { ...t, ...real, _optimistic: undefined, id: real._id, _id: real._id } : t);
          }
          const realIdStr = String(real._id || real.id);
          if (prev.some((t: any) => String(t._id || t.id) === realIdStr)) {
            return prev.map((t: any) => String(t._id || t.id) === realIdStr ? { ...t, ...real, _optimistic: undefined } : t).filter((t: any) => String(t._id || t.id) !== tempId);
          }
          // if socket already inserted optimistic replacement via number+section, ensure dedup by filtering temp
          // also handle socket race: remove any remaining temp with same number+section
          const filtered = prev.filter((t: any) => String(t._id || t.id) !== tempId);
          // if there was an optimistic with same number+section still lingering (matching logic in socket), it's already filtered
          return [...filtered, { ...optimisticTable, ...real, _id: real._id, id: real._id, _optimistic: undefined }];
        });
        showNotification(t('toast.table.added'), 'success');
        return response.data;
      }
      setTables(prev => prev.filter((t: any) => String(t._id || t.id) !== tempId));
      showNotification((response as any)?.message || t('toast.table.addError'), 'error');
      return null;
    } catch (error: unknown) {
      setTables(prev => prev.filter((t: any) => String(t._id || t.id) !== tempId));
      const err = error as { message?: string };
      showNotification(err.message || t('toast.table.addError'), 'error');
      return null;
    }
  };

  const updateTable = async (id: string, updates: any): Promise<any> => {
    let revertData: any = null;
    const normalizedUpdates: any = { ...updates };
    if (normalizedUpdates.number !== undefined) {
      normalizedUpdates.number = typeof normalizedUpdates.number === 'string' ? normalizedUpdates.number.trim() : normalizedUpdates.number;
    }
    setTables(prev => {
      const found = prev.find((t: any) => String(t._id || t.id) === String(id));
      if (found) revertData = { ...found };
      return prev.map((t: any) => String(t._id || t.id) === String(id) ? { ...t, ...normalizedUpdates } : t);
    });
    try {
      const response = await api.updateTable(id, updates);
      if (response.success && response.data) {
        const real: any = { ...response.data, _id: response.data._id || response.data.id, id: response.data._id || response.data.id };
        setTables(prev => prev.map((t: any) => String(t._id || t.id) === String(id) ? { ...t, ...real } : t));
        showNotification(t('toast.table.updated'), 'success');
        return response.data;
      }
      if (revertData) setTables(prev => prev.map((t: any) => String(t._id || t.id) === String(id) ? revertData : t));
      showNotification((response as any)?.message || t('toast.table.updateError'), 'error');
      return null;
    } catch (error: unknown) {
      if (revertData) setTables(prev => prev.map((t: any) => String(t._id || t.id) === String(id) ? revertData : t));
      const err = error as { message?: string };
      showNotification(err.message || t('toast.table.updateError'), 'error');
      return null;
    }
  };

  const deleteTable = async (id: string): Promise<boolean> => {
    let deleted: any = null;
    setTables(prev => {
      deleted = prev.find((t: any) => String(t._id || t.id) === String(id));
      return prev.filter((t: any) => String(t._id || t.id) !== String(id));
    });
    try {
      const response = await api.deleteTable(id);
      if (response.success) {
        showNotification(t('toast.table.deleted'), 'success');
        return true;
      }
      if (deleted) setTables(prev => [...prev, deleted]);
      showNotification((response as any)?.message || t('toast.table.deleteError'), 'error');
      return false;
    } catch (error: unknown) {
      if (deleted) setTables(prev => [...prev, deleted]);
      const err = error as { message?: string };
      showNotification(err.message || t('toast.table.deleteError'), 'error');
      return false;
    }
  };

  const createUser = async (userData: any): Promise<User | null> => {
    try {
      const payload = { ...userData };
      if (userData.role === 'owner') {
        payload.businessName = userData.businessName;
        payload.businessType = userData.businessType;
      } else {
        delete payload.businessName;
        delete payload.businessType;
      }
      const response = await api.createUser(payload);
      if (response.success && response.data) {
        showNotification(t('toast.user.added'), 'success');
        await fetchUsers();
        updateNotificationCount(1);
        return response.data;
      }
      showNotification(response.message || t('toast.user.addError'), 'error');
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.user.addError'), 'error');
      return null;
    }
  };

  const updateUser = async (id: string, updates: any): Promise<User | null> => {
    try {
      const response = await api.updateUser(id, updates);
      if (response.success && response.data) {
        showNotification(t('toast.user.updated'), 'success');
        await fetchUsers();
        return response.data;
      }
      showNotification(response.message || t('toast.user.updateError'), 'error');
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.user.updateError'), 'error');
      return null;
    }
  };

  const deleteUser = async (id: string): Promise<boolean> => {
    try {
      const response = await api.deleteUser(id);
      if (response.success) {
        showNotification(t('toast.user.deleted'), 'success');
        await fetchUsers();
        return true;
      }
      showNotification(response.message || t('toast.user.deleteError'), 'error');
      return false;
    } catch (error: any) {
      console.error('Delete user error:', error);

      let errorMessage = t('toast.user.deleteError');

      if (error.response?.status === 403) {
        errorMessage = error.response?.data?.message || t('toast.user.deleteForbidden');
      } else if (error.response?.status === 401) {
        errorMessage = t('toast.user.sessionExpired');
      } else if (error.response?.status === 404) {
        errorMessage = t('toast.user.notFound');
      } else if (error.response?.data?.message) {
        errorMessage = error.response.data.message;
      } else if (error.message) {
        errorMessage = error.message;
      }

      showNotification(errorMessage, 'error');
      return false;
    }
  };

  const fetchDashboardData = async (): Promise<void> => {
    if (!user) return;
    await Promise.all([
      fetchBills(),
      fetchOrders(),
      fetchSessions(),
      fetchTables(),
    ]);
  };

  const refreshData = async (retryCount = 0): Promise<void> => {
    if (!user) return;

    try {
      await Promise.all([
        fetchOrders(),
        fetchBills(),
        fetchSessions(),
        fetchInventory(),
        fetchCosts(),
        fetchDevices(),
        fetchMenuItems(),
        fetchAvailableMenuItems(),
        fetchMenuSections(),
        fetchMenuCategories(),
        fetchInventoryItems(),
        fetchUsers(),
        fetchSettings(),
      ]);
    } catch (error) {
      console.warn('Error in refreshData:', error);

      if (retryCount < 1 && user) {
        setTimeout(() => {
          refreshData(retryCount + 1);
        }, 1000);
      }
    }
  };

  const forceRefreshData = async (): Promise<void> => {
    if (!user) return;

    setOrders([]);
    setBills([]);
    setSessions([]);


    await refreshData(0);
  };

  // ── Global real-time sync — كل الـ schemas لحظياً (أولوية قصوى + ثانوية) ──
  const globalSocketRef = useRef<Socket | null>(null);
  // بصمة آخر توست نشاط — لمنع التكرار عند البث المزدوج (فوري + legacy).
  const lastActivityToastRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  // تجميع المتتابع: نفس النوع+الإجراء خلال 60 ثانية يُحدّث توستاً واحداً (+N).
  const activityGroupsRef = useRef<Map<string, { toastId: React.ReactText; count: number; at: number }>>(new Map());
  const debounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const debouncedFetch = (key: string, fn: () => void | Promise<void>) => {
    const existing = debounceTimersRef.current.get(key);
    if (existing) clearTimeout(existing);
    const id = setTimeout(() => {
      debounceTimersRef.current.delete(key);
      fn();
    }, 0); // فوري — بدون تأخير ملموس
    debounceTimersRef.current.set(key, id);
  };
  // Keep latest fetchers in ref to avoid stale closures
  const fetchersRef = useRef({
    fetchBills, fetchOrders, fetchSessions, fetchInventory, fetchInventoryItems,
    fetchWarehouseItems, fetchMenuItems, fetchAvailableMenuItems, fetchMenuSections,
    fetchMenuCategories, fetchCosts, fetchDevices, fetchTables, fetchTableSections,
    fetchUsers, fetchSettings,
  } as any);
  useEffect(() => {
    fetchersRef.current = {
      fetchBills, fetchOrders, fetchSessions, fetchInventory, fetchInventoryItems,
      fetchWarehouseItems, fetchMenuItems, fetchAvailableMenuItems, fetchMenuSections,
      fetchMenuCategories, fetchCosts, fetchDevices, fetchTables, fetchTableSections,
      fetchUsers, fetchSettings,
    } as any;
  });
  useEffect(() => {
    if (!user) {
      if (globalSocketRef.current) {
        globalSocketRef.current.disconnect();
        globalSocketRef.current = null;
      }
      return;
    }
    if (globalSocketRef.current) return;
    const socketUrl = API_BASE_URL.replace(/\/api\/?$/, '');
    const token = safeGet('token') || undefined;
    const socket: Socket = io(socketUrl, {
      auth: { token },
      path: '/socket.io/',
      transports: ['websocket', 'polling'],
      reconnection: true, reconnectionDelay: 1000, reconnectionAttempts: Infinity, reconnectionDelayMax: 10000,
    });
    globalSocketRef.current = socket;
    try {
      // info (ظاهر دائماً) لحالة الرابط — debug للأحداث فقط.
      socket.on('connect', () => { try { console.info('[socket] connected', socket.id, socketUrl); } catch {} });
      socket.on('disconnect', (reason: any) => { try { console.info('[socket] disconnected', reason); } catch {} });
      socket.on('connect_error', (err: any) => { try { console.info('[socket] connect_error', err?.message); } catch {} });
    } catch {}

    // Helper to trigger fetch with debounce
    const on = (event: string, key: string, fn: () => void | Promise<void>) => {
      socket.on(event, () => debouncedFetch(key, fn));
    };

    // ── أولوية قصوى: فواتير / طلبات / جلسات / حالة طاولات ──
    on('bill-update', 'bills', () => fetchersRef.current.fetchBills());
    on('payment-received', 'bills', () => fetchersRef.current.fetchBills());
    on('partial-payment-received', 'bills', () => fetchersRef.current.fetchBills());
    on('order-update', 'orders', () => fetchersRef.current.fetchOrders());
    on('new-order', 'orders', () => fetchersRef.current.fetchOrders());
    on('order-ready', 'orders', () => fetchersRef.current.fetchOrders());
    on('session-update', 'sessions', () => fetchersRef.current.fetchSessions());
    on('table-status-update', 'tables', () => fetchersRef.current.fetchTables());
    // المخزون — على كل تعديل (ليس فقط low-stock)
    on('inventory-update', 'inventory', () => {
      debouncedFetch('inventory', () => fetchersRef.current.fetchInventoryItems());
      debouncedFetch('warehouse', () => fetchersRef.current.fetchWarehouseItems());
    });
    on('low-stock-alert', 'inventory', () => fetchersRef.current.fetchInventoryItems());

    // ── ثانوية: أصناف / تكاليف / أجهزة / طاولات / أقسام / إعدادات ──
    on('menu-update', 'menu', () => {
      debouncedFetch('menuItems', () => fetchersRef.current.fetchMenuItems());
      debouncedFetch('availableMenu', () => fetchersRef.current.fetchAvailableMenuItems());
      debouncedFetch('menuSections', () => fetchersRef.current.fetchMenuSections());
      debouncedFetch('menuCategories', () => fetchersRef.current.fetchMenuCategories());
    });
    on('cost-update', 'costs', () => fetchersRef.current.fetchCosts());
    on('device-update', 'devices', () => fetchersRef.current.fetchDevices());
    on('table-update', 'tables', () => fetchersRef.current.fetchTables());
    on('table-section-update', 'tableSections', () => fetchersRef.current.fetchTableSections());
    on('settings-update', 'settings', () => fetchersRef.current.fetchSettings());

    // ── Instant (<100ms) directly mutate state — Orders/Tables real-time ──
    const normalizeId = (id: any) => String(id);
    const onOrderCreated = (order: any) => {
      if (!order) return;
      const oid = order._id || order.id;
      if (!oid) return;
      setOrders(prev => {
        const optimisticIdx = prev.findIndex((o: any) => String(o._id).startsWith('temp-') || (o as any)._optimistic);
        if (optimisticIdx !== -1) {
          const withoutOptimistic = prev.filter((_, i) => i !== optimisticIdx);
          if (withoutOptimistic.some((o: any) => normalizeId(o._id) === normalizeId(oid) || normalizeId(o.id) === normalizeId(oid))) {
            return withoutOptimistic.map((o: any) => (normalizeId(o._id) === normalizeId(oid) || normalizeId(o.id) === normalizeId(oid)) ? { ...o, ...order, id: oid, _id: oid } : o);
          }
          const normalized = { ...order, id: oid, _id: oid };
          const before = withoutOptimistic.slice(0, optimisticIdx);
          const after = withoutOptimistic.slice(optimisticIdx);
          return [...before, normalized, ...after];
        }
        const filtered = prev.filter((o: any) => !String(o._id).startsWith('temp-') || o._id !== oid);
        if (filtered.some((o: any) => normalizeId(o._id) === normalizeId(oid) || normalizeId(o.id) === normalizeId(oid))) {
          return filtered.map((o: any) => (normalizeId(o._id) === normalizeId(oid) || normalizeId(o.id) === normalizeId(oid)) ? { ...o, ...order, id: oid, _id: oid } : o);
        }
        const normalized = { ...order, id: oid, _id: oid };
        return [normalized, ...filtered];
      });
      // ── cross-collection instant sync: bills + tables ──
      try {
        const billId = getId((order as any).bill);
        if (billId) {
          setBills(prev => {
            const idx = prev.findIndex((b: any) => sameId(b, billId));
            if (idx !== -1) {
              const copy = [...prev] as any[];
              const b: any = { ...copy[idx] };
              const ordersArr = Array.isArray(b.orders) ? [...b.orders] : [];
              const isNew = !ordersArr.some((o: any) => sameId(o, oid));
              if (isNew) {
                ordersArr.push(order);
                b.orders = ordersArr;
                // instant totals: until bill:updated arrives (≤100ms) show correct remaining
                const amt = Number((order as any).finalAmount ?? (order as any).total ?? (order as any).totalAmount ?? 0) || 0;
                if (amt) {
                  b.subtotal = Number(b.subtotal || 0) + amt;
                  b.total = Number(b.total || 0) + amt;
                  b.remaining = Number(b.remaining || 0) + amt;
                  b.updatedAt = new Date().toISOString();
                }
              } else {
                b.orders = ordersArr.map((o: any) => sameId(o, oid) ? order : o);
              }
              copy[idx] = b;
              return copy;
            }
            return prev;
          });
        }
      } catch {}
      try {
        const tid = getId((order as any).table);
        if (tid) setTables(prev => prev.map((t: any) => sameId(t, tid) ? { ...t, status: 'occupied' } : t));
      } catch {}
    };
    const onOrderUpdated = (order: any) => {
      if (!order || !(order._id || order.id)) return;
      const oid = order._id || order.id;
      setOrders(prev => prev.map((o: any) => (normalizeId(o._id) === normalizeId(oid) || normalizeId(o.id) === normalizeId(oid)) ? { ...o, ...order, id: oid, _id: oid } : o));
      // cross-sync bill — also patch totals by delta until bill:updated arrives
      try {
        const billId = getId((order as any).bill);
        if (billId) {
          setBills(prev => prev.map((b: any) => {
            if (!sameId(b, billId)) return b;
            const ordersArrRaw = Array.isArray(b.orders) ? b.orders : [];
            const oldOrd = ordersArrRaw.find((o: any) => sameId(o, oid));
            const oldAmt = oldOrd ? Number((oldOrd as any).finalAmount ?? (oldOrd as any).total ?? 0) || 0 : 0;
            const newAmt = Number((order as any).finalAmount ?? (order as any).total ?? 0) || 0;
            const delta = newAmt - oldAmt;
            const ordersArr = ordersArrRaw.map((o: any) => sameId(o, oid) ? order : o);
            if (!ordersArr.some((o: any) => sameId(o, oid))) ordersArr.push(order);
            const patched: any = { ...b, orders: ordersArr };
            if (delta !== 0) {
              patched.subtotal = Number(b.subtotal || 0) + delta;
              patched.total = Number(b.total || 0) + delta;
              patched.remaining = Number(b.remaining || 0) + delta;
              patched.updatedAt = new Date().toISOString();
            }
            return patched;
          }));
        }
      } catch {}
      try {
        const tid = getId((order as any).table);
        if (tid) setTables(prev => prev.map((t: any) => sameId(t, tid) ? { ...t, status: 'occupied' } : t));
      } catch {}
    };
    const onOrderDeleted = (payload: any) => {
      const oid = payload?._id || payload?.id || payload;
      if (!oid) return;
      setOrders(prev => prev.filter((o: any) => !sameId(o, oid)));
      // cross-sync bill + table — also decrement totals instantly from embedded order
      try {
        setBills(prev => prev.map((b: any) => {
          const has = (b.orders || []).some((o: any) => sameId(o, oid));
          if (!has) return b;
          const embedded = (b.orders || []).find((o: any) => sameId(o, oid));
          const localAmt = embedded ? Number((embedded as any).finalAmount ?? (embedded as any).total ?? (embedded as any).totalAmount ?? 0) || 0 : 0;
          const filtered = (b.orders || []).filter((o: any) => !sameId(o, oid));
          const patched: any = { ...b, orders: filtered };
          if (localAmt) {
            patched.subtotal = Math.max(0, Number(b.subtotal || 0) - localAmt);
            patched.total = Math.max(0, Number(b.total || 0) - localAmt);
            patched.remaining = Math.max(0, Number(b.remaining || 0) - localAmt);
            patched.updatedAt = new Date().toISOString();
          }
          return patched;
        }));
      } catch {}
    };
    const onBillUpdated = (bill: any, eventType?: string) => {
      if (!bill) return;
      const bid = bill._id || bill.id;
      if (!bid) {
        if (bill._id) setBills(prev => prev.filter((b: any) => normalizeId(b._id) !== normalizeId(bill._id) && normalizeId(b.id) !== normalizeId(bill._id)));
        return;
      }
      if (eventType === 'deleted') {
        setBills(prev => prev.filter((b: any) => !sameId(b, bid)));
        // table status will be handled via table:statusChanged event; optimistic empty
        try {
          const tbl = getId((bill as any).table);
          if (tbl) setTables(prev => prev.map((t: any) => sameId(t, tbl) ? { ...t, status: 'empty' } : t));
        } catch {}
        return;
      }
      setBills(prev => {
        const exists = prev.some((b: any) => sameId(b, bid));
        const normalized = { ...bill, id: bid, _id: bid };
        if (exists) return prev.map((b: any) => {
          if (!sameId(b, bid)) return b;
          if (!isNewerBill(normalized, b)) return b;
          return mergeBillResponse(b, normalized);
        });
        if (bill.status && ['paid','cancelled'].includes(bill.status)) return prev.filter((b: any) => !sameId(b, bid));
        return [...prev, normalized];
      });
      // cross-sync tables instantly
      try {
        const tbl = getId((bill as any).table);
        if (tbl) {
          const isPaid = bill.status === 'paid' || bill.status === 'cancelled';
          setTables(prev => prev.map((t: any) => sameId(t, tbl) ? { ...t, status: isPaid ? 'empty' : 'occupied' } : t));
        }
      } catch {}
      // cross-sync orders that belong to this bill — update their bill reference status
      try {
        if (Array.isArray((bill as any).orders)) {
          const orderIds = new Set((bill as any).orders.map((o: any) => getId(o)));
          setOrders(prev => prev.map((o: any) => orderIds.has(getId(o)) ? { ...o, bill: { _id: bid, status: bill.status } } : o));
        }
      } catch {}
    };
    const onTableStatusChanged = (payload: any) => {
      const tid = payload?.tableId || payload?._id || payload?.id;
      const status = payload?.status;
      if (!tid || !status) return;
      setTables(prev => prev.map((t: any) => sameId(t, tid) ? { ...t, status } : t));
    };
    const getTableSectionIdForMatch = (sec: any): string => {
      if (!sec) return '';
      if (typeof sec === 'object') return String((sec as any)._id || (sec as any).id || '');
      return String(sec);
    };
    const onTableCreated = (table: any) => {
      if (!table || !(table._id || table.id)) return;
      const tid = table._id || table.id;
      const normalized = { ...table, id: tid, _id: tid } as any;
      setTables(prev => {
        if (prev.some((t: any) => normalizeId(t._id || t.id) === normalizeId(tid))) {
          return prev.map((t: any) => normalizeId(t._id || t.id) === normalizeId(tid) ? { ...t, ...normalized } : t);
        }
        // replace optimistic temp with same number+section if exists
        const realNum = String(table.number ?? '').trim();
        const realSec = getTableSectionIdForMatch(table.section);
        const optIdx = prev.findIndex((t: any) => {
          const isOpt = (t as any)._optimistic || String(t._id || t.id).startsWith('temp-');
          if (!isOpt) return false;
          const oNum = String(t.number ?? '').trim();
          const oSec = getTableSectionIdForMatch(t.section);
          return oNum === realNum && oSec === realSec;
        });
        if (optIdx !== -1) {
          const copy = [...prev];
          copy[optIdx] = normalized;
          return copy;
        }
        return [...prev.filter((t: any) => normalizeId(t._id || t.id) !== normalizeId(tid)), normalized];
      });
    };
    const onTableUpdated = (table: any) => {
      if (!table || !(table._id || table.id)) return;
      const tid = table._id || table.id;
      const normalized = { ...table, id: tid, _id: tid } as any;
      setTables(prev => {
        const exists = prev.some((t: any) => normalizeId(t._id || t.id) === normalizeId(tid));
        if (exists) return prev.map((t: any) => normalizeId(t._id || t.id) === normalizeId(tid) ? { ...t, ...normalized } : t);
        // if not found but is an update, treat as create with optimistic check
        const realNum = String(table.number ?? '').trim();
        const realSec = getTableSectionIdForMatch(table.section);
        const optIdx = prev.findIndex((t: any) => {
          const isOpt = (t as any)._optimistic || String(t._id || t.id).startsWith('temp-');
          if (!isOpt) return false;
          return String(t.number ?? '').trim() === realNum && getTableSectionIdForMatch(t.section) === realSec;
        });
        if (optIdx !== -1) {
          const copy = [...prev];
          copy[optIdx] = normalized;
          return copy;
        }
        return [...prev, normalized];
      });
    };
    const onTableCreatedOrUpdated = (table: any) => {
      if (!table || !(table._id || table.id)) return;
      const tid = table._id || table.id;
      if (String(tid).startsWith('temp-')) return;
      // delegate to update logic which handles both
      onTableUpdated(table);
    };
    const onTableDeleted = (payload: any) => {
      const tid = payload?._id || payload?.id || payload;
      if (!tid) return;
      setTables(prev => prev.filter((t: any) => normalizeId(t._id) !== normalizeId(tid) && normalizeId(t.id) !== normalizeId(tid)));
    };
    const onTableSectionCreated = (section: any) => {
      if (!section || !(section._id || section.id)) return;
      const sid = section._id || section.id;
      const normalized = { ...section, id: sid, _id: sid } as any;
      setTableSections(prev => {
        if (prev.some((s: any) => normalizeId(s._id || s.id) === normalizeId(sid))) {
          return prev.map((s: any) => normalizeId(s._id || s.id) === normalizeId(sid) ? { ...s, ...normalized } : s);
        }
        const realName = String(section.name ?? '').trim();
        const optIdx = prev.findIndex((s: any) => ((s as any)._optimistic || String(s._id || s.id).startsWith('temp-')) && String(s.name ?? '').trim() === realName);
        if (optIdx !== -1) {
          const copy = [...prev];
          copy[optIdx] = normalized;
          return copy;
        }
        return [...prev.filter((s: any) => normalizeId(s._id || s.id) !== normalizeId(sid)), normalized];
      });
    };
    const onTableSectionUpdated = (section: any) => {
      if (!section || !(section._id || section.id)) return;
      const sid = section._id || section.id;
      const normalized = { ...section, id: sid, _id: sid } as any;
      setTableSections(prev => {
        const exists = prev.some((s: any) => normalizeId(s._id || s.id) === normalizeId(sid));
        if (exists) return prev.map((s: any) => normalizeId(s._id || s.id) === normalizeId(sid) ? { ...s, ...normalized } : s);
        const optIdx = prev.findIndex((s: any) => ((s as any)._optimistic || String(s._id || s.id).startsWith('temp-')) && String(s.name ?? '').trim() === String(section.name ?? '').trim());
        if (optIdx !== -1) {
          const copy = [...prev];
          copy[optIdx] = normalized;
          return copy;
        }
        return [...prev, normalized];
      });
    };
    const onTableSectionDeleted = (payload: any) => {
      const sid = payload?._id || payload?.id || payload;
      if (!sid) return;
      setTableSections(prev => prev.filter((s: any) => normalizeId(s._id || s.id) !== normalizeId(sid) && normalizeId(s.id) !== normalizeId(sid)));
    };
    const onSessionUpdated = (session: any) => {
      if (!session || !(session._id || session.id)) return;
      const sid = session._id || session.id;
      setSessions(prev => {
        const exists = prev.some((s: any) => normalizeId(s._id) === normalizeId(sid) || normalizeId(s.id) === normalizeId(sid));
        const normalized = { ...session, id: sid, _id: sid };
        if (exists) return prev.map((s: any) => (normalizeId(s._id) === normalizeId(sid) || normalizeId(s.id) === normalizeId(sid)) ? { ...s, ...normalized } : s);
        if (session.status === 'active') return [...prev, normalized];
        return prev;
      });
      // Bills carry their sessions and are the source used by the tables
      // screen to calculate occupancy. Keep that nested data in sync too.
      const sessionBillId = session.bill?._id || session.bill?.id || session.bill;
      setBills(prev => prev.map((bill: any) => {
        const bid = bill._id || bill.id;
        const belongsToBill = sessionBillId && normalizeId(sessionBillId) === normalizeId(bid);
        const sessions = Array.isArray(bill.sessions) ? bill.sessions : [];
        const hasSession = sessions.some((s: any) =>
          normalizeId(s?._id || s?.id || s) === normalizeId(sid)
        );
        if (!belongsToBill && !hasSession) return bill;
        const nextSessions = hasSession
          ? sessions.map((s: any) =>
              normalizeId(s?._id || s?.id || s) === normalizeId(sid) ? session : s)
          : [...sessions, session];
        return { ...bill, sessions: nextSessions };
      }));
      if (session.table) {
        const tid = session.table?._id || session.table?.id || session.table;
        setTables(prev => prev.map((table: any) =>
          normalizeId(table._id || table.id) === normalizeId(tid)
            ? { ...table, status: session.status === 'active' ? 'occupied' : table.status }
            : table
        ));
      }
    };

    // Register colon events (instant)
    socket.on('order:created', onOrderCreated);
    socket.on('order:updated', onOrderUpdated);
    socket.on('order:deleted', onOrderDeleted);
    // طلبات عملاء QR المعلقة — إدراج لحظي + تنبيه للعاملين (ليست للمطبخ)
    socket.on('customer-order-request', (data: any) => {
      try {
        const order = data?.order || data;
        if (!order) return;
        onOrderCreated(order);
        showNotification(t('customerOrders.newRequest') || 'طلب عميل جديد بانتظار المراجعة', 'info');
      } catch {}
    });
    socket.on('bill:updated', onBillUpdated);
    socket.on('bill:created', onBillUpdated);
    socket.on('bill:deleted', (bill: any) => onBillUpdated(bill, 'deleted'));
    socket.on('table:statusChanged', onTableStatusChanged);
    socket.on('table:created', onTableCreated);
    socket.on('table:updated', onTableUpdated);
    socket.on('table:deleted', onTableDeleted);
    // table sections instant
    socket.on('tableSection:created', onTableSectionCreated);
    socket.on('tableSection:updated', onTableSectionUpdated);
    socket.on('tableSection:deleted', onTableSectionDeleted);
    socket.on('tableSections:created', onTableSectionCreated);
    socket.on('tableSections:updated', onTableSectionUpdated);
    socket.on('session:updated', onSessionUpdated);
    socket.on('session:created', onSessionUpdated);
    socket.on('session:ended', onSessionUpdated);

    // Also handle hyphen events instantly (backward compat)
    socket.on('order-update', (data: any) => {
      if (!data) return;
      if (data.type === 'created' && data.order) onOrderCreated(data.order);
      else if (data.type === 'deleted') onOrderDeleted(data.order || data);
      else if (data.order) onOrderUpdated(data.order);
      else if (data._id) onOrderUpdated(data);
    });
    socket.on('bill-update', (data: any) => {
      if (data?.bill) onBillUpdated(data.bill, data.type);
      else if (data?._id) onBillUpdated(data);
    });
    socket.on('table-status-update', onTableStatusChanged);
    socket.on('table-update', (data: any) => {
      if (data?.type === 'created') onTableCreated(data.table || data);
      else if (data?.type === 'updated') onTableUpdated(data.table || data);
      else if (data?.type === 'deleted') onTableDeleted(data.table || data);
      else if (data?.table) onTableUpdated(data.table);
    });
    socket.on('table-section-update', (data: any) => {
      if (!data) return;
      if (data.type === 'created' && data.section) onTableSectionCreated(data.section);
      else if (data.type === 'deleted') onTableSectionDeleted(data.section || data);
      else if (data.section) onTableSectionUpdated(data.section);
      else if (data._id) onTableSectionUpdated(data);
    });
    socket.on('session-update', (data: any) => {
      if (data?.session) onSessionUpdated(data.session);
      else if (data?._id) onSessionUpdated(data);
    });
    // صفوف الإشعارات لحظياً: تحديث القائمة دائماً، والتنبيه فقط لما لا يغطيه
    // نشاط الكيانات (طلب/فاتورة/جلسة لها توست موحد من activity:new) — كالمخزون والنظام.
    socket.on('notification:new', (data: any) => {
      try {
        if (!data) return;
        // إدراج فوري في القائمة بلا انتظار GET — نفس السيرفر يعني الظهور لحظياً.
        try {
          const nid = String((data as any)?._id || (data as any)?.id || '');
          if (nid) {
            setNotifications((prev: any[]) => {
              if (!Array.isArray(prev)) return prev;
              if (prev.some((n: any) => String(n._id || n.id) === nid)) return prev;
              const normalized = {
                ...(data as any),
                _id: (data as any)._id ?? (data as any).id,
                id: (data as any).id ?? (data as any)._id,
                readBy: Array.isArray((data as any).readBy) ? (data as any).readBy : [],
              };
              return [normalized, ...prev].slice(0, 100);
            });
          }
        } catch {}
        // مصالحة خلفية صامتة بعد 1.5 ثانية (استهداف/فلاتر السيرفر)
        setTimeout(() => { try { void forceRefreshNotifications().catch(() => {}); } catch {} }, 1500);
        const category = (data as any)?.category;
        if (category === 'order' || category === 'billing' || category === 'session') return;
        // التنبيهات الذكية مطفأة لهذا المستخدم: بلا توست (القائمة تُخفى من المركز).
        try {
          if ((data as any)?.metadata?.smartAlert && !isSmartAlertsOn(user)) return;
        } catch {}
        // حدث قديم بعد إعادة اتصال: القائمة تتحدث، بلا توست.
        try {
          const created = (data as any)?.createdAt ? new Date((data as any).createdAt).getTime() : 0;
          if (created && Date.now() - created > 60000) return;
        } catch {}
        // الفاعل نفسه: بلا توست.
        try {
          const me = String((user as any)?._id || (user as any)?.id || '');
          const actorId = (data as any)?.metadata?.actor?.userId ? String((data as any).metadata.actor.userId) : '';
          if (actorId && me && actorId === me) return;
        } catch {}
        // كتم النوع (تفضيل المستخدم + كتم الجهاز) — يسري على توستات الصفوف أيضاً (مخزون/نظام).
        try {
          const kindMap: Record<string, string> = { order: 'order', billing: 'bill', session: 'session', table: 'table', inventory: 'inventory', system: 'system' };
          const kk = kindMap[(data as any)?.category] || (data as any)?.category;
          if (!isToastKindEnabled(user, kk)) return;
        } catch {}
        const actor = (data as any)?.metadata?.actor;
        const who = actor?.name ? ` — ${actor.name}${actor.source === 'mobile' ? ' (' + t('toast.common.mobile') + ')' : ''}` : '';
        const text = `${(data as any)?.title || ''}: ${(data as any)?.message || ''}${who}`.trim();
        const ntype = (data as any)?.type;
        const toastType = ntype === 'success' ? 'success' : ntype === 'error' ? 'error' : ntype === 'warning' ? 'warning' : 'info';
        // لا تنبيه مكرر لما خارج نطاق المستخدم المباشر
        const targets: string[] = Array.isArray((data as any)?.targetUsers) ? (data as any).targetUsers.map((u: any) => String(u?._id || u)) : [];
        const me = String((user as any)?._id || (user as any)?.id || '');
        if (targets.length > 0 && me && !targets.includes(me)) return;
        // الأولوية القصوى (نفاد مخزون...) تبقى معلقة حتى الإقفال اليدوي.
        const sticky = (data as any)?.priority === 'urgent';
        showNotification(text, toastType as any, sticky ? { sticky: true } : undefined);
      } catch {}
    });
    // النشاط اللحظي لأي إضافة/تعديل/حذف (طلب/فاتورة/جلسة/طاولة): توست موحد
    // بنفس شكل إشعارات النظام، بلغة المشاهِد، مع السياق العلاقي والفاعل.
    // حارس تكرار: نفس البصمة خلال 3 ثوانٍ (بث مزدوج فوري+legacy) تُعرض مرة واحدة.
    socket.on('activity:new', (data: any) => {
      try {
        if (!data || !data.kind) return;
        // silent: تحديث جانبي مدمج في توست أساسي — بلا توست مستقل.
        if ((data as any)?.silent === true) return;
        const d = data as any;
        // 1) حدث قديم (تراكم أثناء انقطاع ثم إعادة اتصال): البيانات تصل والمزامنة تحدث، بلا توست.
        try {
          const at = d.at ? new Date(d.at).getTime() : 0;
          if (at && Date.now() - at > 60000) return;
        } catch {}
        // 2) الفاعل نفسه على جهازه: يعرف ما فعل — بلا توست.
        try {
          const me = String((user as any)?._id || (user as any)?.id || '');
          const actorId = d.actor?.userId ? String(d.actor.userId) : '';
          if (actorId && me && actorId === me) return;
        } catch {}
        // 3) كتم الفئة: تفضيل المستخدم (سيرفر) AND كتم الجهاز.
        try {
          if (!isToastKindEnabled(user, d.kind)) return;
        } catch {}
        // 3ب) منبه المطبخ: طلب جديد/معدّل لدور المطبخ (أو وضع المطبخ المفعّل)
        // = صوت متكرر + توست ثابت، يُسكت بالتأكيد (ضغط) أو تلقائياً (جاهز/ملغي/محذوف/موصّل).
        try {
          const terminal = ['ready', 'cancelled', 'deleted', 'delivered'].includes(String(d.action));
          if (d.kind === 'order' && d.number) {
            const akey = `kitchen:${d.number}`;
            if (terminal) {
              stopKitchenAlarm(akey);
            } else if (d.action === 'created' || d.action === 'updated') {
              let kitchenMode = false;
              try { kitchenMode = isKitchenAlarmOn(user); } catch {}
              if (kitchenMode) {
                const lang2 = (typeof window !== 'undefined' && (window as any)?.i18n?.language) || 'ar';
                const built2 = buildActivityToast(data, t as any, lang2);
                startKitchenAlarm(akey);
                showNotification(`${built2.text} — ${t('notificationCenter.kitchenAlarmAck')}`, 'warning', {
                  sticky: true,
                  onClick: () => {
                    stopKitchenAlarm(akey);
                    try { window.location.href = '/cafe?tab=orders'; } catch {}
                  },
                  onClose: () => { stopKitchenAlarm(akey); },
                });
                // حدّث البصمة حتى لا يظهر التوست العادي فوق المنبه.
                const nowA = Date.now();
                const seenA = lastActivityToastRef.current;
                seenA.key = [d.kind, d.action, d.number ?? '', d.tableNumber ?? '', d.billNumber ?? '', d.deviceName ?? '', d.actor?.name || ''].join('|');
                seenA.at = nowA;
                return;
              }
            }
          }
        } catch {}
        // 4) بصمة 3 ثوانٍ ضد البث المزدوج.
        const key = [d.kind, d.action, d.number ?? '', d.tableNumber ?? '', d.billNumber ?? '', d.deviceName ?? '', d.actor?.name || ''].join('|');
        const now = Date.now();
        const seen = lastActivityToastRef.current;
        if (seen.key === key && now - seen.at < 3000) return;
        seen.key = key;
        seen.at = now;
        const lang = (typeof window !== 'undefined' && (window as any)?.i18n?.language) || 'ar';
        const built = buildActivityToast(data, t as any, lang);
        // 5) تجميع المتتابع: نفس النوع+الإجراء خلال 60 ثانية → (+N) على نفس التوست.
        try {
          const gkey = `${d.kind}|${d.action}`;
          const groups = activityGroupsRef.current;
          const g = groups.get(gkey);
          const onClick = d.kind === 'order'
            ? () => { try { window.location.href = '/cafe?tab=orders'; } catch {} }
            : d.kind === 'bill'
              ? () => { try { window.location.href = '/billing'; } catch {} }
              : undefined;
          if (g && now - g.at < 60000) {
            g.count += 1;
            g.at = now;
            updateNotificationToast(g.toastId, `${built.text} (+${g.count - 1})`);
            return;
          }
          const id = showNotification(built.text, built.toastType, onClick ? { onClick } : undefined);
          groups.set(gkey, { toastId: id, count: 1, at: now });
          if (groups.size > 20) {
            for (const [k, v] of groups) {
              if (now - v.at >= 60000) groups.delete(k);
              if (groups.size <= 20) break;
            }
          }
        } catch {
          showNotification(built.text, built.toastType);
        }
      } catch {}
    });
    // LAN mesh: doc arrives WITH the event — apply instantly, zero refetch.
    // Main collections are already handled by the specific events above;
    // this covers the rest + session deletes (nested cleanup included).
    const LAN_SPECIFIC = new Set(['orders', 'bills', 'tables', 'tablesections']);
    const onLanRemoteChange = (evt: any) => {
      try {
        const { collection, operation, doc, _id } = evt || {};
        if (!collection || typeof collection !== 'string') return;
        const id = getId(doc) || (_id ? String(_id) : '');
        if (!id) return;
        if (operation === 'delete') {
          if (collection === 'sessions') {
            setSessions((prev: any[]) => prev.filter((s: any) => !sameId(s, id)));
            setBills((prev: any[]) => prev.map((b: any) => ({ ...b, sessions: (b.sessions || []).filter((s: any) => !sameId(s == null ? null : (s._id ?? s.id ?? s), id)) })));
            return;
          }
          if (LAN_SPECIFIC.has(collection)) return; // specific delete handler already ran
          const removers: Record<string, (fn: (prev: any[]) => any[]) => void> = {
            devices: setDevices, menuitems: setMenuItems, menucategories: setMenuCategories,
            menusections: setMenuSections, inventoryitems: setInventoryItems,
            warehouseitems: setWarehouseItems, costs: setCosts, users: setUsers,
            notifications: setNotifications,
          };
          const rm = removers[collection];
          if (rm) rm((prev: any[]) => (Array.isArray(prev) ? prev.filter((d: any) => !sameId(d, id)) : prev));
          return;
        }
        if (LAN_SPECIFIC.has(collection)) return; // specific upsert handler already ran
        if (!doc || typeof doc !== 'object') return;
        if (collection === 'settings') {
          setSettings((prev: any) => ({ ...(prev || {}), ...doc }));
          return;
        }
        const updaters: Record<string, (fn: (prev: any[]) => any[]) => void> = {
          devices: setDevices, menuitems: setMenuItems, menucategories: setMenuCategories,
          menusections: setMenuSections, inventoryitems: setInventoryItems,
          warehouseitems: setWarehouseItems, costs: setCosts, users: setUsers,
          notifications: setNotifications,
        };
        const up = updaters[collection];
        if (!up) return;
        up((prev: any[]) => {
          if (!Array.isArray(prev)) return prev;
          const normalized = { ...doc, _id: (doc as any)._id ?? (doc as any).id ?? id, id: (doc as any).id ?? (doc as any)._id ?? id };
          const idx = prev.findIndex((d: any) => sameId(d, id));
          if (idx === -1) return [normalized, ...prev];
          const copy = [...prev];
          copy[idx] = { ...copy[idx], ...normalized };
          return copy;
        });
      } catch {}
    };
    socket.on('lan:remote-change', onLanRemoteChange);

    // fallback polling every 60s if socket disconnected
    const fallbackInterval = setInterval(() => {
      if (!socket.connected) {
        fetchersRef.current.fetchOrders().catch(()=>{});
        fetchersRef.current.fetchBills().catch(()=>{});
        fetchersRef.current.fetchSessions().catch(()=>{});
        fetchersRef.current.fetchTables().catch(()=>{});
      }
    }, 60000);

    socket.on('reconnect', () => {
      // عند إعادة الاتصال — جلب كل شيء
      debouncedFetch('reconnect', () => {
        fetchersRef.current.fetchBills();
        fetchersRef.current.fetchOrders();
        fetchersRef.current.fetchSessions();
        fetchersRef.current.fetchTables();
      });
    });

    return () => {
      clearInterval(fallbackInterval);
      debounceTimersRef.current.forEach(t => clearTimeout(t));
      debounceTimersRef.current.clear();
      socket.off('bill-update'); socket.off('payment-received'); socket.off('partial-payment-received');
      socket.off('order-update'); socket.off('new-order'); socket.off('order-ready');
      socket.off('session-update'); socket.off('table-status-update');
      socket.off('inventory-update'); socket.off('low-stock-alert');
      socket.off('menu-update'); socket.off('cost-update'); socket.off('device-update'); socket.off('notification:new'); socket.off('activity:new'); socket.off('connect'); socket.off('disconnect'); socket.off('connect_error');
      socket.off('table-update'); socket.off('table-section-update'); socket.off('settings-update');
      socket.off('order:created', onOrderCreated); socket.off('order:updated', onOrderUpdated); socket.off('order:deleted', onOrderDeleted);
      socket.off('customer-order-request');
      socket.off('bill:updated', onBillUpdated); socket.off('bill:created', onBillUpdated);
      socket.off('bill:deleted');
      socket.off('table:statusChanged', onTableStatusChanged);
      socket.off('table:created', onTableCreated); socket.off('table:updated', onTableUpdated); socket.off('table:deleted', onTableDeleted);
      socket.off('tableSection:created', onTableSectionCreated); socket.off('tableSection:updated', onTableSectionUpdated); socket.off('tableSection:deleted', onTableSectionDeleted);
      socket.off('tableSections:created', onTableSectionCreated); socket.off('tableSections:updated', onTableSectionUpdated);
      socket.off('session:updated', onSessionUpdated); socket.off('session:created', onSessionUpdated); socket.off('session:ended', onSessionUpdated);
      socket.off('lan:remote-change', onLanRemoteChange);
      socket.off('reconnect');
      socket.disconnect();
      globalSocketRef.current = null;
    };
  }, [user]);

  const getRecentActivity = async (limit?: number): Promise<any[]> => {
    try {
      const response = await api.getRecentActivity(limit);
      return response.success && response.data ? response.data : [];
    } catch (error) {
      return [];
    }
  };

  const getSalesReport = async (filter: Filter, groupBy?: string): Promise<any> => {
    try {
      const response = await api.getSalesReport(filter, groupBy);
      return response.success ? response.data : null;
    } catch (error) {
      console.error('Error getting sales report:', error);
      return null;
    }
  };

  const getSessionsReport = async (filter: Filter, device?: string): Promise<any> => {
    try {
      const response = await api.getSessionsReport(filter, device);
      return response.success ? response.data : null;
    } catch (error) {
      return null;
    }
  };

  const getInventoryReport = async (category?: string): Promise<any> => {
    try {
      const response = await api.getInventoryReport(category);
      return response.success ? response.data : null;
    } catch (error) {
      return null;
    }
  };

  const getFinancialReport = async (filter: Filter): Promise<any> => {
    try {
      const response = await api.getFinancialReport(filter);
      return response.success ? response.data : null;
    } catch (error) {
      return null;
    }
  };

  const getNotifications = async (options?: { category?: string; unreadOnly?: boolean; limit?: number }): Promise<Notification[]> => {
    try {
      const response = await api.getNotifications(options);
      return response.success && response.data ? response.data : [];
    } catch (error) {
      return [];
    }
  };

  const forceRefreshNotifications = async (): Promise<void> => {
    const notifs = await getNotifications();
    setNotifications(notifs);
  };

  const getNotificationStats = async (): Promise<unknown> => {
    try {
      const response = await api.getNotificationStats();
      return response.success ? response.data : null;
    } catch (error) {
      return null;
    }
  };

  const markNotificationAsRead = async (notificationId: string): Promise<boolean> => {
    try {
      const response = await api.markNotificationAsRead(notificationId);
      if (response.success) {
        const notifs = await getNotifications();
        setNotifications(notifs);
      }
      return response.success;
    } catch (error) {
      return false;
    }
  };

  const markAllNotificationsAsRead = async (): Promise<boolean> => {
    try {
      const response = await api.markAllNotificationsAsRead();
      if (response.success) {
        const notifs = await getNotifications();
        setNotifications(notifs);
      }
      return response.success;
    } catch (error) {
      return false;
    }
  };

  const deleteNotification = async (notificationId: string): Promise<boolean> => {
    try {
      const response = await api.deleteNotification(notificationId);
      if (response.success) {
        const notifs = await getNotifications();
        setNotifications(notifs);
      }
      return response.success;
    } catch (error) {
      return false;
    }
  };

  const createNotification = async (notificationData: any): Promise<any> => {
    try {
      const response = await api.createNotification(notificationData);
      if (response.success && response.data) {
        showNotification(t('toast.notification.created'), 'success');
        updateNotificationCount(1);
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.notification.createError'), 'error');
      return null;
    }
  };

  const sendNotificationToRole = async (role: string, notificationData: any): Promise<any> => {
    try {
      const response = await api.sendNotificationToRole(role, notificationData);
      if (response.success && response.data) {
        showNotification(t('toast.notification.sentToRole', { role }), 'success');
        updateNotificationCount(1);
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.notification.sendError'), 'error');
      return null;
    }
  };

  const sendNotificationToPermission = async (permission: string, notificationData: any): Promise<any> => {
    try {
      const response = await api.sendNotificationToPermission(permission, notificationData);
      if (response.success && response.data) {
        showNotification(t('toast.notification.sentToPermission', { permission }), 'success');
        updateNotificationCount(1);
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.notification.sendError'), 'error');
      return null;
    }
  };

  const broadcastNotification = async (notificationData: any): Promise<any> => {
    try {
      const response = await api.broadcastNotification(notificationData);
      if (response.success && response.data) {
        showNotification(t('toast.notification.broadcasted'), 'success');
        updateNotificationCount(1);
        return response.data;
      }
      return null;
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.notification.sendError'), 'error');
      return null;
    }
  };

  const exportReportToExcel = async (reportType: string, filter: Filter) => {
    try {
      const blob = await api.exportReportToExcel(reportType, filter);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${reportType}_report_${new Date().toISOString().split('T')[0]}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      showNotification(t('toast.report.exported'), 'success');
    } catch (error) {
      showNotification(t('toast.report.exportError'), 'error');
    }
  };

  const exportReportToPDF = async (reportType: string, filter: Filter) => {
    try {
      const blob = await api.exportReportToPDF(reportType, filter);
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `تقرير_${reportType}_${new Date().toISOString().split('T')[0]}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      showNotification(t('toast.report.exported'), 'success');
    } catch (error: unknown) {
      const err = error as { message?: string };
      showNotification(err.message || t('toast.report.exportError'), 'error');
    }
  };

  const updateUserProfile = async (profileData: any): Promise<boolean> => {
    try {
      const response = await api.updateUserProfile(profileData);

      if (response.success) {
        if (response.data) {
          setUser(prev => {
            const newUser = prev ? { ...prev, ...response.data } : null;
            return newUser;
          });
        } else {
          setUser(prev => prev ? { ...prev, ...profileData } : null);
        }

        try {
          const userResponse = await api.getMe();
          if (userResponse.success && userResponse.data?.user) {
            setUser(userResponse.data.user);
          }
        } catch (refreshError) {
          console.warn('Failed to refresh user data:', refreshError);
        }

        showNotification(t('toast.profile.updated'), 'success');
        return true;
      } else {
        showNotification(response.message || t('toast.profile.updateError'), 'error');
        return false;
      }
    } catch (error) {
      console.error('Error updating user profile:', error);
      showNotification(t('toast.profile.updateError'), 'error');
      return false;
    }
  };

  const updateMyPrintSettings = async (data: { useCustomPrintSettings?: boolean; printSettings?: Record<string, any> }): Promise<boolean> => {
    try {
      const response = await api.updateMyPrintSettings(data);
      if (response.success) {
        if (response.data) {
          setUser(prev => prev ? {
            ...prev,
            useCustomPrintSettings: response.data.useCustomPrintSettings,
            printSettings: response.data.printSettings,
          } : null);
        }
        return true;
      } else {
        showNotification(response.message || t('toast.settings.printSaveError'), 'error');
        return false;
      }
    } catch (error) {
      showNotification(t('toast.settings.printSaveError'), 'error');
      return false;
    }
  };

  const changePassword = async (passwordData: any): Promise<boolean> => {
    try {
      const response = await api.changePassword(passwordData);
      if (response.success) {
        showNotification(t('toast.profile.passwordChanged'), 'success');
        return true;
      } else {
        showNotification(response.message || t('toast.profile.passwordError'), 'error');
        return false;
      }
    } catch (error) {
      showNotification(t('toast.profile.passwordError'), 'error');
      return false;
    }
  };

  const updateNotificationSettings = async (settingsData: any): Promise<boolean> => {
    try {
      safeSetJSON('notificationSettings', settingsData);

      const response = await api.updateNotificationSettings(settingsData);
      if (response.success) {
        showNotification(t('toast.settings.notificationsSaved'), 'success');
        return true;
      } else {
        showNotification(response.message || t('toast.settings.notificationsSaveError'), 'error');
        return false;
      }
    } catch (error) {
      showNotification(t('toast.settings.notificationsSavedLocal'), 'warning');
      return true;
    }
  };

  const updateGeneralSettings = async (settingsData: any): Promise<boolean> => {
    try {
      const response = await api.updateGeneralSettings(settingsData);
      if (response.success) {
        showNotification(t('toast.settings.generalSaved'), 'success');
        return true;
      } else {
        showNotification(response.message || t('toast.settings.generalSaveError'), 'error');
        return false;
      }
    } catch (error) {
      showNotification(t('toast.settings.generalSaveError'), 'error');
      return false;
    }
  };

  const getNotificationSettings = async (): Promise<any> => {
    try {
      const response = await api.getNotificationSettings();
      if (response.success) {
        return response.data;
      } else {
        return {
          sessionNotifications: true,
          orderNotifications: true,
          inventoryNotifications: true,
          billingNotifications: true,
          soundEnabled: true,
          emailNotifications: false,
          showNotificationCount: true,
          autoMarkAsRead: false,
        };
      }
    } catch (error) {
      return {
        sessionNotifications: true,
        orderNotifications: true,
        inventoryNotifications: true,
        billingNotifications: true,
        soundEnabled: true,
        emailNotifications: false,
        showNotificationCount: true,
        autoMarkAsRead: false,
      };
    }
  };

  const getGeneralSettings = async (): Promise<any> => {
    try {
      const response = await api.getGeneralSettings();
      if (response.success) {
        return response.data;
      } else {
        return {
          theme: 'light',
          language: 'ar',
          timezone: 'Africa/Cairo',
          currency: 'EGP',
        };
      }
    } catch (error) {
      return {
        theme: 'light',
        language: 'ar',
        timezone: 'Africa/Cairo',
        currency: 'EGP',
      };
    }
  };

  const getOrganization = async (): Promise<any> => {
    try {
      const response = await api.getOrganization();

      if (response.success) {
        return response.data;
      } else {
        console.warn('Failed to fetch organization:', response.message);
        showNotification(response.message || t('toast.organization.fetchError'), 'error');
        return null;
      }
    } catch (error) {
      console.error('Error fetching organization:', error);
      showNotification(t('toast.organization.fetchError'), 'error');
      return null;
    }
  };

  const updateOrganization = async (organizationData: any): Promise<boolean> => {
    try {
      const response = await api.updateOrganization(organizationData);
      if (response.success) {
        showNotification(t('toast.organization.updated'), 'success');
        return true;
      } else {
        showNotification(response.message || t('toast.organization.updateError'), 'error');
        return false;
      }
    } catch (error) {
      showNotification(t('toast.organization.updateError'), 'error');
      return false;
    }
  };

  const updateOrganizationPermissions = async (permissions: any): Promise<boolean> => {
    try {
      const response = await api.updateOrganizationPermissions(permissions);
      if (response.success) {
        showNotification(t('toast.organization.permissionsUpdated'), 'success');
        return true;
      } else {
        showNotification(response.message || t('toast.organization.permissionsError'), 'error');
        return false;
      }
    } catch (error) {
      showNotification(t('toast.organization.permissionsError'), 'error');
      return false;
    }
  };

  const canEditOrganization = async (): Promise<any> => {
    try {
      const response = await api.canEditOrganization();

      if (response.success) {
        return response.data;
      } else {
        return {
          canEdit: false,
          isOwner: false,
          isAuthorizedAdmin: false,
          allowManagersToEditOrganization: false,
          authorizedManagers: []
        };
      }
    } catch (error) {
      return {
        canEdit: false,
        isOwner: false,
        isAuthorizedAdmin: false,
        allowManagersToEditOrganization: false,
        authorizedManagers: []
      };
    }
  };

  const getAvailableManagers = async (): Promise<any> => {
    try {
      const response = await api.getAvailableManagers();
      if (response.success) {
        return response.data;
      } else {
        showNotification(response.message || t('toast.organization.managersFetchError'), 'error');
        return [];
      }
    } catch (error) {
      showNotification(t('toast.organization.managersFetchError'), 'error');
      return [];
    }
  };

  const getReportSettings = async (): Promise<any> => {
    try {
      const response = await api.getReportSettings();
      if (response.success) {
        return response.data;
      } else {
        showNotification(response.message || t('toast.report.settingsFetchError'), 'error');
        return null;
      }
    } catch (error) {
      showNotification(t('toast.report.settingsFetchError'), 'error');
      return null;
    }
  };

  const updateReportSettings = async (reportSettings: any): Promise<boolean> => {
    try {
      const response = await api.updateReportSettings(reportSettings);
      if (response.success) {
        showNotification(t('toast.report.settingsUpdated'), 'success');
        return true;
      } else {
        showNotification(response.message || t('toast.report.settingsUpdateError'), 'error');
        return false;
      }
    } catch (error) {
      showNotification(t('toast.report.settingsUpdateError'), 'error');
      return false;
    }
  };

  const canManageReports = async (): Promise<any> => {
    try {
      const response: any = await api.canManageReports();
      if (response.success) return response.data ?? response;
      else return { canManage: false, isOwner: false };
    } catch (error) {
      return { canManage: false, isOwner: false };
    }
  };

  const sendReportNow = async (): Promise<boolean> => {
    try {
      const response = await api.sendReportNow();
      if (response.success) {
        showNotification(response.message || t('toast.report.sent'), 'success');
        return true;
      } else {
        showNotification(response.message || t('toast.report.sendError'), 'error');
        return false;
      }
    } catch (error) {
      showNotification(t('toast.report.sendError'), 'error');
      return false;
    }
  };

  const getReportDeliveryStatus = async (): Promise<any> => {
    try {
      const response = await api.getReportDeliveryStatus();
      return response.success ? response.data : null;
    } catch (error) {
      return null;
    }
  };

  const retryReportDelivery = async (id: string): Promise<any> => {
    try {
      const response = await api.retryReportDelivery(id);
      if (response.success) {
        const status = response.data?.status;
        showNotification(
          response.message || t('toast.report.sent'),
          status === 'sent' ? 'success' : status === 'pending' || status === 'partial' ? 'info' : 'error'
        );
      } else {
        showNotification(response.message || t('toast.report.sendError'), 'error');
      }
      return response;
    } catch (error) {
      showNotification(t('toast.report.sendError'), 'error');
      return null;
    }
  };

  const canManagePayroll = async (): Promise<any> => {    try {
      const response: any = await api.canManagePayroll();
      if (response.success) return response.data ?? response;
      else return { canManage: false, isOwner: false };
    } catch (error) {
      return { canManage: false, isOwner: false };
    }
  };

  const updatePayrollPermissions = async (permissions: any): Promise<boolean> => {
    try {
      const response = await api.updatePayrollPermissions(permissions);
      if (response.success) {
        showNotification(response.message || t('toast.payroll.permissionsUpdated'), 'success');
        return true;
      } else {
        showNotification(response.message || t('toast.payroll.permissionsError'), 'error');
        return false;
      }
    } catch (error) {
      showNotification(t('toast.payroll.permissionsError'), 'error');
      return false;
    }
  };

  const value: DataContextType = {
    sessions,
    orders,
    inventory,
    bills,
    costs,
    devices,
    menuItems,
    menuSections,
    menuCategories,
    tableSections,
    tables,
    settings,
    inventoryItems,
    warehouseItems,
    users,
    notifications,

    fetchSessions,
    fetchOrders,
    fetchInventory,
    fetchBills,
    fetchCosts,
    fetchMenuItems,
    fetchAvailableMenuItems,
    fetchMenuSections,
    fetchMenuCategories,
    fetchDevices,
    fetchInventoryItems,
    fetchUsers,
    fetchSettings,
    fetchWarehouseItems,
    fetchDashboardData,
    setBills,
    setOrders,
    setTables,
    setTableSections,
    refreshSingleBill,

    refreshData,
    forceRefreshData,

    createSession,
    updateSession,
    endSession,
    createOrder,
    updateOrder,
    deleteOrder,
    createInventoryItem,
    updateInventoryItem,
    updateStock,
    createWarehouseItem,
    updateWarehouseItem,
    updateWarehouseStock,
    transferToInventory,
    returnToWarehouse,
    createBill,
    updateBill,
    addPayment,
    cancelBill,
    getBillItems,
    addPartialPayment,
    createCost,
    updateCost,
    deleteCost,
    createDevice,
    updateDevice,
    updateDeviceStatus,
    deleteDevice,
    getDeviceStats,
    createMenuItem,
    updateMenuItem,
    deleteMenuItem,
    mergeMenuItems,
    getMenuItemsByCategory,
    getPopularMenuItems,
    getMenuStats,
    createMenuSection,
    updateMenuSection,
    deleteMenuSection,
    createMenuCategory,
    updateMenuCategory,
    deleteMenuCategory,
    fetchTableSections,
    createTableSection,
    updateTableSection,
    deleteTableSection,
    fetchTables,
    getTableStatus,
    createTable,
    updateTable,
    deleteTable,
    createUser,
    updateUser,
    deleteUser,

    showNotification,
    updateOrderItemPrepared,
    updateOrderStatus,
    deliverItem,
    deliverOrderSection,
    cancelOrder,
    createSessionWithExistingBill,
    changeSessionTable,
    linkSessionToTable,
    unlinkTableFromSession,
    updateSessionTimes,
    updateSessionStartTime,
    updateControllersPeriodTime,
    updateSessionCost,
    addPartialPaymentAggregated,
    payForItems,
    paySessionPartial,
    updateBillAggregatedItems,
    deleteBill,
    getRecentActivity,
    getSalesReport,
    getSessionsReport,
    getInventoryReport,
    getFinancialReport,
    getNotifications,
    getNotificationStats,
    markNotificationAsRead,
    markAllNotificationsAsRead,
    deleteNotification,
    createNotification,
    sendNotificationToRole,
    sendNotificationToPermission,
    broadcastNotification,
    forceRefreshNotifications,
    exportReportToExcel,
    exportReportToPDF,
    updateUserProfile,
    updateMyPrintSettings,
    changePassword,
    updateNotificationSettings,
    updateGeneralSettings,
    getNotificationSettings,
    getGeneralSettings,
    getOrganization,
    updateOrganization,
    updateOrganizationPermissions,
    canEditOrganization,
    getAvailableManagers,
    getReportSettings,
    updateReportSettings,
    canManageReports,
    sendReportNow,
    getReportDeliveryStatus,
    retryReportDelivery,
    canManagePayroll,
    updatePayrollPermissions,
  };

  return (
    <DataContext.Provider value={value}>
      {children}
    </DataContext.Provider>
  );
};

export const useData = () => {
  const context = useContext(DataContext);
  if (context === undefined) {
    throw new Error('useData must be used within a DataProvider');
  }
  return context;
};

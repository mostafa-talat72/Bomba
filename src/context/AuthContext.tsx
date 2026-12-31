import React, { createContext, useContext, useState, useEffect, ReactNode, useRef } from 'react';
import api, { User } from '../services/api';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import { getDataActionsRef } from './dataActionsRef';
import { safeGet, safeRemove, safeSet } from '../utils/safeStorage';

interface NotificationType {
  message: string;
  type: 'success' | 'error' | 'warning' | 'info';
}

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isLoggingOut: boolean;
  error: string | null;
  notification: NotificationType | null;
  subscriptionStatus: 'active' | 'expired' | 'pending' | 'loading';

  setUser: React.Dispatch<React.SetStateAction<User | null>>;
  setIsAuthenticated: React.Dispatch<React.SetStateAction<boolean>>;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  setNotification: React.Dispatch<React.SetStateAction<NotificationType | null>>;
  setIsLoggingOut: React.Dispatch<React.SetStateAction<boolean>>;
  setSubscriptionStatus: React.Dispatch<React.SetStateAction<'active' | 'expired' | 'pending' | 'loading'>>;

  login: (email: string, password: string) => Promise<{ success: boolean; message?: string }>;
  logout: () => void;
  forceLogout: () => void; // تسجيل خروج فوري بدون تحقق من الطاولات
  resendVerification: (email: string) => Promise<{ success: boolean; message?: string }>;
  forgotPassword: (email: string) => Promise<{ success: boolean; message?: string }>;
  resetPassword: (token: string, password: string) => Promise<{ success: boolean; message?: string }>;

  hasPermission: (permission: string) => boolean;
  canDeleteUsers: () => boolean;
  canManageUsers: () => boolean;
  canEditUser: (targetUser: User) => boolean;
  canDeleteUser: (targetUser: User) => boolean;

  showNotification: (message: string, type?: 'success' | 'error' | 'warning' | 'info', opts?: { onClick?: () => void; sticky?: boolean; onClose?: () => void }) => React.ReactText;
  updateNotificationToast: (id: React.ReactText, message: string) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const getInitialLoadingState = () => {
    const currentPath = window.location.pathname;
    const isBillView = /^\/bill\/[a-fA-F0-9]{24}$/.test(currentPath);
    const isPublicPage = currentPath === '/login' || currentPath === '/register' ||
                        currentPath.startsWith('/verify-email') ||
                        currentPath.startsWith('/reset-password') ||
                        currentPath.startsWith('/email-actions') ||
                        currentPath === '/menu-view' ||
                        isBillView;
    return !isPublicPage;
  };

  const [user, setUser] = useState<User | null>(null);
  // Keep process-wide cache in sync for non-React utils (per-user print overrides)
  useEffect(() => {
    import('../utils/currentUser').then((m) => m.setCurrentUserCache(user)).catch(() => {});
  }, [user]);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoading, setIsLoading] = useState(getInitialLoadingState());
  const [error, setError] = useState<string | null>(null);
  const [notification, setNotification] = useState<NotificationType | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [subscriptionStatus, setSubscriptionStatus] = useState<'active' | 'expired' | 'pending' | 'loading'>('loading');

  const firstLoginRef = useRef(true);

  const showNotification = (
    message: string,
    type: 'success' | 'error' | 'warning' | 'info' = 'info',
    opts?: { onClick?: () => void; sticky?: boolean; onClose?: () => void; actionLabel?: string; durationMs?: number }
  ): React.ReactText => {
    const content = opts?.onClick ? (
      opts.actionLabel ? (
        <div className="flex items-center gap-3">
          <span>{message}</span>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); opts.onClick?.(); }}
            className="font-extrabold underline underline-offset-2 whitespace-nowrap"
          >
            {opts.actionLabel}
          </button>
        </div>
      ) : (
        <div onClick={opts.onClick} style={{ cursor: 'pointer' }}>
          {message}
        </div>
      )
    ) : (
      message
    );
    const options = {
      // الحرج يبقى معلقاً حتى يقفله المستخدم يدوياً (نفاد مخزون/فشل نسخ...).
      autoClose: (opts?.durationMs ?? (opts?.sticky ? false : 3500)) as number | false,
      hideProgressBar: false,
      closeOnClick: true,
      pauseOnHover: true,
      draggable: true,
      rtl: true,
      // إيقاف أي صوت/منبه مرتبط عند إقفال التوست (زر X).
      onClose: opts?.onClose,
    };
    switch (type) {
      case 'success': return toast.success(content, options);
      case 'error': return toast.error(content, options);
      case 'warning': return toast.warning(content, options);
      case 'info':
      default: return toast.info(content, options);
    }
  };

  const updateNotificationToast = (id: React.ReactText, message: string): void => {
    try {
      if (toast.isActive(id)) toast.update(id, { render: message });
    } catch {}
  };

  const shouldBlockExit = (): boolean => {
    try {
      return sessionStorage.getItem('bombaExitGuard') === 'true';
    } catch {
      return false;
    }
  };

  const logout = (): void => {
    try {
      sessionStorage.setItem('bombaLogoutInProgress', 'true');
    } catch {
      // Continue logout if session storage is unavailable.
    }

    if (shouldBlockExit()) {
      // Handled in-app by Layout (occupied-tables warning modal) — never a
      // browser confirm. If no listener is mounted, proceed without blocking.
      try {
        window.dispatchEvent(new CustomEvent('bomba:confirm-logout'));
      } catch {
        // Ignore unavailable event system.
      }
      try {
        sessionStorage.removeItem('bombaLogoutInProgress');
      } catch {
        // Ignore unavailable session storage.
      }
      setIsLoggingOut(false);
      return;
    }

    setIsLoggingOut(true);

    const token = safeGet('token');
    if (token) {
      try { api.logout(); } catch {}
    }

    safeRemove('token');
    safeRemove('refreshToken');
    api.clearToken();
    try {
      sessionStorage.removeItem('bombaExitGuard');
    } catch {
      // Ignore unavailable session storage during logout.
    }

    setUser(null);
    setIsAuthenticated(false);

    // Clear all data state via ref (DataProvider populates this ref)
    const actions = getDataActionsRef();
    if (actions) {
      actions.setSessions([]);
      actions.setOrders([]);
      actions.setInventory([]);
      actions.setBills([]);
      actions.setCosts([]);
      actions.setDevices([]);
      actions.setMenuItems([]);
      actions.setInventoryItems([]);
      actions.setUsers([]);
      actions.setNotifications([]);
      actions.setSettings(null);
      actions.setError(null);
      actions.setNotification(null);
    }

    navigate('/login', { replace: true });
    showNotification(t('auth.logoutSuccess'), 'info');

    setIsLoggingOut(false);
  };

  // دالة الخروج الفوري (بدون تحقق من الطاولات)
  const forceLogout = (): void => {
    logout();
  };

  useEffect(() => {
    const checkToken = () => {
      const token = safeGet('token');
      const path = window.location.pathname;
      const isVerifyEmail = path.startsWith('/verify-email');
      const isBillView = /^\/bill\/[a-fA-F0-9]{24}$/.test(path);
      const isResetPassword = path.startsWith('/reset-password');
      const isRegister = path === '/register';
      const isEmailActions = path.startsWith('/email-actions');
      const isMenuView = path === '/menu-view';
      const isLogin = path === '/login';

      if (isLogin) {
        try {
          sessionStorage.removeItem('bombaLogoutInProgress');
        } catch {
          // Ignore unavailable session storage.
        }
        return;
      }

      if (!token && !isVerifyEmail && !isBillView && !isResetPassword && !isRegister && !isEmailActions && !isMenuView) {
        setUser(null);
        setIsAuthenticated(false);
        const actions = getDataActionsRef();
        if (actions) actions.clearAllData();
        navigate('/login', { replace: true });
      }
    };

    const initialDelay = setTimeout(checkToken, 2000);
    const interval = setInterval(checkToken, 3000);

    return () => {
      clearTimeout(initialDelay);
      clearInterval(interval);
    };
  }, [navigate]);

  useEffect(() => {
    const currentPath = window.location.pathname;
    const isBillView = /^\/bill\/[a-fA-F0-9]{24}$/.test(currentPath);

    const checkAuth = async () => {
      // شبكة أمان مطلقة: مهما حدث (تعليق الجسر الأصلي/الشبكة) لا تبقى شاشة التحميل للأبد
      const killer = setTimeout(() => {
        try {
          setIsLoading(false);
        } catch {}
      }, 20000);
      try {
        const token = safeGet('token');
        if (token) {
          // مهلة صريحة: fetch بلا timeout قد يعلق للأبد في WebView (خاصة أول تشغيل)
          const timeoutMs = 12000;
          let timer: any = null;
          const timeoutP = new Promise((_, reject) => {
            timer = setTimeout(() => reject({ __authTimeout: true }), timeoutMs);
          });
          let response: any;
          try {
            response = await Promise.race([api.getMe(), timeoutP]);
          } finally {
            try {
              clearTimeout(timer);
            } catch {}
          }

          if (response.success && response.data?.user) {
            setUser(response.data.user);
            setIsAuthenticated(true);
          } else if (!response.success) {
            safeRemove('token');
            safeRemove('refreshToken');
            api.clearToken();
            setUser(null);
            setIsAuthenticated(false);

            const currentPath = window.location.pathname;
            const isBillView = /^\/bill\/[a-fA-F0-9]{24}$/.test(currentPath);

            if (!isBillView && currentPath !== '/menu-view') {
              if (response.message?.includes('صلاحية الجلسة') || response.message?.includes('session')) {
                showNotification(t('auth.sessionExpired'), 'error');
              }
              navigate('/login', { replace: true });
            }
          }
        } else {
          setUser(null);
          setIsAuthenticated(false);
        }
      } catch (error: any) {
        // المهلة ≠ جلسة فاسدة: لا نمسح التوكن، فقط نحرر الشاشة ونوجه للدخول (إعادة المحاولة لاحقًا)
        const isTimeout = !!(error && (error as any).__authTimeout);
        if (!isTimeout) {
          safeRemove('token');
          safeRemove('refreshToken');
          api.clearToken();
        }
        setUser(null);
        setIsAuthenticated(false);

        const currentPath = window.location.pathname;
        const isBillView = /^\/bill\/[a-fA-F0-9]{24}$/.test(currentPath);

        if (!isBillView && currentPath !== '/menu-view') {
          if (!isTimeout) showNotification(t('auth.sessionExpired'), 'error');
          navigate('/login', { replace: true });
        }
      } finally {
        try {
          clearTimeout(killer);
        } catch {}
        setIsLoading(false);
      }
    };

    if (!isBillView) {
      checkAuth();
    } else {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated || isLoggingOut) return;

    const fetchSubscription = async () => {
      try {
        setSubscriptionStatus('loading');
        const token = safeGet('token');
        const res = await fetch(`${(await import('../utils/apiBase')).API_BASE_URL}/api/billing/subscription/status`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {}
        });

        if (!res.ok) {
          console.error('Subscription status error:', res.status);
          setSubscriptionStatus('expired');
          return;
        }

        const data = await res.json();
        if (data.status === 'active') {
          setSubscriptionStatus('active');
        } else {
          setSubscriptionStatus('expired');
        }
      } catch (error) {
        console.error('Error fetching subscription:', error);
        if (!isAuthenticated || isLoggingOut) return;
        setSubscriptionStatus('expired');
      }
    };
    fetchSubscription();
  }, [isAuthenticated, isLoggingOut]);

  useEffect(() => {
    if (subscriptionStatus === 'expired' && isAuthenticated && !isLoggingOut) {
      const currentPath = window.location.pathname;
      if (currentPath !== '/subscription' && currentPath !== '/login' && currentPath !== '/register') {
        navigate('/subscription', { replace: true });
      }
    }
  }, [subscriptionStatus, navigate, isAuthenticated, isLoggingOut]);

  // تفضيلات الإشعارات قد تتغير من جهاز/جلسة أخرى — حدّث نسخة المستخدم تلقائياً
  // (عند التركيز + كل 5 دقائق). تُدمج فقط عند الاختلاف الفعلي حتى لا يعاد الاشتراك عبثاً.
  useEffect(() => {
    if (!isAuthenticated || isLoggingOut) return;
    let cancelled = false;
    const refreshPrefs = async () => {
      try {
        const r: any = await (api as any).getMyNotificationSettings?.();
        if (cancelled || !r?.success || !r.data) return;
        setUser((prev: any) => {
          try {
            const cur = prev?.preferences?.notifications;
            if (JSON.stringify(cur || null) === JSON.stringify(r.data)) return prev;
            if (!prev) return prev;
            return { ...prev, preferences: { ...(prev.preferences || {}), notifications: r.data } };
          } catch {
            return prev;
          }
        });
      } catch {}
    };
    refreshPrefs();
    const onFocus = () => { refreshPrefs(); };
    window.addEventListener('focus', onFocus);
    const timer = setInterval(refreshPrefs, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      clearInterval(timer);
    };
  }, [isAuthenticated, isLoggingOut]);

  const login = async (email: string, password: string): Promise<{ success: boolean; message?: string }> => {
    try {
      const response = await api.login(email, password);
      const loginUser = response.data?.user;
      const token = response.data?.token;
      if (response.success && loginUser && token) {
        safeSet('token', token);
        api.setToken(token);
        setUser(loginUser);
        setIsAuthenticated(true);
        if (firstLoginRef.current) {
          showNotification(t('auth.welcome', { name: loginUser.name }), 'success');
          firstLoginRef.current = false;
        }

        // لغة — في الخلفية بلا حجب
        api.getGeneralSettings().then(async (settingsRes) => {
          if (settingsRes.success && settingsRes.data?.language && window.i18n) {
            const lang = settingsRes.data.language;
            safeSet('language', lang);
            await window.i18n.changeLanguage(lang);
            const rtlLanguages = ['ar', 'he', 'fa', 'ur', 'ps', 'yi', 'sd', 'ug', 'dv', 'ku'];
            const isRTL = rtlLanguages.includes(lang);
            document.documentElement.dir = isRTL ? 'rtl' : 'ltr';
            document.body.dir = isRTL ? 'rtl' : 'ltr';
            document.documentElement.lang = lang;
          }
        }).catch(async () => {
          const savedLanguage = safeGet('language') || 'ar';
          if (window.i18n) await window.i18n.changeLanguage(savedLanguage);
        });

        // طابعة — في الخلفية (المسار الصحيح /print/auto-detect بدون /api مكرر)
        api.post('/print/auto-detect', { deviceId: 'default' }).then((printerRes: any) => {
          if (printerRes.data?.success && printerRes.data?.printer) {
            showNotification(t('toast.printer.autoDetected', { name: printerRes.data.printer.name || printerRes.data.printer.path }), 'success');
          } else if (printerRes.data?.printers && printerRes.data.printers.length > 1) {
            showNotification(t('toast.printer.multipleFound', { count: printerRes.data.printers.length }), 'info');
          }
        }).catch((printerError) => { console.error('Auto-detect printer error:', printerError); });

        return { success: true };
      } else {
        const errorMessage = response.message || 'فشل تسجيل الدخول';
        setError(errorMessage);
        showNotification(errorMessage, 'error');
        return { success: false, message: errorMessage };
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'حدث خطأ أثناء تسجيل الدخول';
      setError(errorMessage);
      showNotification(errorMessage, 'error');
      return { success: false, message: errorMessage };
    }
  };

  const resendVerification = async (email: string): Promise<{ success: boolean; message?: string }> => {
    try {
      const response = await api.resendVerification(email);
      return { success: response.success, message: response.message };
    } catch (error: unknown) {
      const err = error as { message?: string };
      return { success: false, message: err.message || 'فشل في إعادة إرسال رابط التفعيل' };
    }
  };

  const forgotPassword = async (email: string): Promise<{ success: boolean; message?: string }> => {
    try {
      const response = await api.forgotPassword(email);
      return { success: response.success, message: response.message };
    } catch (error: unknown) {
      const err = error as { message?: string };
      return { success: false, message: err.message || 'فشل في طلب إعادة تعيين كلمة المرور' };
    }
  };

  const resetPassword = async (token: string, password: string): Promise<{ success: boolean; message?: string }> => {
    try {
      const response = await api.resetPassword(token, password);
      return { success: response.success, message: response.message };
    } catch (error: unknown) {
      const err = error as { message?: string };
      return { success: false, message: err.message || 'فشل في إعادة تعيين كلمة المرور' };
    }
  };

  const hasPermission = (permission: string): boolean => {
    if (!user) return false;
    return user.role === 'admin' || user.permissions?.includes('all') || user.permissions?.includes(permission) || false;
  };

  const canDeleteUsers = (): boolean => {
    if (!user) return false;
    return user.role === 'admin' || hasPermission('users') || hasPermission('all');
  };

  const canManageUsers = (): boolean => {
    if (!user) return false;
    return hasPermission('users') || hasPermission('all');
  };

  const canEditUser = (targetUser: User): boolean => {
    if (!user) return false;

    const hasBasicPermission = user.role === 'admin' || hasPermission('users') || hasPermission('all');
    if (!hasBasicPermission) return false;

    if (targetUser.role === 'admin') {
      const currentUserId = (user._id || user.id)?.toString();
      const targetUserId = (targetUser._id || targetUser.id)?.toString();
      const org = user.organization as any;
      const ownerId = (org && typeof org === 'object' ? org.owner : undefined)?.toString();

      const isOwner = user.role === 'owner' || !!(ownerId && currentUserId === ownerId);
      const isEditingSelf = currentUserId === targetUserId;
      return isOwner || isEditingSelf;
    }

    return true;
  };

  const canDeleteUser = (targetUser: User): boolean => {
    if (!user) return false;

    const hasBasicPermission = user.role === 'admin' || hasPermission('users') || hasPermission('all');
    if (!hasBasicPermission) return false;

    const currentUserId = (user._id || user.id)?.toString();
    const targetUserId = (targetUser._id || targetUser.id)?.toString();

    if (currentUserId === targetUserId) return false;

    if (targetUser.role === 'admin') {
      const org = user.organization as any;
      const ownerId = (org && typeof org === 'object' ? org.owner : undefined)?.toString();

      const isOwner = user.role === 'owner' || !!(ownerId && currentUserId === ownerId);
      return isOwner;
    }

    return true;
  };

  const value: AuthContextType = {
    user,
    isAuthenticated,
    isLoading,
    isLoggingOut,
    error,
    notification,
    subscriptionStatus,

    setUser,
    setIsAuthenticated,
    setError,
    setNotification,
    setIsLoggingOut,
    setSubscriptionStatus,

    login,
    logout,
    forceLogout,
    resendVerification,
    forgotPassword,
    resetPassword,

    hasPermission,
    canDeleteUsers,
    canManageUsers,
    canEditUser,
    canDeleteUser,

    showNotification,
    updateNotificationToast,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'react-toastify';
import { isDesktopApp } from '../utils/apiBase';

/** عتبة التبويبات الكثيرة — بلا حد أقصى (قرار المستخدم)؛ فوقها تنبيه احترافي فقط */
export const TABS_WARN_AT = 7;

export interface DeskTab {
  id: number;
  path: string;
}

/** مسارات لا تُفتح في تبويبات (عامة/خارج الهيكل) */
const NON_TAB_PREFIXES = [
  '/login', '/register', '/verify-email', '/reset-password',
  '/email-actions', '/menu-view', '/bill/',
];

export const normalizeTabPath = (p?: string | null): string => {
  let s = String(p || '').split('?')[0].split('#')[0].trim();
  if (!s.startsWith('/')) s = '/' + s;
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s || '/';
};

export const isTabablePath = (p?: string | null): boolean => {
  const n = normalizeTabPath(p);
  if (n === '/') return false;
  return !NON_TAB_PREFIXES.some((pre) => n === pre || n.startsWith(pre));
};

// ── تتبع النوافذ المنبثقة لتحديث عنوان تبويبة الصفحة النشطة ─────────────
let activeTabIdRef: number | null = null;
interface TrackedModalWindow {
  id: string;
  ownerTabId: number;
  title: string;
  element: HTMLElement;
}

const modalWindows = new Map<string, TrackedModalWindow>();
const modalListeners = new Set<() => void>();
let nextModalWindowId = 0;
const emitWindowChanges = () => {
  modalListeners.forEach((listener) => {
    try {
      listener();
    } catch (error) {
      console.error('Failed to update desktop tab title:', error);
    }
  });
};

const WINDOW_ROOT_SEL = '.modal-backdrop, .ant-modal-wrap, .fixed.inset-0[class*="bg-black"], .fixed.inset-0[class*="bg-slate-950"], [role="dialog"]';

const getWindowTitle = (element: HTMLElement): string => {
  const explicitTitle = element.getAttribute('data-window-title')?.trim();
  if (explicitTitle) return explicitTitle;

  const titleElement = element.querySelector<HTMLElement>(
    '.ant-modal-title, .ant-modal-confirm-title, [data-window-title], h1, h2, h3, h4, h5, h6, [role="heading"]'
  );
  const labelledBy = element.getAttribute('aria-labelledby')
    ?.split(/\s+/)
    .map((id) => document.getElementById(id)?.innerText)
    .filter(Boolean)
    .join(' ');
  return (
    titleElement?.innerText?.replace(/\s+/g, ' ').trim() ||
    labelledBy?.replace(/\s+/g, ' ').trim() ||
    element.getAttribute('aria-label')?.trim() ||
    element.getAttribute('title')?.trim() ||
    ''
  );
};

const collectWindowRoots = (node: Element): HTMLElement[] => {
  const roots: HTMLElement[] = [];
  if (node instanceof HTMLElement && node.matches(WINDOW_ROOT_SEL)) roots.push(node);
  node.querySelectorAll<HTMLElement>(WINDOW_ROOT_SEL).forEach((root) => roots.push(root));

  const portals = [
    ...(node instanceof HTMLElement && node.matches('[data-tab-modal]') ? [node] : []),
    ...Array.from(node.querySelectorAll<HTMLElement>('[data-tab-modal]')),
  ];
  portals.forEach((portal) => {
    if (!portal.querySelector(WINDOW_ROOT_SEL)) roots.push(portal);
  });
  return roots;
};

const trackModalWindow = (element: HTMLElement): void => {
  const title = getWindowTitle(element);
  const existingId = element.dataset.windowId;
  if (!title) {
    if (existingId) untrackModalWindow(element);
    return;
  }

  if (existingId) {
    const existing = modalWindows.get(existingId);
    if (!existing || existing.title === title) return;
    modalWindows.set(existingId, { ...existing, title });
    emitWindowChanges();
    return;
  }

  const ownerTabId = activeTabIdRef;
  if (ownerTabId == null) return;
  const id = `window-${++nextModalWindowId}`;
  const entry = { id, ownerTabId, title, element };
  element.dataset.windowId = id;
  element.dataset.ownerTab = String(ownerTabId);
  element.classList.add('tab-window-root');
  modalWindows.set(id, entry);
  emitWindowChanges();
};

const untrackModalWindow = (element: HTMLElement): void => {
  const id = element.dataset.windowId;
  if (!id) return;
  const entry = modalWindows.get(id);
  if (!entry) return;
  modalWindows.delete(id);
  delete element.dataset.windowId;
  delete element.dataset.ownerTab;
  element.classList.remove('tab-window-root', 'tab-modal-hidden');
  emitWindowChanges();
};

export const subscribeModalWindows = (l: () => void): (() => void) => {
  modalListeners.add(l);
  return () => { modalListeners.delete(l); };
};

const getActiveModalTitle = (tabId: number): string | null => {
  const windows = [...modalWindows.values()].filter((window) => window.ownerTabId === tabId);
  return windows.length ? windows[windows.length - 1].title : null;
};

export const getModalCount = (tabId: number): number =>
  [...modalWindows.values()].filter((window) => window.ownerTabId === tabId).length;

/** إخفاء النوافذ التابعة للصفحات غير النشطة مع إبقاء نوافذ الصفحة النشطة كما هي */
export function applyModalVisibility(): void {
  try {
    modalWindows.forEach((window) => {
      window.element.classList.toggle(
        'tab-modal-hidden',
        window.ownerTabId !== activeTabIdRef
      );
    });

    document.body.querySelectorAll<HTMLElement>('.ant-modal-mask').forEach((mask) => {
      const root = mask.closest('.ant-modal-root');
      const modal = root?.querySelector<HTMLElement>('.ant-modal-wrap');
      const id = modal?.dataset.windowId;
      const window = id ? modalWindows.get(id) : null;
      mask.classList.toggle(
        'tab-modal-hidden',
        Boolean(window && window.ownerTabId !== activeTabIdRef)
      );
    });
  } catch (error) {
    console.error('Failed to update desktop window visibility:', error);
  }
}

interface TabsCtx {
  tabsOn: boolean;
  tabs: DeskTab[];
  activeId: number | null;
  activeTab: DeskTab | null;
  openTab: (path: string) => void;
  /** تنقل داخل التبويب النشط — أو انتقال لتبويبها لو مفتوحة فيه */
  navigateInTab: (path: string) => void;
  closeTab: (id: number) => void;
  switchTab: (id: number) => void;
  activeWindowTitle: string | null;
  modalRevision: number;
  /** مزامنة مسار التبويب النشط مع تنقلات الراوتر الداخلية */
  syncPath: (pathname: string) => void;
  saveScroll: (path: string, y: number) => void;
  getScroll: (path: string) => number | undefined;
}

const Ctx = createContext<TabsCtx | null>(null);

export const useTabs = (): TabsCtx => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useTabs must be used inside TabsProvider');
  return v;
};

export const TabsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const tabsOn = isDesktopApp === true;
  const navigate = useNavigate();
  const { t } = useTranslation();
  const idRef = useRef(0);
  const scrollMap = useRef<Record<string, number>>({});

  const initialPath = (() => {
    const p = normalizeTabPath(typeof window !== 'undefined' ? window.location.pathname : '/dashboard');
    return isTabablePath(p) ? p : '/dashboard';
  })();
  const tabsRef = useRef<DeskTab[]>([{ id: 0, path: initialPath }]);
  const [tabs, setTabs] = useState<DeskTab[]>(tabsRef.current);
  const activeRef = useRef<number>(0);
  const [activeId, setActiveId] = useState<number>(0);
  const [modalRevision, setModalRevision] = useState(0);

  const commitTabs = useCallback((next: DeskTab[]) => {
    tabsRef.current = next;
    setTabs(next);
  }, []);

  const activate = useCallback((id: number, path?: string) => {
    activeRef.current = id;
    activeTabIdRef = tabsOn ? id : null;
    setActiveId(id);
    applyModalVisibility();
    if (path) {
      try { navigate(path); } catch {}
    }
  }, [navigate, tabsOn]);

  // التبويب النشط متاح على مستوى الوحدة لنسب المودالات — مع إعادة تطبيق الإخفاء كضمان
  useEffect(() => {
    activeTabIdRef = tabsOn ? activeRef.current : null;
    applyModalVisibility();
  }, [tabsOn, activeId]);
  useEffect(() => {
    activeTabIdRef = tabsOn ? activeRef.current : null;
    return () => {
      activeTabIdRef = null;
      modalWindows.forEach(({ element }) => {
        element.classList.remove('tab-window-root', 'tab-modal-hidden');
        delete element.dataset.windowId;
        delete element.dataset.ownerTab;
      });
      modalWindows.clear();
    };
  }, [tabsOn]);

  // مراقبة نوافذ الصفحات والـ portals ونسبها للتبويب الذي فتحها.
  useEffect(() => {
    if (!tabsOn) return;
    const trackNearest = (node: Element) => {
      const nearest = node.closest<HTMLElement>(WINDOW_ROOT_SEL);
      if (nearest) trackModalWindow(nearest);
      else {
        const portal = node.closest<HTMLElement>('[data-tab-modal]');
        if (portal && !portal.querySelector(WINDOW_ROOT_SEL)) trackModalWindow(portal);
      }
    };
    const trackIn = (node: Element) => {
      collectWindowRoots(node).forEach(trackModalWindow);
      trackNearest(node);
    };
    const untrackIn = (node: Element) => {
      collectWindowRoots(node).forEach(untrackModalWindow);
      if (node instanceof HTMLElement) untrackModalWindow(node);
    };

    collectWindowRoots(document.body).forEach(trackModalWindow);
    applyModalVisibility();
    const obs = new MutationObserver((muts) => {
      muts.forEach((m) => {
        m.addedNodes.forEach((n) => {
          if (!(n instanceof Element)) return;
          trackIn(n);
        });
        m.removedNodes.forEach((n) => {
          if (!(n instanceof Element)) return;
          untrackIn(n);
        });
        if (m.type === 'childList' && m.removedNodes.length > 0 && m.target instanceof Element) {
          trackNearest(m.target);
        }
        if (m.type === 'characterData' || m.type === 'attributes') {
          const target = m.target instanceof Element ? m.target : m.target.parentElement;
          if (target) trackNearest(target);
        }
      });
      applyModalVisibility();
    });
    obs.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'aria-label', 'aria-labelledby', 'data-window-title', 'title'],
    });
    return () => { try { obs.disconnect(); } catch {} };
  }, [tabsOn]);

  useEffect(() => {
    const updateTitle = () => setModalRevision((revision) => revision + 1);
    updateTitle();
    return subscribeModalWindows(updateTitle);
  }, []);

  // وضع الديسكتوب على body لإزاحة النوافذ أسفل شريط التبويبات
  useEffect(() => {
    try { document.body.classList.toggle('desk-tabs-on', tabsOn); } catch {}
    return () => { try { document.body.classList.remove('desk-tabs-on'); } catch {} };
  }, [tabsOn]);

  const openTab = useCallback((rawPath: string) => {
    const path = normalizeTabPath(rawPath);
    if (!tabsOn || !isTabablePath(path)) {
      try { navigate(path); } catch {}
      return;
    }
    const prev = tabsRef.current;
    // بلا حد أقصى — عند تجاوز العتبة تنبيه احترافي (عند العبور ثم كل 5 تبويبات) بلا إزعاج متكرر
    const n = prev.length + 1;
    if (n === TABS_WARN_AT + 1 || (n > TABS_WARN_AT + 1 && (n - TABS_WARN_AT - 1) % 5 === 0)) {
      try {
        toast.info(
          t('tabs.manyTabs', {
            count: n,
            defaultValue: `لديك {{count}} تبويبات مفتوحة — ننصح بإغلاق التبويبات غير المستخدمة للحفاظ على سرعة النظام وسلاسة العمل`,
          })
        );
      } catch {}
    }
    // مسموح بتكرار نفس الصفحة في أكثر من تبويب — لا دمج
    const nt = { id: ++idRef.current, path };
    commitTabs([...prev, nt]);
    activate(nt.id, path);
  }, [tabsOn, navigate, activate, commitTabs, t]);

  const switchTab = useCallback((id: number) => {
    const tb = tabsRef.current.find((x) => x.id === id);
    if (!tb || tb.id === activeRef.current) return;
    activate(tb.id, tb.path);
  }, [activate]);

  /**
   * تنقل من السايدبار: يفتح دائمًا داخل التبويب النشط نفسه —
   * مسموح بتكرار نفس الصفحة في أكثر من تبويب.
   */
  const navigateInTab = useCallback((rawPath: string) => {
    const path = normalizeTabPath(rawPath);
    if (!tabsOn || !isTabablePath(path)) {
      try { navigate(path); } catch {}
      return;
    }
    const prev = tabsRef.current;
    const cur = prev.find((tb) => tb.id === activeRef.current);
    if (cur && cur.path !== path) {
      commitTabs(prev.map((tb) => (tb.id === cur.id ? { ...tb, path } : tb)));
    }
    try { navigate(path); } catch {}
  }, [tabsOn, navigate, activate, commitTabs]);

  const closeTab = useCallback((id: number) => {
    const prev = tabsRef.current;
    if (!prev.some((tb) => tb.id === id)) return;
    const next = prev.filter((tb) => tb.id !== id);
    if (next.length === 0) {
      const nt = { id: ++idRef.current, path: '/dashboard' };
      commitTabs([nt]);
      activate(nt.id, nt.path);
      return;
    }
    commitTabs(next);
    if (id === activeRef.current) {
      const idx = prev.findIndex((tb) => tb.id === id);
      const nb = next[Math.min(idx, next.length - 1)];
      activate(nb.id, nb.path);
    }
  }, [activate, commitTabs]);

  const syncPath = useCallback((pathname: string) => {
    if (!tabsOn) return;
    const path = normalizeTabPath(pathname);
    if (!isTabablePath(path)) return;
    const prev = tabsRef.current;
    const cur = prev.find((tb) => tb.id === activeRef.current);
    if (!cur || cur.path === path) return;
    commitTabs(prev.map((tb) => (tb.id === cur.id ? { ...tb, path } : tb)));
  }, [tabsOn, commitTabs]);

  const saveScroll = useCallback((path: string, y: number) => {
    scrollMap.current[normalizeTabPath(path)] = y;
  }, []);
  const getScroll = useCallback((path: string) => {
    return scrollMap.current[normalizeTabPath(path)];
  }, []);
  const activeWindowTitle = getActiveModalTitle(activeId);

  const value = useMemo<TabsCtx>(() => ({
    tabsOn,
    tabs,
    activeId,
    activeTab: tabs.find((tb) => tb.id === activeId) || null,
    openTab,
    closeTab,
    switchTab,
    activeWindowTitle,
    modalRevision,
    navigateInTab,
    syncPath,
    saveScroll,
    getScroll,
  }), [tabsOn, tabs, activeId, openTab, closeTab, switchTab, activeWindowTitle, modalRevision, navigateInTab, syncPath, saveScroll, getScroll]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

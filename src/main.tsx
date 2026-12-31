import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './i18n/config'; // i18n configuration
import App from './App.tsx';
import './index.css';
import { safeGet } from './utils/safeStorage';
import { installStartupRecovery } from './utils/startupRecovery';
import { startBuildVersionWatcher } from './utils/buildVersion';

// Apply language direction IMMEDIATELY on app load (before React renders)
// This prevents any layout shift or incorrect direction on initial render
(() => {
  const savedLanguage = safeGet('language') || 'ar'; // Default to Arabic
  
  // List of RTL languages (from shared/languages.js)
  // ar, he, fa, ur, ps, yi, sd, ug, dv, ku
  const rtlLanguages = ['ar', 'he', 'fa', 'ur', 'ps', 'yi', 'sd', 'ug', 'dv', 'ku'];
  const isRTL = rtlLanguages.includes(savedLanguage);
  
  // Apply direction to html and body immediately
  document.documentElement.dir = isRTL ? 'rtl' : 'ltr';
  document.documentElement.lang = savedLanguage;
  
  // Check if user is authenticated
  const token = safeGet('token');
  const isAuthPage = window.location.pathname.match(/^\/(login|register|verify-email|reset-password|email-actions)/);
  
  // Apply direction to body based on authentication status
  if (token && !isAuthPage) {
    document.body.dir = isRTL ? 'rtl' : 'ltr';
  } else {
    document.body.dir = 'ltr';
  }
})();

// Legacy Service Worker retirement.
//
// Old builds registered a caching SW. If a page is still controlled by it, the
// HTML/JS already loaded may be a stale build whose hashed chunks no longer
// exist on the server — the exact cause of the "unexpected error" screen that
// only clearing cache/site-data fixed. Kill the worker + ALL caches, then
// reload ONCE so this tab fetches the current build from the server.
// No-op on desktop Electron / native Capacitor (no controller, no caches).
const SW_RETIRED_FLAG = 'mte.swRetired.v1';

function retireLegacyServiceWorkers() {
  if (!('serviceWorker' in navigator) && !('caches' in window)) return;

  const wasControlled = 'serviceWorker' in navigator && !!navigator.serviceWorker.controller;
  let reloadNeeded = false;

  const cleanup = async () => {
    let unregisteredAny = false;
    if ('serviceWorker' in navigator) {
      try {
        const registrations = await navigator.serviceWorker.getRegistrations();
        const results = await Promise.all(
          registrations.map((registration) =>
            registration.unregister().catch(() => false)
          )
        );
        unregisteredAny = results.some(Boolean);
      } catch {
        // ignore — SW API blocked (private mode / WebView)
      }
    }
    if ('caches' in window) {
      try {
        const cacheNames = await caches.keys();
        await Promise.all(cacheNames.map((cacheName) => caches.delete(cacheName)));
      } catch {
        // ignore
      }
    }
    reloadNeeded = wasControlled && unregisteredAny;
    if (reloadNeeded) {
      let alreadyRetired = false;
      try {
        alreadyRetired = localStorage.getItem(SW_RETIRED_FLAG) === '1';
      } catch {
        // storage blocked — fall back to sessionStorage
        try {
          alreadyRetired = sessionStorage.getItem(SW_RETIRED_FLAG) === '1';
        } catch {
          // no storage at all: never auto-reload (avoid a reload loop)
          alreadyRetired = true;
        }
      }
      if (!alreadyRetired) {
        try { localStorage.setItem(SW_RETIRED_FLAG, '1'); } catch {}
        try { sessionStorage.setItem(SW_RETIRED_FLAG, '1'); } catch {}
        window.location.reload();
      }
    }
  };

  void cleanup();
}

retireLegacyServiceWorkers();

// Must be installed before the first lazy route is requested, otherwise a
// stale hashed chunk from an older build surfaces as the generic error screen.
installStartupRecovery();

// Detects a server redeploy while the tab stays open; never forces a reload
// during active work (shows AppUpdateBanner instead).
startBuildVersionWatcher();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

// Build-version watcher.
//
// The server publishes dist/version.json (buildId = __BUILD_ID__ of the build).
// A tab that stays open across a deployment keeps its old JS in memory; this
// watcher notices the mismatch and:
//   - reloads automatically ONCE per tab only if the user hasn't interacted
//     yet (fresh load / idle login screen — nothing to lose);
//   - otherwise shows a NON-FORCED "update available" banner (AppUpdateBanner).
//
// Safety rules:
//   - skipped in dev (no dist) and on native Capacitor builds (the APK ships
//     its own assets; the LAN server's build id legitimately differs);
//   - no auth header, no DB write, no effect on sync/pairing;
//   - network failures are silent — an offline phone must keep working.

import { API_BASE_URL, isNativePlatformApp } from './apiBase';
import { hasUserInteracted, UPDATE_AVAILABLE_EVENT } from './startupRecovery';
import { safeSessionGet, safeSessionSet } from './safeStorage';

const VERSION_RELOADED_GUARD = 'mte.versionReloaded';
const INITIAL_DELAY_MS = 20_000;
const POLL_INTERVAL_MS = 10 * 60_000;
const FOCUS_THROTTLE_MS = 60_000;

let started = false;
let lastCheckAt = 0;
let checking = false;

function currentBuildId(): string {
  try {
    return typeof __BUILD_ID__ !== 'undefined' ? String(__BUILD_ID__) : '';
  } catch {
    return '';
  }
}

function announce(): void {
  try {
    window.dispatchEvent(new CustomEvent(UPDATE_AVAILABLE_EVENT, { detail: { reason: 'version' } }));
  } catch {
    // ignore
  }
}

async function fetchServerBuildId(): Promise<string | null> {
  try {
    const res = await fetch(`${API_BASE_URL}/version.json?t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate', Pragma: 'no-cache' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data?.buildId === 'string' && data.buildId ? data.buildId : null;
  } catch {
    return null;
  }
}

async function checkForUpdate(): Promise<void> {
  if (typeof window === 'undefined' || checking) return;
  if (import.meta.env.DEV || isNativePlatformApp) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  checking = true;
  lastCheckAt = Date.now();
  try {
    const mine = currentBuildId();
    if (!mine) return;
    const server = await fetchServerBuildId();
    if (!server || server === mine) return;

    // New deployment detected.
    if (hasUserInteracted() || document.visibilityState !== 'visible') {
      announce();
      return;
    }

    // Fresh/idle tab: safe to reload once per tab to pick up the new build.
    if (safeSessionGet(VERSION_RELOADED_GUARD) === '1') {
      announce();
      return;
    }
    safeSessionSet(VERSION_RELOADED_GUARD, '1');
    window.location.reload();
  } finally {
    checking = false;
  }
}

/** Idempotent. Call once after the app boots (see main.tsx). */
export function startBuildVersionWatcher(): void {
  if (started || typeof window === 'undefined') return;
  if (import.meta.env.DEV || isNativePlatformApp) return;
  started = true;

  window.setTimeout(() => void checkForUpdate(), INITIAL_DELAY_MS);
  window.setInterval(() => {
    if (document.visibilityState === 'visible') void checkForUpdate();
  }, POLL_INTERVAL_MS);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - lastCheckAt < FOCUS_THROTTLE_MS) return;
    void checkForUpdate();
  });

  window.addEventListener('online', () => {
    if (Date.now() - lastCheckAt < FOCUS_THROTTLE_MS) return;
    void checkForUpdate();
  });
}

/** Manual re-check (used by the banner before offering "later"). */
export function recheckForUpdate(): Promise<void> {
  if (checking) return Promise.resolve();
  return checkForUpdate();
}

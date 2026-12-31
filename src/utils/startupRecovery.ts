// Startup recovery for "stale build" failures.
//
// After a deployment, a tab/phone that is still running the old index.html will
// ask for /assets/<old-hash>.js — those files no longer exist. React.lazy then
// rejects with "Failed to fetch dynamically imported module" / ChunkLoadError,
// which reaches the ErrorBoundary as the generic "عذراً، حدث خطأ غير متوقع"
// screen. Clearing the cache used to be the only fix.
//
// This module detects that class of failure EARLY (browser error events +
// Vite's `vite:preloadError`) and reloads the page ONCE per tab so the current
// build is fetched. If the user has already interacted (typing in a bill,
// payment in progress), we never reload — we announce an update instead and
// let the user choose.
//
// Never touches storage keys used for auth/settings; only a tab-scoped guard.

import { safeSessionGet, safeSessionSet } from './safeStorage';

export const UPDATE_AVAILABLE_EVENT = 'mte:update-available';

const RELOADED_GUARD = 'mte.chunkReloaded';

let interacted = false;

export function hasUserInteracted(): boolean {
  return interacted;
}

export function markUserInteracted(): void {
  interacted = true;
}

/** Read a plain property from an unknown error-like value. */
function errorField(error: unknown, key: string): unknown {
  if (typeof error === 'object' && error !== null && key in error) {
    return (error as Record<string, unknown>)[key];
  }
  return undefined;
}

/** True when an error looks like a missing/stale lazy chunk (old build). */
export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const reason = errorField(error, 'reason');
  const message =
    typeof error === 'string'
      ? error
      : String(errorField(error, 'message') ?? errorField(reason, 'message') ?? '');
  const name = String(errorField(error, 'name') || '');
  if (name === 'ChunkLoadError') return true;
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\w.-]+ failed|Unable to preload CSS|dynamically imported module/i.test(
    String(message)
  );
}

function announceUpdate(reason: string): void {
  try {
    window.dispatchEvent(new CustomEvent(UPDATE_AVAILABLE_EVENT, { detail: { reason } }));
  } catch {
    // ignore
  }
}

function handleChunkFailure(reason: string): void {
  if (typeof window === 'undefined') return;
  // Never interrupt work in progress — surface a non-forced update prompt.
  if (interacted) {
    announceUpdate(reason);
    return;
  }
  // One automatic reload per tab. If the failure repeats, the server really is
  // missing the asset (or offline) — do not enter a reload loop.
  if (safeSessionGet(RELOADED_GUARD) === '1') {
    announceUpdate(reason);
    return;
  }
  safeSessionSet(RELOADED_GUARD, '1');
  window.location.reload();
}

/**
 * Install listeners as early as possible (before React renders) so a failed
 * first lazy chunk is caught and recovered without showing the error screen.
 */
export function installStartupRecovery(): void {
  if (typeof window === 'undefined') return;

  const onInteract = () => {
    markUserInteracted();
  };
  for (const eventName of ['pointerdown', 'keydown', 'touchstart', 'wheel']) {
    window.addEventListener(eventName, onInteract, { capture: true, passive: true });
  }

  // Vite fires this when a <link rel="modulepreload"> or dynamic import fails.
  window.addEventListener('vite:preloadError', (event: Event) => {
    try {
      event.preventDefault();
    } catch {
      // ignore
    }
    handleChunkFailure('preload');
  });

  window.addEventListener(
    'error',
    (event: ErrorEvent) => {
      if (isChunkLoadError(event.error) || isChunkLoadError(event.message)) {
        handleChunkFailure('error');
      }
    },
    true
  );

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    if (isChunkLoadError(event.reason)) {
      handleChunkFailure('rejection');
    }
  });
}

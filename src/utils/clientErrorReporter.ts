// Client-side error reporting (fire-and-forget).
//
// Goal: make production failures diagnosable without requiring the user to
// clear cache or open devtools. Sends a compact, scrubbed JSON payload to
// /api/client-errors where the server only writes it to the process log —
// nothing is stored in MongoDB and nothing participates in LAN/Atlas sync.
//
// Hard rules:
//  - never throw, never block rendering;
//  - never include auth tokens or form values (only message/stack/route/build);
//  - at most a few reports per page load (protects weak phones/LAN).

import { API_BASE_URL } from './apiBase';

const MAX_REPORTS_PER_PAGE = 5;
const MIN_INTERVAL_MS = 3000;

let sent = 0;
let lastSentAt = 0;

export interface ClientErrorPayload {
  message: string;
  stack?: string;
  componentStack?: string;
  source?: string;
}

function makeErrorId(): string {
  try {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    return `E-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  } catch {
    return `E-${Date.now().toString(36).toUpperCase().slice(-6)}`;
  }
}

function clip(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/**
 * Report a render/runtime error. Returns a short code that can be shown to the
 * user ("كود الخطأ") and quoted to support. Always returns a code.
 */
export function reportClientError(payload: ClientErrorPayload): string {
  const errorId = makeErrorId();
  try {
    if (typeof window === 'undefined') return errorId;
    const now = Date.now();
    if (sent >= MAX_REPORTS_PER_PAGE) return errorId;
    if (now - lastSentAt < MIN_INTERVAL_MS) return errorId;
    sent += 1;
    lastSentAt = now;

    const body = {
      errorId,
      message: clip(payload.message, 1000),
      stack: clip(payload.stack, 8000),
      componentStack: clip(payload.componentStack, 8000),
      source: clip(payload.source || 'ui', 100),
      buildId: clip(typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : '', 100),
      // Path only — query strings can contain tokens or bill ids.
      url: clip(window.location.pathname, 300),
      language: clip(document.documentElement.lang, 20),
      online: typeof navigator !== 'undefined' ? navigator.onLine : undefined,
      platform: clip(
        (window as Window & { Capacitor?: { getPlatform?: () => string } })?.Capacitor?.getPlatform?.() ||
          'web',
        20
      ),
    };

    void fetch(`${API_BASE_URL}/api/client-errors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      keepalive: true,
    }).catch(() => {
      // Offline / server down: the error is still visible locally.
    });
  } catch {
    // reporting must never break the app
  }
  return errorId;
}

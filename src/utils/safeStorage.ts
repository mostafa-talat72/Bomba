// Safe storage wrapper: localStorage throws (SecurityError) in some mobile
// browsers / in-app WebViews (QR scanner apps, restricted WebViews) when
// storage is blocked. A single unguarded access during boot = white screen.
// Every boot-critical read/write MUST go through here.

const memoryFallback = new Map<string, string>();

function storageAvailable(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export function safeGet(key: string): string | null {
  if (!storageAvailable()) return memoryFallback.has(key) ? memoryFallback.get(key)! : null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return memoryFallback.has(key) ? memoryFallback.get(key)! : null;
  }
}

export function safeSet(key: string, value: string): void {
  memoryFallback.set(key, value);
  if (!storageAvailable()) return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // storage blocked — memory fallback already set above
  }
}

export function safeRemove(key: string): void {
  memoryFallback.delete(key);
  if (!storageAvailable()) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

/**
 * Guarded JSON.parse. Corrupted/stale values (manual edits, interrupted
 * writes, another version of the app, quota crashes) must never throw during
 * render — an exception here is enough to show the global error screen.
 */
export function safeParseJSON<T>(raw: string | null, fallback: T): T {
  if (raw === null || raw === undefined || raw === '') return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

/** Read + parse a localStorage key with a fallback. Never throws. */
export function safeGetJSON<T>(key: string, fallback: T): T {
  return safeParseJSON<T>(safeGet(key), fallback);
}

/** Write a value as JSON. Never throws. */
export function safeSetJSON(key: string, value: unknown): void {
  try {
    safeSet(key, JSON.stringify(value));
  } catch {
    // cyclic object etc. — nothing useful to persist
  }
}

// ── sessionStorage (per-tab guards: reload-once flags, update prompts) ──
const sessionFallback = new Map<string, string>();

export function safeSessionGet(key: string): string | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage.getItem(key);
    }
  } catch {
    // storage blocked — use memory
  }
  return sessionFallback.has(key) ? sessionFallback.get(key)! : null;
}

export function safeSessionSet(key: string, value: string): void {
  sessionFallback.set(key, value);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(key, value);
    }
  } catch {
    // memory fallback already set
  }
}

export function safeSessionRemove(key: string): void {
  sessionFallback.delete(key);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}



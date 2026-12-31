import { describe, it, expect } from 'vitest';
import { isChunkLoadError } from '../startupRecovery';
import { safeParseJSON } from '../safeStorage';

describe('isChunkLoadError', () => {
  it('detects Vite dynamic-import failures after a redeploy', () => {
    expect(
      isChunkLoadError(
        new Error('Failed to fetch dynamically imported module: http://10.0.0.2:3000/assets/Tables-abc123.js')
      )
    ).toBe(true);
  });

  it('detects webpack-style chunk errors', () => {
    expect(isChunkLoadError(new Error('Loading chunk 42 failed'))).toBe(true);
  });

  it('does not treat ordinary render errors as stale chunks', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined (reading _id)'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });
});

describe('safeParseJSON', () => {
  it('returns the fallback for corrupt persisted values instead of throwing', () => {
    expect(safeParseJSON('{not json', { safe: true })).toEqual({ safe: true });
    expect(safeParseJSON('undefined', [])).toEqual([]);
    expect(safeParseJSON(null, 'fallback')).toBe('fallback');
    expect(safeParseJSON('', 'fallback')).toBe('fallback');
  });

  it('parses valid values and keeps booleans used by theme/settings', () => {
    expect(safeParseJSON('true', false)).toBe(true);
    expect(safeParseJSON('{"theme":"dark"}', {})).toEqual({ theme: 'dark' });
  });
});

import { describe, it, expect } from 'vitest';
import {
  ARABIC_DIGITS,
  LATIN_DIGITS,
  mapDigits,
  isIdentifierToken,
  localizeDigitsInText,
  localizeDigitsForLang,
  digitsForLang,
} from '../digitLocalization';

describe('digitLocalization', () => {
  it('maps digits one-to-one and keeps other characters', () => {
    expect(mapDigits('12.50 EGP', LATIN_DIGITS, ARABIC_DIGITS)).toBe('١٢.٥٠ EGP');
    expect(mapDigits('١٢٣', ARABIC_DIGITS, LATIN_DIGITS)).toBe('123');
  });

  it('localizes to Arabic-Indic digits for Arabic', () => {
    expect(localizeDigitsForLang('الإجمالي 2026', 'ar')).toBe('الإجمالي ٢٠٢٦');
    expect(localizeDigitsForLang('١٢٣', 'ar-EG')).toBe('١٢٣');
  });

  it('localizes to Latin digits for every non-Arabic language', () => {
    expect(localizeDigitsForLang('١٢٣', 'en')).toBe('123');
    expect(localizeDigitsForLang('١٢٫٥', 'fr')).toBe('12٫5');
    expect(localizeDigitsForLang('12', 'en-US')).toBe('12');
  });

  it('never localizes bill/order identifiers', () => {
    for (const token of [
      'BILL-426D13-260909-001',
      '#ORD-426D13-001',
      'SES-1A2B3C-240101-007',
      'C90835-002',
      '426D13-002',
      'TMP-1234',
      '1109-2',
      '192.168.1.5',
      'a1b2c3',
      '507f1f77bcf86cd799439011',
    ]) {
      expect(isIdentifierToken(token)).toBe(true);
      expect(localizeDigitsInText(token, LATIN_DIGITS, ARABIC_DIGITS)).toBe(token);
    }
  });

  it('still localizes numbers next to an identifier', () => {
    expect(
      localizeDigitsInText('فاتورة #BILL-426D13-260909-001 بـ 250 ج.م', LATIN_DIGITS, ARABIC_DIGITS),
    ).toBe('فاتورة #BILL-426D13-260909-001 بـ ٢٥٠ ج.م');
  });

  it('exposes the conversion direction per language', () => {
    expect(digitsForLang('ar')).toEqual({ from: LATIN_DIGITS, to: ARABIC_DIGITS });
    expect(digitsForLang('en')).toEqual({ from: ARABIC_DIGITS, to: LATIN_DIGITS });
    expect(digitsForLang(undefined)).toEqual({ from: LATIN_DIGITS, to: ARABIC_DIGITS });
  });
});

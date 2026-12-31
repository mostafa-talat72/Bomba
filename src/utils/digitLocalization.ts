export const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
export const LATIN_DIGITS = '0123456789';

/** Replaces every character of `from` with the character at the same index in `to`. */
export const mapDigits = (text: string, from: string, to: string): string => {
  let result = '';
  for (const ch of text) {
    const idx = from.indexOf(ch);
    result += idx === -1 ? ch : to[idx];
  }
  return result;
};

const IDENTIFIER_PREFIX_RE = /^#?(?:BILL|ORD|SES|INV|TMP)-/i;
const LATIN_LETTER_RE = /[A-Za-z]/;
const ASCII_DIGIT_RE = /[0-9]/;
const CODE_SEPARATOR_RE = /[-_.:/]/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/;
// Legacy bill numbers look like "1109-2" (sequence-suffix), never a plain date.
const LEGACY_NUMBER_RE = /^\d{1,6}-\d{1,3}$/;
// ObjectId slices used as a bill/order fallback (e.g. "a1b2c3").
const HEX_ID_RE = /^(?=.*[a-f])(?=.*\d)[a-f0-9]{6,}$/i;

/**
 * Codes (bill/order/session numbers, IPs, versions…) must keep Latin digits:
 * they are copied, searched and printed verbatim.
 */
export const isIdentifierToken = (token: string): boolean =>
  IDENTIFIER_PREFIX_RE.test(token) ||
  IPV4_RE.test(token) ||
  LEGACY_NUMBER_RE.test(token) ||
  HEX_ID_RE.test(token) ||
  (LATIN_LETTER_RE.test(token) && ASCII_DIGIT_RE.test(token) && CODE_SEPARATOR_RE.test(token));

/** Localizes digits in free text, but never inside identifier-like tokens. */
export const localizeDigitsInText = (text: string, from: string, to: string): string =>
  text.replace(/[^\s]+/g, (token) => (isIdentifierToken(token) ? token : mapDigits(token, from, to)));

/** Arabic UI renders Arabic-Indic digits; every other language renders Latin digits. */
export const localizeDigitsForLang = (text: string, lang?: string): string => {
  const code = (lang || 'ar').split('-')[0].toLowerCase();
  return code === 'ar'
    ? localizeDigitsInText(text, LATIN_DIGITS, ARABIC_DIGITS)
    : localizeDigitsInText(text, ARABIC_DIGITS, LATIN_DIGITS);
};

export const digitsForLang = (lang?: string): { from: string; to: string } => {
  const code = (lang || 'ar').split('-')[0].toLowerCase();
  return code === 'ar'
    ? { from: LATIN_DIGITS, to: ARABIC_DIGITS }
    : { from: ARABIC_DIGITS, to: LATIN_DIGITS };
};

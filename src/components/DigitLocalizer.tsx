import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { digitsForLang, localizeDigitsInText } from '../utils/digitLocalization';

// Technical/copyable text keeps its raw ASCII digits.
const SKIP_SELECTOR =
  'script, style, textarea, input, code, pre, [contenteditable="true"], [data-digits="latin"]';

/**
 * Localizes digits in all rendered text to follow the UI language:
 * Arabic → ٠١٢٣٤٥٦٧٨٩, any other language → 0123456789.
 * Identifier-like tokens (bill/order numbers, IPs, versions) stay Latin.
 * Inputs, textareas, code blocks and [data-digits="latin"] are left untouched.
 */
const DigitLocalizer = () => {
  const { i18n } = useTranslation();
  const lang = i18n.language || 'ar';

  useEffect(() => {
    const body = document.body;
    if (!body) return;

    const { from, to } = digitsForLang(lang);
    const tracked = new Map<Text, { original: string; localized: string }>();

    const isExcluded = (node: Text) => {
      const parent = node.parentElement;
      return !parent || !!parent.closest(SKIP_SELECTOR);
    };

    const localize = (node: Text) => {
      const value = node.nodeValue;
      if (!value || isExcluded(node)) return;
      // Our own rewrite fires a characterData record; skip it.
      const prev = tracked.get(node);
      if (prev && value === prev.localized) return;

      let hasSourceDigit = false;
      for (const ch of value) {
        if (from.includes(ch)) {
          hasSourceDigit = true;
          break;
        }
      }
      if (!hasSourceDigit) return;

      const localized = localizeDigitsInText(value, from, to);
      if (localized === value) return;
      tracked.set(node, { original: value, localized });
      node.nodeValue = localized;
    };

    const walk = (root: Node) => {
      if (root.nodeType === Node.TEXT_NODE) {
        localize(root as Text);
        return;
      }
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      while (current) {
        localize(current as Text);
        current = walker.nextNode();
      }
    };

    walk(body);

    const forget = (root: Node) => {
      if (root.nodeType === Node.TEXT_NODE) {
        tracked.delete(root as Text);
        return;
      }
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      while (current) {
        tracked.delete(current as Text);
        current = walker.nextNode();
      }
    };

    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'characterData') {
          if (record.target.nodeType === Node.TEXT_NODE) localize(record.target as Text);
          continue;
        }
        record.removedNodes.forEach((removed) => forget(removed));
        record.addedNodes.forEach((added) => {
          if (added.nodeType === Node.TEXT_NODE) localize(added as Text);
          else if (added.nodeType === Node.ELEMENT_NODE) walk(added);
        });
      }
    });
    observer.observe(body, { subtree: true, childList: true, characterData: true });

    return () => {
      observer.disconnect();
      tracked.forEach((entry, node) => {
        if (node.nodeValue === entry.localized) node.nodeValue = entry.original;
      });
    };
  }, [lang]);

  return null;
};

export default DigitLocalizer;

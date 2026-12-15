import type { AbstractIntlMessages, IntlError } from 'next-intl';
import { isRecord } from '../lib/validation';

export function createTranslationWarningReporter() {
  const seen = new Set<string>();
  return function warnTranslationError(error: IntlError) {
    if (seen.has(error.message)) return;
    seen.add(error.message);
    console.warn(`[i18n] ${error.message}`);
  };
}

export function translationKey({ key, namespace }: { key: string; namespace?: string }) {
  return namespace ? `${namespace}.${key}` : key;
}

export function publishedMessageOrKey(messages: AbstractIntlMessages, key: string) {
  let value: unknown = messages;
  for (const part of key.split('.')) {
    if (!isRecord(value)) {
      value = undefined;
      break;
    }
    value = value[part];
  }
  if (typeof value === 'string' && value.trim()) return value;
  console.warn(`[i18n] MISSING_MESSAGE: ${key}`);
  return key;
}

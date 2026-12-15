import { DEFAULT_LOCALE, isLocale } from './locale-registry';

export function resolveLocale(value: unknown) {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

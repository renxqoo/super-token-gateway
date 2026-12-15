import { DEFAULT_LOCALE } from '../i18n/locale-registry';

export function localizedPath(locale: string, path: string) {
  if (locale === DEFAULT_LOCALE) return path;
  return `/${locale}${path === '/' ? '' : path}`;
}

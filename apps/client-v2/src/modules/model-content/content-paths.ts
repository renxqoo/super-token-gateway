import type { ModelLocale } from './model-page-types';
import { localizedPath } from '../../lib/localized-path';
import { DEFAULT_LOCALE } from '../../i18n/locale-registry';

export function isModelLocale(value: unknown): value is ModelLocale {
  if (typeof value !== 'string' || value.length > 100) return false;
  try {
    return Intl.getCanonicalLocales(value)[0] === value;
  } catch {
    return false;
  }
}

export function isModelContentSlug(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 120 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
  );
}

export function getModelContentHref(slug: string, locale: ModelLocale) {
  if (!isModelContentSlug(slug) || !isModelLocale(locale))
    throw new Error('Invalid model page route');
  return localizedPath(locale, `/models/${slug}`);
}

export function getModelContentRoute(pathname: string) {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length === 2 && parts[0] === 'models' && isModelContentSlug(parts[1]))
    return { locale: DEFAULT_LOCALE, slug: parts[1] };
  return parts.length === 3 &&
    isModelLocale(parts[0]) &&
    parts[1] === 'models' &&
    isModelContentSlug(parts[2])
    ? { locale: parts[0], slug: parts[2] }
    : null;
}

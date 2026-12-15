import 'server-only';
import type { PublishedModelTranslation } from '../../published-model-contract';
import {
  canonicalPath,
  flag,
  invalidModel,
  list,
  localeCode,
  modelSlug,
  record,
  timestamp,
} from './model-values.server';

function parseTranslation(value: unknown): PublishedModelTranslation {
  const entry = record(value);
  const locale = localeCode(entry.locale);
  const slug = modelSlug(entry.slug);
  return {
    locale,
    slug,
    canonicalPath: canonicalPath(entry.canonicalPath, locale, slug),
    contentUpdatedAt: timestamp(entry.updatedAt),
    allowIndex: flag(entry.allowIndex),
  };
}

export function parseModelTranslations(
  value: unknown,
  current: PublishedModelTranslation,
  preview = false,
) {
  if (preview) {
    if (!Array.isArray(value) || value.length > 0) invalidModel();
    return [];
  }
  const entries = list(value, parseTranslation, 200);
  const locales = new Set<string>();
  for (const entry of entries) {
    if (entry.slug !== current.slug || locales.has(entry.locale)) invalidModel();
    locales.add(entry.locale);
  }
  const self = entries.find((entry) => entry.locale === current.locale);
  if (
    !self ||
    self.contentUpdatedAt !== current.contentUpdatedAt ||
    self.allowIndex !== current.allowIndex
  )
    invalidModel();
  return entries;
}

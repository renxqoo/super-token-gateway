import type { MetadataRoute } from 'next';
import type { PublicPageTranslation } from '../../modules/site';
import { ContentReadError } from '../../lib/content/server';
import { contentBudgets } from '../../lib/content/content-policy';
import { languageAlternates, publicUrl, type SeoLanguage } from '../../lib/seo/page-metadata';
import { publishedTranslationPath } from './content-path';
interface Resource extends PublicPageTranslation {
  translations: PublicPageTranslation[];
}
export function resourceSitemapEntry(
  origin: string,
  resource: Resource,
  options: { languages: readonly SeoLanguage[]; home?: boolean },
): MetadataRoute.Sitemap[number] {
  const path = publishedTranslationPath(resource, options.home);
  const translations = resource.translations.filter((entry) => entry.allowIndex);
  return {
    url: publicUrl(origin, resource.locale, path),
    ...(resource.contentUpdatedAt === null ? {} : { lastModified: resource.contentUpdatedAt }),
    alternates: {
      languages: languageAlternates(
        origin,
        translations.map((entry) => ({
          locale: entry.locale,
          path: publishedTranslationPath(entry, options.home),
        })),
        options.languages,
      ),
    },
  };
}
export function verifySitemapEntries(entries: MetadataRoute.Sitemap) {
  if (
    entries.length > contentBudgets.sitemapMaximumPaths ||
    new Set(entries.map((entry) => entry.url)).size !== entries.length
  )
    throw new ContentReadError('invalid-response');
  return entries;
}

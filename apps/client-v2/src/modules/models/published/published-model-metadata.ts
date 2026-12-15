import {
  createPageMetadata,
  indexableRobots,
  type SeoLanguage,
} from '../../../lib/seo/page-metadata';
import type { PublishedModel } from '../published-model-contract';

export function publishedModelMetadata(
  model: PublishedModel,
  locale: string,
  {
    origin,
    languages,
    preview = false,
  }: {
    origin: string | null;
    languages: readonly SeoLanguage[];
    preview?: boolean;
  },
) {
  if (preview)
    return {
      title: { absolute: model.seo.title },
      description: model.seo.description,
      referrer: 'no-referrer' as const,
      robots: { index: false, follow: false },
    };
  const seen = new Set<string>();
  const keywords = [...model.seo.primaryKeywords, ...model.seo.relatedKeywords].filter((term) => {
    const key = term.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const metadata = createPageMetadata({
    title: model.seo.title,
    description: model.seo.description,
    locale,
    path: `/models/${model.slug}`,
    translations: model.translations
      .filter((entry) => entry.allowIndex)
      .map((entry) => ({ locale: entry.locale, path: `/models/${entry.slug}` })),
    origin,
    languages,
    image: model.seo.image ?? model.cover,
    brandSuffix: false,
    ogKicker: model.developer,
  });
  return {
    ...metadata,
    ...(keywords.length > 0 ? { keywords } : {}),
    title: { absolute: model.seo.title },
    robots: indexableRobots(Boolean(origin) && model.seo.allowIndex),
  };
}

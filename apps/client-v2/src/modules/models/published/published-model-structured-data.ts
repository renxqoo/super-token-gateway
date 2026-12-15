import {
  breadcrumbId,
  breadcrumbNode,
  faqPageNode,
  organizationId,
  serializeJsonLd,
  websiteId,
} from '../../../lib/seo/json-ld';
import { publicUrl } from '../../../lib/seo/page-metadata';
import type { PublishedModel } from '../published-model-contract';

export function serializePublishedModelStructuredData(
  model: PublishedModel,
  locale: string,
  {
    origin,
    htmlLang,
    preview = false,
    catalogLabel = 'Models',
  }: { origin: string | null; htmlLang: string; preview?: boolean; catalogLabel?: string },
): string | null {
  if (preview || !origin || !model.seo.allowIndex) return null;
  const canonical = publicUrl(origin, locale, `/models/${model.slug}`);
  return serializeJsonLd(
    structuredModel(model, { origin, locale, htmlLang, canonical, catalogLabel }),
  );
}

function structuredModel(
  model: PublishedModel,
  context: {
    origin: string;
    locale: string;
    htmlLang: string;
    canonical: string;
    catalogLabel: string;
  },
) {
  const { origin, locale, htmlLang, canonical, catalogLabel } = context;
  const faq = model.faq.filter((entry) => entry.question.trim() && entry.answer.trim());
  const citations = [...model.sources.facts, ...model.sources.translation].flatMap((source) =>
    source.url ? [source.url] : [],
  );
  const imageUrl = model.seo.image?.url ?? model.cover?.url;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        '@id': canonical,
        url: canonical,
        name: model.seo.title,
        description: model.seo.description,
        inLanguage: htmlLang,
        isPartOf: { '@id': websiteId(origin, locale) },
        publisher: { '@id': organizationId(origin) },
        breadcrumb: { '@id': breadcrumbId(canonical) },
        ...(imageUrl ? { primaryImageOfPage: { '@type': 'ImageObject', url: imageUrl } } : {}),
        ...(Number.isFinite(Date.parse(model.contentUpdatedAt))
          ? { dateModified: model.contentUpdatedAt }
          : {}),
        ...(citations.length > 0 ? { citation: citations } : {}),
        about: softwareApplicationNode(model, canonical, imageUrl),
        ...(faq.length > 0 ? { hasPart: { '@id': `${canonical}#faq` } } : {}),
      },
      breadcrumbNode(canonical, [
        { name: 'OneAster', url: publicUrl(origin, locale, '/') },
        { name: catalogLabel, url: publicUrl(origin, locale, '/models') },
        { name: model.name, url: canonical },
      ]),
      ...(faq.length > 0 ? [faqPageNode(canonical, htmlLang, faq)] : []),
    ],
  };
}

function softwareApplicationNode(
  model: PublishedModel,
  canonical: string,
  imageUrl: string | undefined,
) {
  const features = [...new Set([...model.tasks, ...model.capabilities])];
  const license = model.specifications.licenseUrl ?? model.specifications.licenseName;
  return {
    '@type': 'SoftwareApplication',
    '@id': `${canonical}#software`,
    name: model.name,
    identifier: model.modelId,
    description: model.summary,
    url: canonical,
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'Web, API',
    ...(model.developer ? { creator: { '@type': 'Organization', name: model.developer } } : {}),
    ...(model.version ? { softwareVersion: model.version } : {}),
    ...(model.releaseDate ? { datePublished: model.releaseDate } : {}),
    ...(license ? { license } : {}),
    ...(model.officialUrl ? { sameAs: model.officialUrl } : {}),
    ...(imageUrl ? { image: imageUrl } : {}),
    ...(features.length > 0 ? { featureList: features } : {}),
  };
}

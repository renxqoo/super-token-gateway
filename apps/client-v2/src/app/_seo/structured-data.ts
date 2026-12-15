import { richTextToPlainText } from '../../components/content';
import {
  breadcrumbId,
  breadcrumbNode,
  faqPageNode,
  itemListNode,
  organizationId,
  organizationNode,
  serializeJsonLd,
  webpageId,
  websiteId,
} from '../../lib/seo/json-ld';
import { publicUrl } from '../../lib/seo/page-metadata';
import type { PublicHome } from '../../modules/home';
import type { PublishedModelCard } from '../../modules/models';
import type { PublicSite } from '../../modules/site';
import { publishedBlogPostHref, type PublishedBlogPostSummary } from '../../modules/blog/server';

export function serializeHomeStructuredData({
  home,
  starterModels,
  site,
  locale,
  htmlLang,
  origin,
}: {
  home: PublicHome;
  starterModels: readonly PublishedModelCard[];
  site: PublicSite | null;
  locale: string;
  htmlLang: string;
  origin: string | null;
}): string | null {
  if (!origin || !home.seo.allowIndex) return null;
  const url = publicUrl(origin, locale, '/');
  const faqEntries = home.faq.hidden ? [] : extractHomeFaqEntries(home);
  const howTo = home.walkthrough.hidden ? null : homeHowToNode(url, htmlLang, home);
  const graph: unknown[] = [
    websiteNode({ origin, locale, htmlLang, url, home, site }),
    organizationNode({
      origin,
      name: site?.brand.name ?? 'OneAster',
      description: site?.description,
      slogan: site?.brand.tagline,
      logo: site?.brand.logo,
      sameAs: site?.footer.socialLinks.map((link) => link.url) ?? [],
    }),
    homeWebPageNode({ origin, locale, htmlLang, url, home, hasFaq: faqEntries.length > 0 }),
  ];
  if (faqEntries.length > 0) graph.push(faqPageNode(url, htmlLang, faqEntries));
  if (howTo) graph.push(howTo);
  if (starterModels.length > 0)
    graph.push(
      itemListNode(`${url}#featured-models`, {
        name: home.discovery.title,
        items: starterModels.map((model) => ({
          name: model.name,
          url: publicUrl(origin, locale, `/models/${model.slug}`),
        })),
      }),
    );
  return serializeJsonLd({ '@context': 'https://schema.org', '@graph': graph });
}

export function serializeModelsCatalogStructuredData({
  origin,
  locale,
  htmlLang,
  title,
  description,
  models,
}: {
  origin: string | null;
  locale: string;
  htmlLang: string;
  title: string;
  description?: string;
  models: readonly PublishedModelCard[];
}): string | null {
  if (!origin) return null;
  const url = publicUrl(origin, locale, '/models');
  return serializeJsonLd({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': webpageId(url),
        url,
        name: title,
        ...(description ? { description } : {}),
        inLanguage: htmlLang,
        isPartOf: { '@id': websiteId(origin, locale) },
        breadcrumb: { '@id': breadcrumbId(url) },
        ...(models.length > 0 ? { mainEntity: { '@id': `${url}#list` } } : {}),
      },
      breadcrumbNode(url, [
        { name: 'OneAster', url: publicUrl(origin, locale, '/') },
        { name: title, url },
      ]),
      ...(models.length > 0
        ? [
            itemListNode(`${url}#list`, {
              items: models.map((model) => ({
                name: model.name,
                url: publicUrl(origin, locale, `/models/${model.slug}`),
              })),
            }),
          ]
        : []),
    ],
  });
}

export function serializePricingStructuredData({
  origin,
  locale,
  htmlLang,
  title,
  description,
  home,
}: {
  origin: string | null;
  locale: string;
  htmlLang: string;
  title: string;
  description?: string;
  home: PublicHome | null;
}): string | null {
  if (!origin) return null;
  const url = publicUrl(origin, locale, '/pricing');
  const faqEntries = home ? extractHomeFaqEntries(home) : [];
  return serializeJsonLd({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        '@id': webpageId(url),
        url,
        name: title,
        ...(description ? { description } : {}),
        inLanguage: htmlLang,
        isPartOf: { '@id': websiteId(origin, locale) },
        breadcrumb: { '@id': breadcrumbId(url) },
        ...(faqEntries.length > 0 ? { hasPart: { '@id': `${url}#faq` } } : {}),
      },
      breadcrumbNode(url, [
        { name: 'OneAster', url: publicUrl(origin, locale, '/') },
        { name: title, url },
      ]),
      ...(faqEntries.length > 0 ? [faqPageNode(url, htmlLang, faqEntries)] : []),
    ],
  });
}

export function serializeBlogIndexStructuredData({
  origin,
  locale,
  htmlLang,
  title,
  description,
  homeLabel,
  posts,
}: {
  origin: string | null;
  locale: string;
  htmlLang: string;
  title: string;
  description?: string;
  homeLabel: string;
  posts: readonly PublishedBlogPostSummary[];
}): string | null {
  if (!origin) return null;
  const url = publicUrl(origin, locale, '/blog');
  const postItems = posts.map((post) => ({
    name: post.title,
    url: publicUrl(origin, locale, publishedBlogPostHref(post.slug)),
  }));
  return serializeJsonLd({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Blog',
        '@id': webpageId(url),
        url,
        name: title,
        ...(description ? { description } : {}),
        inLanguage: htmlLang,
        isPartOf: { '@id': websiteId(origin, locale) },
        publisher: { '@id': organizationId(origin) },
        breadcrumb: { '@id': breadcrumbId(url) },
        ...(postItems.length > 0 ? { mainEntity: { '@id': `${url}#list` } } : {}),
      },
      breadcrumbNode(url, [
        { name: homeLabel, url: publicUrl(origin, locale, '/') },
        { name: title, url },
      ]),
      ...(postItems.length > 0 ? [itemListNode(`${url}#list`, { items: postItems })] : []),
    ],
  });
}

export function serializeAboutStructuredData({
  origin,
  locale,
  htmlLang,
  title,
  description,
  site,
}: {
  origin: string | null;
  locale: string;
  htmlLang: string;
  title: string;
  description: string;
  site: PublicSite;
}): string | null {
  if (!origin || !site.seo.allowIndex) return null;
  const url = publicUrl(origin, locale, '/about');
  return serializeJsonLd({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'AboutPage',
        '@id': webpageId(url),
        url,
        name: title,
        description,
        inLanguage: htmlLang,
        isPartOf: { '@id': websiteId(origin, locale) },
        mainEntity: { '@id': organizationId(origin) },
        breadcrumb: { '@id': breadcrumbId(url) },
      },
      organizationNode({
        origin,
        name: site.brand.name,
        description: site.description,
        slogan: site.brand.tagline,
        logo: site.brand.logo,
        sameAs: site.footer.socialLinks.map((link) => link.url),
      }),
      breadcrumbNode(url, [
        { name: site.brand.name, url: publicUrl(origin, locale, '/') },
        { name: title, url },
      ]),
    ],
  });
}

export function serializeLegalStructuredData({
  origin,
  slug,
  title,
  updatedAt,
  allowIndex,
}: {
  origin: string | null;
  slug: string;
  title: string;
  updatedAt: string;
  allowIndex: boolean;
}): string | null {
  if (!origin || !allowIndex) return null;
  const url = publicUrl(origin, 'en', `/legal/${slug}`);
  return serializeJsonLd({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        '@id': webpageId(url),
        url,
        name: title,
        inLanguage: 'en',
        isPartOf: { '@id': websiteId(origin, 'en') },
        breadcrumb: { '@id': breadcrumbId(url) },
        ...(Number.isFinite(Date.parse(updatedAt)) ? { dateModified: updatedAt } : {}),
      },
      breadcrumbNode(url, [
        { name: 'OneAster', url: publicUrl(origin, 'en', '/') },
        { name: title, url },
      ]),
    ],
  });
}

function websiteNode({
  origin,
  locale,
  htmlLang,
  url,
  home,
  site,
}: {
  origin: string;
  locale: string;
  htmlLang: string;
  url: string;
  home: PublicHome;
  site: PublicSite | null;
}) {
  const description = home.seo.description || site?.description;
  const modelsSearchUrl = `${publicUrl(origin, locale, '/models')}?search={search_term_string}`;
  return {
    '@type': 'WebSite',
    '@id': websiteId(origin, locale),
    url,
    name: site?.brand.name ?? 'OneAster',
    ...(description ? { description } : {}),
    inLanguage: htmlLang,
    publisher: { '@id': organizationId(origin) },
    potentialAction: {
      '@type': 'SearchAction',
      target: { '@type': 'EntryPoint', urlTemplate: modelsSearchUrl },
      'query-input': 'required name=search_term_string',
    },
  };
}

function homeWebPageNode({
  origin,
  locale,
  htmlLang,
  url,
  home,
  hasFaq,
}: {
  origin: string;
  locale: string;
  htmlLang: string;
  url: string;
  home: PublicHome;
  hasFaq: boolean;
}) {
  return {
    '@type': 'WebPage',
    '@id': webpageId(url),
    url,
    name: home.seo.title,
    ...(home.seo.description ? { description: home.seo.description } : {}),
    inLanguage: htmlLang,
    isPartOf: { '@id': websiteId(origin, locale) },
    about: { '@id': organizationId(origin) },
    ...(home.contentUpdatedAt && Number.isFinite(Date.parse(home.contentUpdatedAt))
      ? { dateModified: home.contentUpdatedAt }
      : {}),
    ...(hasFaq ? { hasPart: { '@id': `${url}#faq` } } : {}),
  };
}

function homeHowToNode(url: string, htmlLang: string, home: PublicHome) {
  const steps = home.walkthrough.steps.filter((step) => step.title.trim().length > 0);
  if (steps.length === 0) return null;
  return {
    '@type': 'HowTo',
    '@id': `${url}#api-quickstart`,
    name: home.walkthrough.title,
    ...(!home.apiExamples.hidden &&
      home.apiExamples.items.length > 0 && { description: home.apiExamples.description }),
    inLanguage: htmlLang,
    step: steps.map((step, index) => ({
      '@type': 'HowToStep',
      position: index + 1,
      name: step.title,
      ...(step.body ? { text: step.body } : {}),
    })),
  };
}

function extractHomeFaqEntries(home: PublicHome) {
  return home.faq.items.flatMap((item) => {
    const question = item.question.trim();
    const answer = richTextToPlainText(item.answer);
    return question && answer ? [{ question, answer }] : [];
  });
}

import { DEFAULT_LOCALE } from '../../i18n/locale-registry';
import { publicUrl } from './page-metadata';

export interface BreadcrumbEntry {
  name: string;
  url: string;
}

export interface OrganizationNodeInput {
  origin: string;
  name?: string;
  description?: string;
  slogan?: string;
  logo?: { url: string; width?: number | null; height?: number | null } | null;
  sameAs?: readonly string[];
}

export function serializeJsonLd(payload: unknown): string {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function organizationId(origin: string) {
  return `${publicUrl(origin, DEFAULT_LOCALE, '/')}#organization`;
}

export function websiteId(origin: string, locale: string) {
  return `${publicUrl(origin, locale, '/')}#website`;
}

export function webpageId(url: string) {
  return `${url}#webpage`;
}

export function breadcrumbId(url: string) {
  return `${url}#breadcrumb`;
}

export function organizationNode({
  origin,
  name = 'OneAster',
  description,
  slogan,
  logo,
  sameAs = [],
}: OrganizationNodeInput) {
  const rootUrl = publicUrl(origin, DEFAULT_LOCALE, '/');
  const logoUrl = logo?.url ?? `${origin}/oneaster-logo.svg`;
  return {
    '@type': 'Organization',
    '@id': organizationId(origin),
    name,
    url: rootUrl,
    ...(description ? { description } : {}),
    ...(slogan ? { slogan } : {}),
    logo: {
      '@type': 'ImageObject',
      url: logoUrl,
      ...(logo?.width ? { width: logo.width } : {}),
      ...(logo?.height ? { height: logo.height } : {}),
    },
    ...(sameAs.length > 0 ? { sameAs } : {}),
  };
}

export function breadcrumbNode(url: string, items: readonly BreadcrumbEntry[]) {
  return {
    '@type': 'BreadcrumbList',
    '@id': breadcrumbId(url),
    itemListElement: items.map((entry, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: entry.name,
      item: entry.url,
    })),
  };
}

export function itemListNode(
  id: string,
  { name, items }: { name?: string; items: readonly BreadcrumbEntry[] },
) {
  return {
    '@type': 'ItemList',
    '@id': id,
    ...(name ? { name } : {}),
    numberOfItems: items.length,
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      url: item.url,
    })),
  };
}

export function faqPageNode(
  url: string,
  htmlLang: string,
  entries: readonly { question: string; answer: string }[],
) {
  return {
    '@type': 'FAQPage',
    '@id': `${url}#faq`,
    inLanguage: htmlLang,
    mainEntity: entries.map((entry) => ({
      '@type': 'Question',
      name: entry.question,
      acceptedAnswer: { '@type': 'Answer', text: entry.answer },
    })),
  };
}

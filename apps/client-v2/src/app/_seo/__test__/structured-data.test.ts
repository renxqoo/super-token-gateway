import { expect, test } from 'vitest';
import { isRecord } from '../../../lib/validation';
import {
  serializeAboutStructuredData,
  serializeBlogIndexStructuredData,
  serializeHomeStructuredData,
  serializeLegalStructuredData,
  serializeModelsCatalogStructuredData,
  serializePricingStructuredData,
} from '../structured-data';
import { publishedHomeFixture } from '../../../modules/home/testing';
import { publishedModelViewFixture } from '../../../modules/models/testing';
import { publishedSiteFixture } from '../../../modules/site/testing';
import { createBlogSummary } from '../../../modules/blog/testing';

function parseGraph(serialized: string | null) {
  if (!serialized) throw new Error('Expected serialized JSON-LD');
  const parsed: unknown = JSON.parse(serialized);
  if (!isRecord(parsed) || !Array.isArray(parsed['@graph']))
    throw new Error('Expected JSON-LD graph');
  expect(parsed['@context']).toBe('https://schema.org');
  return parsed['@graph'].map((entry: unknown) => {
    if (!isRecord(entry)) throw new Error('Expected JSON-LD node');
    return entry;
  });
}

test('home structured data publishes WebSite SearchAction, Organization, WebPage, FAQPage, HowTo, and ItemList', () => {
  const home = publishedHomeFixture();
  const site = publishedSiteFixture();
  const model = publishedModelViewFixture();
  const raw = serializeHomeStructuredData({
    home,
    starterModels: [model],
    site,
    locale: 'en',
    htmlLang: 'en',
    origin: 'https://oneaster.test',
  });
  const graph = parseGraph(raw);
  const types = graph.map((node) => node['@type']);
  expect(types).toEqual(
    expect.arrayContaining(['WebSite', 'Organization', 'WebPage', 'FAQPage', 'HowTo', 'ItemList']),
  );
  const website = graph.find((node) => node['@type'] === 'WebSite');
  expect(website).toMatchObject({
    url: 'https://oneaster.test/',
    inLanguage: 'en',
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: 'https://oneaster.test/models?search={search_term_string}',
      },
    },
  });
  expect(
    serializeHomeStructuredData({
      home: { ...home, seo: { ...home.seo, allowIndex: false } },
      starterModels: [],
      site,
      locale: 'en',
      htmlLang: 'en',
      origin: 'https://oneaster.test',
    }),
  ).toBeNull();
});

test('models catalog, pricing, blog index, about, and legal serializers emit valid escaped graphs', () => {
  const model = publishedModelViewFixture();
  const catalogGraph = parseGraph(
    serializeModelsCatalogStructuredData({
      origin: 'https://oneaster.test',
      locale: 'zh',
      htmlLang: 'zh-CN',
      title: '模型 <script>',
      description: 'AI models',
      models: [model],
    }),
  );
  expect(catalogGraph.map((node) => node['@type'])).toEqual([
    'CollectionPage',
    'BreadcrumbList',
    'ItemList',
  ]);
  const pricingRaw = serializePricingStructuredData({
    origin: 'https://oneaster.test',
    locale: 'en',
    htmlLang: 'en',
    title: 'Pricing',
    description: 'Token pricing',
    home: publishedHomeFixture(),
  });
  expect(parseGraph(pricingRaw).map((node) => node['@type'])).toEqual([
    'WebPage',
    'BreadcrumbList',
    'FAQPage',
  ]);
  const blogRaw = serializeBlogIndexStructuredData({
    origin: 'https://oneaster.test',
    locale: 'en',
    htmlLang: 'en',
    title: 'Blog',
    description: 'Engineering notes',
    homeLabel: 'Home',
    posts: [createBlogSummary(1)],
  });
  expect(parseGraph(blogRaw).map((node) => node['@type'])).toEqual([
    'Blog',
    'BreadcrumbList',
    'ItemList',
  ]);
  const aboutRaw = serializeAboutStructuredData({
    origin: 'https://oneaster.test',
    locale: 'en',
    htmlLang: 'en',
    title: 'About',
    description: 'Meet the team',
    site: publishedSiteFixture(),
  });
  expect(parseGraph(aboutRaw).map((node) => node['@type'])).toEqual([
    'AboutPage',
    'Organization',
    'BreadcrumbList',
  ]);
  const legalRaw = serializeLegalStructuredData({
    origin: 'https://oneaster.test',
    slug: 'terms',
    title: 'Terms </script>',
    updatedAt: '2026-11-09T00:00:00.000Z',
    allowIndex: true,
  });
  expect(legalRaw).not.toContain('<');
  expect(parseGraph(legalRaw).map((node) => node['@type'])).toEqual(['WebPage', 'BreadcrumbList']);
});

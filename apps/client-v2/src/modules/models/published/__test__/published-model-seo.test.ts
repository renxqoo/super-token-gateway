import { isRecord } from '../../../../lib/validation';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { publishedModelMetadata, serializePublishedModelStructuredData } from '../../server';
import { parsePublishedModel } from '../../service/cms/parse-published-model.server';
import { publishedModelFixture, publishedMediaFixture } from '../../testing/published-model';
import { modelPageFixture } from '../../../model-content/testing';
beforeEach(() => vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://content.oneaster.test'));
afterEach(() => vi.unstubAllEnvs());

function modelFixture() {
  return parsePublishedModel(publishedModelFixture(), { locale: 'en', slug: 'demo-orion-text-v1' });
}
test('published SEO images appear in Open Graph and Twitter metadata', () => {
  const source = publishedModelFixture();
  if (!isRecord(source.seo)) throw new Error('Expected model SEO fixture');
  source.seo = {
    ...source.seo,
    image: { ...publishedMediaFixture(), url: 'https://cdn.example/model.webp' },
  };
  const model = parsePublishedModel(source, { locale: 'en', slug: 'demo-orion-text-v1' });
  const metadata = publishedModelMetadata(model, 'en', {
    origin: 'https://oneaster.test',
    languages: [{ code: 'en', htmlLang: 'en' }],
  });
  expect(metadata.openGraph?.images).toEqual([
    expect.objectContaining({ url: 'https://cdn.example/model.webp' }),
  ]);
  expect(metadata.twitter?.images).toEqual([
    expect.objectContaining({ url: 'https://cdn.example/model.webp' }),
  ]);
});
test('cn model structured data uses a Chinese language tag and retains cn breadcrumb URLs', () => {
  const serialized = serializePublishedModelStructuredData(modelFixture(), 'cn', {
    origin: 'https://oneaster.test',
    htmlLang: 'zh-CN',
  });
  expect(serialized).toContain('"inLanguage":"zh-CN"');
  expect(serialized).not.toContain('"inLanguage":"cn"');
  expect(serialized).toContain('https://oneaster.test/cn/models/demo-orion-text-v1');
  expect(serialized).toContain('"item":"https://oneaster.test/cn"');
});

function documentedModel(kind: 'unconfirmed' | 'reference' | 'own-confirmed') {
  const documentation = modelPageFixture({
    slug: 'demo-orion-text-v1',
    modelId: 'local-demo/demo-orion-text-v1',
    pricing: {
      kind,
      note: 'Editorial pricing does not establish an executable gateway offer.',
      sourceLabel: 'Published pricing evidence',
      sourceUrl: 'https://pricing.example/model',
      observedAt: '2026-10-23',
      rows:
        kind === 'unconfirmed'
          ? []
          : [
              {
                label: 'Reference image',
                amount: 3,
                currency: 'USD',
                unitCode: 'image',
                unit: 'image',
                unitQuantity: 1,
                conditions: 'Editorial reference.',
              },
            ],
    },
  });
  return { ...modelFixture(), documentation };
}

test('preview metadata does not leak published canonical or language alternates', () => {
  const model = modelFixture();
  const metadata = publishedModelMetadata(model, 'en', {
    languages: [
      { code: 'en', htmlLang: 'en' },
      { code: 'zh', htmlLang: 'zh' },
    ],
    origin: 'https://oneaster.test',
    preview: true,
  });
  expect(metadata).not.toHaveProperty('alternates');
  expect(metadata).not.toHaveProperty('openGraph');
  expect(metadata.robots).toEqual({ index: false, follow: false });
  expect(metadata.referrer).toBe('no-referrer');
});

function structured(model = modelFixture(), locale = 'en') {
  const serialized = serializePublishedModelStructuredData(model, locale, {
    origin: 'https://oneaster.test',
    htmlLang: locale,
  });
  if (serialized === null) throw new Error('Expected published structured data');
  const data: unknown = JSON.parse(serialized);
  if (!isRecord(data) || !Array.isArray(data['@graph']))
    throw new Error('Invalid structured graph');
  return {
    serialized,
    graph: data['@graph'].map((entry: unknown) => {
      if (!isRecord(entry)) throw new Error('Invalid structured node');
      return entry;
    }),
  };
}

test('JSON-LD cannot terminate its script element and preserves CMS text after JSON parsing', () => {
  const model = modelFixture();
  const payload = '</script><script>alert("test")</script>\u2028\u2029';
  model.seo.title = payload;
  model.faq = [{ question: payload, answer: payload, sourceUrl: null }];
  const { serialized, graph } = structured(model);
  expect(serialized).not.toContain('<');
  expect(serialized).not.toContain('\u2028');
  expect(serialized).not.toContain('\u2029');
  expect(graph[0].name).toBe(payload);
  expect(graph[2].mainEntity).toEqual([
    { '@type': 'Question', name: payload, acceptedAnswer: { '@type': 'Answer', text: payload } },
  ]);
});

test('JSON-LD uses main canonical model URLs and the visible localized FAQ without incomplete entries', () => {
  const model = modelFixture();
  model.name = '繁體中文模型';
  model.faq = [
    { question: '目前可以使用嗎？', answer: '請查閱控制台目前的模型目錄。', sourceUrl: null },
    { question: ' ', answer: 'Incomplete question', sourceUrl: null },
    { question: 'Incomplete answer', answer: ' ', sourceUrl: null },
  ];
  const { graph } = structured(model, 'zh-TW');
  expect(graph[0]).toMatchObject({
    '@type': 'WebPage',
    url: 'https://oneaster.test/zh-TW/models/demo-orion-text-v1',
    inLanguage: 'zh-TW',
  });
  expect(graph[1]).toMatchObject({
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'OneAster', item: 'https://oneaster.test/zh-TW' },
      {
        '@type': 'ListItem',
        position: 2,
        name: 'Models',
        item: 'https://oneaster.test/zh-TW/models',
      },
      {
        '@type': 'ListItem',
        position: 3,
        name: '繁體中文模型',
        item: 'https://oneaster.test/zh-TW/models/demo-orion-text-v1',
      },
    ],
  });
  expect(graph[2]).toMatchObject({
    '@type': 'FAQPage',
    inLanguage: 'zh-TW',
    mainEntity: [
      {
        '@type': 'Question',
        name: '目前可以使用嗎？',
        acceptedAnswer: { '@type': 'Answer', text: '請查閱控制台目前的模型目錄。' },
      },
    ],
  });
});

test('an empty visible FAQ creates no FAQPage, reference-price Offer or rating', () => {
  const model = modelFixture();
  model.faq = [];
  const { serialized, graph } = structured(model);
  expect(graph.map((entry) => entry['@type'])).toEqual(['WebPage', 'BreadcrumbList']);
  expect(graph[0]).not.toHaveProperty('hasPart');
  const keys: string[] = [];
  JSON.parse(serialized, (key, value: unknown) => {
    keys.push(key);
    return value;
  });
  for (const key of ['offers', 'price', 'aggregateRating', 'review', 'ratingValue'])
    expect(keys).not.toContain(key);
});

test.each(['unconfirmed', 'reference', 'own-confirmed'] as const)(
  '%s supplemental pricing cannot publish an Offer, rating or review for the real model',
  (kind) => {
    const model = documentedModel(kind);
    model.faq = [];
    const { serialized, graph } = structured(model);
    expect(graph.map((entry) => entry['@type'])).toEqual(['WebPage', 'BreadcrumbList']);
    const keys: string[] = [];
    JSON.parse(serialized, (key, value: unknown) => {
      keys.push(key);
      return value;
    });
    for (const key of ['offers', 'price', 'aggregateRating', 'review', 'ratingValue'])
      expect(keys).not.toContain(key);
  },
);

test('supplement SEO and classification artwork cannot override the published parent metadata', () => {
  const model = documentedModel('reference');
  if (!model.documentation) throw new Error('Expected published supplementary documentation');
  model.documentation.seo = {
    title: 'Supplement-only title',
    description: 'Supplement-only description',
    noindex: true,
    imageUrl: 'https://illustrations.example/reference.webp',
  };
  const metadata = publishedModelMetadata(model, 'en', {
    languages: [
      { code: 'en', htmlLang: 'en' },
      { code: 'zh', htmlLang: 'zh' },
    ],
    origin: 'https://oneaster.test',
  });
  expect(metadata.title).toEqual({ absolute: 'Local Demo Orion | OneAster' });
  expect(metadata.robots).toEqual({
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
      'max-video-preview': -1,
    },
  });
  expect(metadata.alternates?.canonical).toBe('https://oneaster.test/models/demo-orion-text-v1');
  expect(JSON.stringify(metadata)).not.toContain('Supplement-only');
  expect(JSON.stringify(metadata)).not.toContain('https://illustrations.example/reference.webp');
  expect(JSON.stringify(metadata)).not.toContain('/assets/model-artwork/');
});

test('invalid modification dates are omitted rather than published as structured metadata', () => {
  const model = modelFixture();
  model.contentUpdatedAt = 'not-a-date';
  expect(structured(model).graph[0]).not.toHaveProperty('dateModified');
});

test('preview and missing public origin cannot output published structured data', () => {
  const model = modelFixture();
  expect(
    serializePublishedModelStructuredData(model, 'en', {
      origin: 'https://oneaster.test',
      htmlLang: 'en',
      preview: true,
    }),
  ).toBeNull();
  expect(
    serializePublishedModelStructuredData(model, 'en', { origin: null, htmlLang: 'en' }),
  ).toBeNull();
  expect(
    publishedModelMetadata(model, 'en', {
      languages: [
        { code: 'en', htmlLang: 'en' },
        { code: 'zh', htmlLang: 'zh' },
      ],
      origin: 'https://oneaster.test',
    }).alternates?.canonical,
  ).toBe('https://oneaster.test/models/demo-orion-text-v1');
});

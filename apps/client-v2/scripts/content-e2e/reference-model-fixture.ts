import { modelPageFixture } from '../../src/modules/model-content/testing';
import type { ModelLocale, PlaygroundField } from '../../src/modules/model-content';
import { publishedModels } from './content-fixtures';

const slug = 'cms-reference-only-v1';

const structuredFields: PlaygroundField[] = [
  { name: 'note', label: 'Note', type: 'text', required: false },
  { name: 'messages', label: 'Messages', type: 'array', required: false, min: 1, max: 2 },
  { name: 'metadata', label: 'Metadata', type: 'object', required: false, min: 1, max: 2 },
];

function referenceDocumentation(locale: ModelLocale) {
  const page = modelPageFixture({
    slug,
    locale,
    modelId: 'MiniMax-M3.1-Flash',
    modelName: 'CMS reference fixture',
    category: 'text',
    serviceStatus: 'available',
    statusNote: 'Static editorial reference.',
    publishedTranslations: (['en', 'ar'] as const).map((code) => ({ locale: code, slug })),
  });
  page.variants.push({
    key: 'compact',
    label: 'Compact',
    modelId: 'provider/compact-v1',
    description: 'Exactly two items with standard quality.',
    inputConstraints: [
      { field: 'count', min: 2, max: 2 },
      { field: 'quality', required: true, allowedValues: ['standard'] },
    ],
  });
  page.playground.fields[2].options?.push({ label: 'High', value: 'high' });
  page.playground.fields.push(...structuredFields);
  page.examples = [
    {
      key: 'editorial',
      variantKey: 'standard',
      title: 'Saved editorial example',
      description: 'Published static material.',
      prompt: 'Editorial sample prompt',
      mediaType: 'text',
      outputText: 'Saved editorial response, never newly generated.',
      provenance: { kind: 'illustration', sourceLabel: 'Editorial source' },
      settings: { count: 3, quality: 'high', sound: true },
    },
  ];
  page.publicSources = [
    { label: 'Published source', url: 'https://example.com/reference', checkedAt: page.updatedAt },
  ];
  return page;
}

export function referenceModelFixture(pathname: string, locale: string, british: boolean) {
  if (pathname !== `/v1/public/models/${slug}` || (locale !== 'en' && locale !== 'ar')) return null;
  const [base] = publishedModels(locale, british);
  return {
    ...base,
    id: '00000000-0000-4000-8000-000000009001',
    versionId: '00000000-0000-4000-8000-000000009002',
    slug,
    title: 'CMS reference fixture',
    content: { ...base.content, sources: referenceSources(base.updatedAt) },
    presentation: { ...base.presentation, featured: false },
    seo: { ...base.seo, allowIndex: false, canonicalPath: `/${locale}/models/${slug}` },
    translations: ['en', 'ar'].map((code) => ({
      locale: code,
      slug,
      canonicalPath: `/${code}/models/${slug}`,
      updatedAt: base.updatedAt,
      allowIndex: false,
    })),
    parameterReference: referenceParameters(locale),
    showcase: [
      {
        id: '00000000-0000-4000-8000-000000000701',
        key: 'editorial',
        title: 'Saved editorial example',
        description: 'Published static material.',
        usage: 'preview',
        previewContext: {
          prompt: 'Editorial sample prompt',
          settings: { prompt: 'Editorial sample prompt', count: 3, quality: 'high', sound: true },
        },
        recipe: null,
        recipeHash: null,
        reuseNotice: null,
        mediaType: 'text',
        media: null,
        poster: null,
        alt: '',
        outputText: 'Saved editorial response, never newly generated.',
        provenance: {
          kind: 'illustration',
          sourceLabel: 'Editorial source',
          sourceUrl: null,
          createdAt: null,
        },
      },
    ],
  };
}

function referenceParameters(locale: ModelLocale) {
  const page = referenceDocumentation(locale);
  return {
    fields: page.playground.fields,
    defaultScenarioKey: 'standard',
    scenarios: page.variants.map((variant) => ({
      key: variant.key,
      title: variant.label,
      description: variant.description,
      values: {
        prompt: 'A calm ocean',
        count: variant.key === 'compact' ? 2 : 1,
        quality: 'standard',
        sound: false,
      },
      ...(variant.inputConstraints ? { inputConstraints: variant.inputConstraints } : {}),
    })),
  };
}

function referenceSources(updatedAt: string) {
  return [
    {
      title: 'Published source',
      url: 'https://example.com/reference',
      kind: 'first-party',
      accessedAt: updatedAt,
      supports: ['facts'],
    },
  ];
}

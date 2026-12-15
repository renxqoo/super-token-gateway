import fixture from './published-model.json';

export function publishedModelFixture(): Record<string, unknown> {
  return structuredClone(fixture);
}

export function publishedPathFixture(locale = 'en', slug = 'demo-orion-text-v1') {
  return {
    locale,
    slug,
    canonicalPath: `/${locale}/models/${slug}`,
    updatedAt: '2026-10-22T16:10:43.216Z',
    allowIndex: true,
  };
}

export function publishedEnvelopeFixture(data: Record<string, unknown>, locale = 'en') {
  if (data.model)
    data = { related: [], variants: [], comparisons: [], comparisonDimensions: [], ...data };
  return { contractVersion: 'oneaster-public.v3' as const, locale, revision: 'a'.repeat(64), data };
}

export function publishedPageFixture<T>(
  models: T[],
  { page = 1, limit = 20, totalDocs = models.length } = {},
) {
  return {
    models: models.map((value) => {
      if (!value || typeof value !== 'object') return value;
      return publishedCardFixture(Object.fromEntries(Object.entries(value)));
    }),
    pagination: {
      page,
      pageSize: limit,
      total: totalDocs,
      totalPages: Math.ceil(totalDocs / limit),
    },
    facets: {
      categories: [],
      developers: [],
      tasks: [],
      inputs: [],
      outputs: [],
      capabilities: [],
    },
  };
}

export function publishedMediaFixture(id = '00000000-0000-4000-8000-000000000301') {
  return {
    bindingId: id,
    mediaDocumentId: '00000000-0000-4000-8000-000000000302',
    url: `/v1/public/media/${id}`,
    mimeType: 'image/png',
    bytes: 100,
    digest: 'a'.repeat(64),
    width: 32,
    height: 32,
    alt: 'Published artwork',
  };
}

export function publishedViewPageFixture<T>(
  docs: T[],
  { page = 1, limit = 20, totalDocs = docs.length } = {},
) {
  const totalPages = Math.ceil(totalDocs / limit);
  return {
    docs,
    page,
    limit,
    totalDocs,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
    facets: {
      locale: 'en',
      categories: [],
      developers: [],
      tasks: [],
      inputModalities: [],
      outputModalities: [],
      capabilities: [],
    },
  };
}

export function publishedRecordFixture(data: unknown, extras: Record<string, unknown> = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000501',
    versionId: '00000000-0000-4000-8000-000000000502',
    publishedAt: '2026-10-23T00:00:00.000Z',
    updatedAt: '2026-10-23T00:00:00.000Z',
    data,
    media: {},
    relations: {},
    seo: { title: 'Home', description: 'Description', canonicalPath: '/en', allowIndex: true },
    translations: [
      {
        locale: 'en',
        canonicalPath: '/en',
        allowIndex: true,
        updatedAt: '2026-10-23T00:00:00.000Z',
      },
    ],
    ...extras,
  };
}

export function publishedParameterReferenceFixture() {
  return {
    fields: [
      {
        id: '00000000-0000-4000-8000-000000000702',
        name: 'prompt',
        label: 'Prompt',
        type: 'textarea',
        required: true,
        defaultValue: 'A calm ocean',
      },
      {
        name: 'count',
        label: 'Count',
        type: 'number',
        required: false,
        defaultValue: 1,
        min: 1,
        max: 4,
        step: 1,
      },
    ],
    scenarios: [
      {
        id: '00000000-0000-4000-8000-000000000703',
        key: 'standard',
        title: 'Standard',
        description: 'Published scenario',
        values: { prompt: 'A calm ocean', count: 1 },
      },
    ],
    defaultScenarioKey: 'standard',
  };
}

export function publishedCardFixture(model = publishedModelFixture()): Record<string, unknown> {
  const excluded = new Set([
    'requestExamples',
    'integrationGuide',
    'specificationRows',
    'parameterReference',
    'content',
    'showcase',
    'presentation',
    'media',
    'relations',
    'seo',
    'translations',
  ]);
  return Object.fromEntries(Object.entries(model).filter(([key]) => !excluded.has(key)));
}

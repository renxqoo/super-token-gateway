import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { isRecord } from '../../../../../lib/validation';
import { ContentReadError, readPublicEnvelope } from '../../../../../lib/content/server';
import {
  publishedModelFixture,
  publishedEnvelopeFixture,
  publishedPageFixture,
  publishedPathFixture,
  publishedMediaFixture,
} from '../../../testing/published-model';
import {
  getPublishedModel,
  getPublishedModels,
  getPublishedModelPage,
} from '../read-published-models.server';
import { readPublishedModelsQuery } from '../published-model-query.server';

vi.mock('../../../../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readPublicEnvelope: vi.fn(),
}));
beforeEach(() => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.media.example');
  vi.mocked(readPublicEnvelope).mockReset();
});
afterEach(() => vi.unstubAllEnvs());
function detail(model = publishedModelFixture(), related: unknown[] = []) {
  return publishedEnvelopeFixture({ model, related });
}
function change(path: string, value: unknown) {
  const model = publishedModelFixture();
  const parts = path.split('.');
  let target = model;
  for (const part of parts.slice(0, -1)) {
    const nested = target[part];
    if (!isRecord(nested)) throw new Error('Missing fixture record');
    target = nested;
  }
  const last = parts.at(-1);
  if (!last) throw new Error('Missing fixture field');
  target[last] = value;
  return model;
}

test('new CMS detail keeps UUID, slug and exact Core identity separate with real translations and saved samples', async () => {
  vi.mocked(readPublicEnvelope).mockResolvedValue(detail());
  const model = await getPublishedModel('en', 'demo-orion-text-v1');
  expect(readPublicEnvelope).toHaveBeenCalledOnce();
  const [[path, query, signal]] = vi.mocked(readPublicEnvelope).mock.calls;
  expect(path).toBe('/v1/public/models/demo-orion-text-v1');
  expect(query).toEqual({ locale: 'en' });
  expect(signal).toBeUndefined();
  expect(model.id).toBe('00000000-0000-4000-8000-000000000001');
  expect(model.modelId).toBe('local-demo/demo-orion-text-v1');
  expect(model.name).toBe('Local Demo Orion');
  expect(model.specifications).toEqual({
    maxImagesPerRequest: null,
    videoMaxResolution: null,
    videoMaxDurationSeconds: null,
    dimensions: null,
    maxInputTokens: null,
    sampleRateHz: null,
    audioMaxDurationSeconds: null,
    languages: [],
    contextWindowTokens: 32000,
    maxOutputTokens: 4096,
    parameterCountBillions: null,
    licenseName: null,
    licenseUrl: null,
  });
  expect(model.showcase[0]).toMatchObject({
    mediaType: 'text',
    previewContext: { prompt: '  Hello\n' },
    outputText: 'Hello!',
  });
  expect(model.sources.facts[0]?.title).toBe(
    'Local integration fixture, not a real model specification',
  );
  expect(model.translations.map((entry) => entry.locale)).toEqual(['en', 'zh']);
  expect(model.requestExamples[0]?.flowKey).toBe('chat.json');
  expect(model).not.toHaveProperty('inputPrice');
});

test('a published image resolution ceiling survives detail parsing without adding generation settings', async () => {
  vi.mocked(readPublicEnvelope).mockResolvedValue(
    detail(change('specifications.image', { maxResolution: '4K' })),
  );
  const model = await getPublishedModel('en', 'demo-orion-text-v1');
  expect(model.specifications.imageMaxResolution).toBe('4K');
  expect(
    model.documentation?.playground.fields.some((field) => field.name === 'resolution'),
  ).not.toBe(true);
});

test.each([
  ['id', 1],
  ['specifications.image', { maxResolution: 4096 }],
  ['versionId', ''],
  ['slug', 'other-model'],
  ['title', ' '],
  ['modelId', ' key'],
  ['modelId', 'key\n'],
  ['modelId', '模'.repeat(67)],
  ['technicalCapabilities.tasks', ['invented-task']],
  ['technicalCapabilities.tasks', ['chat', 'chat']],
  ['technicalCapabilities.inputs', ['pdf']],
  ['technicalCapabilities.outputs', 'text'],
  ['technicalCapabilities.features', ['web-browsing']],
  ['presentation.featured', 'true'],
  ['presentation.sortOrder', Infinity],
  ['updatedAt', 'yesterday'],
  ['updatedAt', '2026-02-30T00:00:00Z'],
  ['officialUrl', '/%2e%2e/private'],
  ['officialUrl', '/%zz'],
  ['officialUrl', 'https://name:secret@example.com'],
  ['specifications.text.contextWindowTokens', 1.5],
  ['specifications.text.contextWindowTokens', 0],
  ['logo', { url: 'javascript:alert(1)' }],
  ['content.overview', { version: 1, children: [{ type: 'html', html: '<script>bad</script>' }] }],
  ['content.faq', [{ question: 'Safe?', answer: 'No', sourceUrl: '//evil.example' }]],
  ['defaultBindingKey', 'missing'],
  ['requestExamples', null],
  ['contentLocales', ['zh']],
  ['parameterReference', undefined],
  ['platformAccess', 'invented'],
  ['showcase', {}],
  ['relations', []],
] as const)('rejects malformed new-model %s field', async (path, value) => {
  vi.mocked(readPublicEnvelope).mockResolvedValue(detail(change(path, value)));
  await expect(getPublishedModel('en', 'demo-orion-text-v1')).rejects.toMatchObject({
    reason: 'invalid-response',
  });
});

test('regression: retired CMS document relations cannot satisfy model content', async () => {
  const id = '00000000-0000-4000-8000-000000000003';
  vi.mocked(readPublicEnvelope).mockResolvedValue(
    detail(
      change('relations', {
        [`documents:${id}`]: {
          id,
          collection: 'documents',
          title: 'Getting started',
          url: '/en/docs/getting-started',
        },
      }),
    ),
  );
  await expect(getPublishedModel('en', 'demo-orion-text-v1')).rejects.toMatchObject({
    reason: 'invalid-response',
  });
});

test.each([
  'https://evil.example/en/models/demo-orion-text-v1',
  '//evil.example',
  '/en/models/../private',
  '/zh/models/demo-orion-text-v1',
  '/en/models/other-model',
])('rejects canonical path %s', async (canonicalPath) => {
  vi.mocked(readPublicEnvelope).mockResolvedValue(
    detail(change('seo.canonicalPath', canonicalPath)),
  );
  await expect(getPublishedModel('en', 'demo-orion-text-v1')).rejects.toMatchObject({
    reason: 'invalid-response',
  });
});

test.each(
  [
    [],
    [publishedPathFixture('zh')],
    [publishedPathFixture(), publishedPathFixture()],
    [publishedPathFixture(), publishedPathFixture('zh', 'another')],
    [{ ...publishedPathFixture(), allowIndex: false }],
  ].map((translations) => ({ translations })),
)(
  'translation relations cannot invent, duplicate or contradict the current publication',
  async ({ translations }) => {
    vi.mocked(readPublicEnvelope).mockResolvedValue(detail(change('translations', translations)));
    await expect(getPublishedModel('en', 'demo-orion-text-v1')).rejects.toMatchObject({
      reason: 'invalid-response',
    });
  },
);

test.each(['not-found', 'rejected', 'unavailable', 'invalid-response', 'configuration'] as const)(
  'preserves upstream %s without fallback',
  async (reason) => {
    vi.mocked(readPublicEnvelope).mockRejectedValue(new ContentReadError(reason));
    await expect(getPublishedModel('en', 'demo-orion-text-v1')).rejects.toMatchObject({ reason });
  },
);

test('catalog cards, facets and pagination come from the same aggregate with encoded AND controls', async () => {
  vi.mocked(readPublicEnvelope).mockResolvedValue(
    publishedEnvelopeFixture(publishedPageFixture([], { page: 3, limit: 1, totalDocs: 2 })),
  );
  const result = await getPublishedModels('en', {
    search: 'Literal%_word',
    developer: '00000000-0000-4000-8000-000000000201',
    page: 3,
    limit: 1,
    sort: 'name',
    task: 'coding',
    input: 'text',
    output: 'text',
    capability: 'tool-use',

    category: 'text',
  });
  expect(result).toMatchObject({
    docs: [],
    hasPrevPage: true,
    hasNextPage: false,
    facets: { categories: [] },
  });
  expect(readPublicEnvelope).toHaveBeenCalledWith(
    '/v1/public/models',
    {
      locale: 'en',
      q: 'Literal%_word',
      developer: '00000000-0000-4000-8000-000000000201',
      page: 3,
      pageSize: 1,
      sort: 'title',
      task: 'coding',
      input: 'text',
      output: 'text',
      capability: 'tool-use',

      category: 'text',
    },
    undefined,
  );
});

test('empty catalogs stay empty; duplicate identities, wrong counts and inconsistent related models fail', async () => {
  vi.mocked(readPublicEnvelope).mockResolvedValueOnce(
    publishedEnvelopeFixture(publishedPageFixture([])),
  );
  await expect(getPublishedModels('en')).resolves.toMatchObject({ docs: [], totalPages: 0 });
  vi.mocked(readPublicEnvelope).mockResolvedValueOnce(
    publishedEnvelopeFixture(
      publishedPageFixture([publishedModelFixture(), publishedModelFixture()]),
    ),
  );
  await expect(getPublishedModels('en')).rejects.toMatchObject({ reason: 'invalid-response' });
  const page = publishedPageFixture([publishedModelFixture()]);
  page.pagination.totalPages = 2;
  vi.mocked(readPublicEnvelope).mockResolvedValueOnce(publishedEnvelopeFixture(page));
  await expect(getPublishedModels('en')).rejects.toMatchObject({ reason: 'invalid-response' });
  vi.mocked(readPublicEnvelope).mockResolvedValueOnce(
    detail(publishedModelFixture(), [publishedModelFixture()]),
  );
  await expect(getPublishedModelPage('en', 'demo-orion-text-v1')).rejects.toMatchObject({
    reason: 'invalid-response',
  });
});

test.each([
  { page: '0' },
  { limit: '101' },
  { page: '1.5' },
  { page: '9007199254740991', limit: '2' },
  { page: ['1', '2'] },
  { featured: 'yes' },
  { sort: 'input-asc' },
  { task: 'invalid' },
  { input: 'pdf' },
  { capability: 'agentic' },
  { category: 'invalid category' },
  { availableOnly: 'yes' },
  { where: 'private' },
])('invalid catalog URL query never reaches upstream', (query) => {
  expect(() => readPublishedModelsQuery(query)).toThrow(ContentReadError);
  expect(readPublicEnvelope).not.toHaveBeenCalled();
});

test('public media is resolved through its published binding and never through the frontend API', async () => {
  const model = publishedModelFixture();
  model.logo = publishedMediaFixture();
  vi.mocked(readPublicEnvelope).mockResolvedValue(detail(model));
  expect((await getPublishedModel('en', 'demo-orion-text-v1')).logo?.url).toBe(
    'https://cms.media.example/v1/public/media/00000000-0000-4000-8000-000000000301',
  );
});

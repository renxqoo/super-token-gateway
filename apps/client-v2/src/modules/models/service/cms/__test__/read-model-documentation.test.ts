import { RequestCookiesAdapter } from 'next/dist/server/web/spec-extension/adapters/request-cookies';
import { RequestCookies } from 'next/dist/compiled/@edge-runtime/cookies';
import { cookies } from 'next/headers';
import { beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError } from '../../../../../lib/content/server';
import {
  publishedModelFixture,
  publishedCardFixture,
  publishedEnvelopeFixture,
} from '../../../testing/published-model';
import { parsePublishedModel } from '../parse-published-model.server';
import { getPublishedModelPage } from '../read-published-models.server';
import { readModelPreviewResponse } from '../read-model-preview-response.server';
import { readModelPage, readModelPreviewPage } from '../read-model-documentation.server';
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('../read-published-models.server', async (original) => ({
  ...(await original<object>()),
  getPublishedModelPage: vi.fn(),
}));
vi.mock('../read-model-preview-response.server', () => ({ readModelPreviewResponse: vi.fn() }));
const slug = 'demo-orion-text-v1';
const grant = 'opaque-grant-'.padEnd(64, 'g');
function cookie(value?: string) {
  vi.mocked(cookies).mockResolvedValue(
    RequestCookiesAdapter.seal(
      new RequestCookies(new Headers(value ? { Cookie: `oneaster.content-preview=${value}` } : {})),
    ),
  );
}
function preview(model = publishedModelFixture()) {
  const draft = { ...model, translations: [], seo: { ...Object(model.seo), allowIndex: false } };
  return {
    value: publishedEnvelopeFixture({
      model: draft,
      related: [],
      variants: [],
      comparisons: [],
      comparisonDimensions: [],
    }),
    expiresAt: new Date(Date.now() + 600000).toISOString(),
    maxAge: 600,
  };
}

beforeEach(() => {
  vi.mocked(getPublishedModelPage)
    .mockReset()
    .mockResolvedValue({
      model: parsePublishedModel(publishedModelFixture(), { locale: 'en', slug }),
      related: [],
      variants: [],
      comparisons: [],
      comparisonDimensions: [],
    });
  vi.mocked(readModelPreviewResponse).mockReset().mockResolvedValue(preview());
  cookie();
});

test('public body and metadata share one page read without an independent documentation protocol', async () => {
  expect(await readModelPage('en', slug)).toMatchObject({
    preview: false,
    model: { slug, modelId: 'local-demo/demo-orion-text-v1' },
  });
  expect(getPublishedModelPage).toHaveBeenCalledExactlyOnceWith('en', slug);
  expect(readModelPreviewResponse).not.toHaveBeenCalled();
});

test('an explicit null parameter reference preserves the published model and its saved showcase', async () => {
  const model = publishedModelFixture();
  model.parameterReference = null;
  vi.mocked(getPublishedModelPage).mockResolvedValue({
    model: parsePublishedModel(model, { locale: 'en', slug }),
    related: [],
    variants: [],
    comparisons: [],
    comparisonDimensions: [],
  });
  expect(await readModelPage('en', slug)).toMatchObject({
    preview: false,
    model: { documentation: null, showcase: [expect.objectContaining({ outputText: 'Hello!' })] },
  });
});

test.each(['short', 'a b'.repeat(30), 'x'.repeat(1025)])(
  'malformed local grant %s never reaches CMS',
  async (value) => {
    cookie(value);
    expect((await readModelPage('en', slug)).preview).toBe(false);
    expect(readModelPreviewResponse).not.toHaveBeenCalled();
  },
);

test('an authorized full-model draft does not require an already-published parent or reuse public content', async () => {
  cookie(grant);
  const model = publishedModelFixture();
  model.title = 'Draft title';
  model.modelId = 'Draft/Exact-Core-Key';
  vi.mocked(readModelPreviewResponse).mockResolvedValue(preview(model));
  expect(await readModelPage('en', slug)).toMatchObject({
    preview: true,
    model: { name: 'Draft title', modelId: 'Draft/Exact-Core-Key' },
  });
  expect(readModelPreviewResponse).toHaveBeenCalledWith({ slug, locale: 'en' }, grant);
  expect(getPublishedModelPage).not.toHaveBeenCalled();
});

test.each(['rejected', 'not-found'] as const)(
  'a %s grant cannot replace another public model',
  async (reason) => {
    cookie(grant);
    vi.mocked(readModelPreviewResponse).mockRejectedValue(new ContentReadError(reason));
    expect((await readModelPage('en', slug)).preview).toBe(false);
  },
);

test('private service failure does not silently substitute public examples for a draft', async () => {
  cookie(grant);
  vi.mocked(readModelPreviewResponse).mockRejectedValue(new ContentReadError('unavailable'));
  await expect(readModelPage('en', slug)).rejects.toMatchObject({ reason: 'unavailable' });
  expect(getPublishedModelPage).not.toHaveBeenCalled();
});

test.each([
  { contractVersion: 'other' },
  { locale: 'zh' },
  { revision: '' },
  {
    data: {
      model: { ...publishedModelFixture(), slug: 'another' },
      related: [],
      variants: [],
      comparisons: [],
      comparisonDimensions: [],
    },
  },
])('malformed or cross-scope draft projections are rejected', async (change) => {
  const response = preview();
  vi.mocked(readModelPreviewResponse).mockResolvedValue({
    ...response,
    value: { ...response.value, ...change },
  });
  await expect(readModelPreviewPage(slug, 'en', grant)).rejects.toMatchObject({
    reason: 'invalid-response',
  });
});

test('a grant expiring before projection completes cannot start a fresh preview', async () => {
  vi.mocked(readModelPreviewResponse).mockResolvedValue({
    ...preview(),
    expiresAt: new Date(Date.now() - 1).toISOString(),
  });
  await expect(readModelPreviewPage(slug, 'en', grant)).rejects.toMatchObject({
    reason: 'rejected',
  });
});

test('private related cards are validated within the authorized aggregate', async () => {
  const response = preview();
  response.value.data.related = [
    {
      ...publishedCardFixture(),
      id: '00000000-0000-4000-8000-000000000189',
      slug: 'related',
      reason: 'Similar model',
    },
  ];
  vi.mocked(readModelPreviewResponse).mockResolvedValue(response);
  expect((await readModelPreviewPage(slug, 'en', grant)).related[0]?.slug).toBe('related');
});

test('grant-authorized private DTO permits no public translations while public parsing remains strict', async () => {
  const model = publishedModelFixture();
  model.translations = [];
  model.seo = { ...Object(model.seo), allowIndex: false };
  vi.mocked(readModelPreviewResponse).mockResolvedValue(preview(model));
  expect((await readModelPreviewPage(slug, 'en', grant)).model.translations).toEqual([]);
  expect(() => parsePublishedModel(model, { locale: 'en', slug })).toThrow();
});

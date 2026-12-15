import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getLanguagePublication } from '../../../i18n/server';
import { getPublishedModel, readModelCatalog } from '../../models/server';
import { publishedModelViewFixture, remixShowcaseFixture } from '../../models/testing';
import { creationShowcaseResponse } from '../service/showcase.server';
import type { ModelShowcase } from '../../models';

vi.mock('../../../i18n/server', () => ({ getLanguagePublication: vi.fn() }));
vi.mock('../../models/server', async (original) => ({
  ...(await original<object>()),
  getPublishedModel: vi.fn(),
  readModelCatalog: vi.fn(),
}));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const bytes = readFileSync('scripts/content-e2e/fixtures/model.png');
const asset = {
  bindingId: id(10),
  mediaDocumentId: id(11),
  mimeType: 'image/png',
  bytes: bytes.length,
  digest: createHash('sha256').update(bytes).digest('hex'),
  width: 32,
  height: 32,
  alt: 'Original reference',
  url: 'https://untrusted.example/ignored.png',
};
let item: ModelShowcase;
function model() {
  return {
    ...publishedModelViewFixture(),
    id: id(1),
    revision: id(2),
    slug: 'test-image',
    modelId: 'nano-banana-pro',
    modelKind: 'image' as const,
    tasks: ['image-generation', 'image-editing'],
    inputModalities: ['text', 'image'],
    outputModalities: ['image'],
    requestExamples: [],
    showcase: [item],
  };
}
function request(reference = false, extra = '') {
  const query = new URLSearchParams({
    locale: 'en',
    modelSlug: 'test-image',
    versionId: id(2),
    showcaseId: item.id,
    ...(reference ? { referenceId: id(12) } : {}),
  });
  return new Request(
    `https://client.test/api/creation/${reference ? 'showcase-reference' : 'showcase'}?${query}${extra}`,
    { headers: { Cookie: 'private-cookie', Authorization: 'Bearer private-user' } },
  );
}
beforeEach(() => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example');
  item = remixShowcaseFixture({
    operation: 'image.edit',
    prompt: 'Original prompt',
    settings: { resolution: '1K', aspectRatio: '1:1' },
    references: [{ id: id(12), role: 'reference', media: asset.bindingId }],
  });
  item.assets[asset.bindingId] = asset;
  vi.mocked(getLanguagePublication).mockResolvedValue({
    defaultLocale: 'en',
    locales: [{ code: 'en', label: 'English', shortLabel: 'EN', htmlLang: 'en', direction: 'ltr' }],
  });
  vi.mocked(getPublishedModel).mockImplementation(() => Promise.resolve(model()));
  vi.mocked(readModelCatalog).mockResolvedValue({ status: 'unavailable' });
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(bytes, {
          headers: { 'Content-Type': 'image/png', 'Content-Length': String(bytes.length) },
        }),
      ),
    ),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('reference GET reads only the configured CMS binding and validates original bytes without forwarding private credentials', async () => {
  const response = await creationShowcaseResponse(request(true), true);
  expect(response.status).toBe(200);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(bytes));
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  const [[url, options]] = vi.mocked(fetch).mock.calls;
  expect(url instanceof Request ? url.url : url.toString()).toBe(
    `https://cms.example/v1/public/media/${asset.bindingId}`,
  );
  expect(options).toMatchObject({ redirect: 'manual', credentials: 'omit', cache: 'no-store' });
  expect(new Headers(options?.headers).has('authorization')).toBe(false);
  expect(new Headers(options?.headers).has('cookie')).toBe(false);
});
test.each(['&url=https://127.0.0.1/admin', '&locale=en', '&referenceId=bad'])(
  'reference GET rejects unknown or repeated query %s before fetching content',
  async (query) => {
    const response = await creationShowcaseResponse(request(true, query), true);
    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  },
);
test.each([false, true])(
  'both manifest and reference recheck the latest publication (%s)',
  async (reference) => {
    vi.mocked(getPublishedModel).mockResolvedValue({ ...model(), revision: id(3) });
    const response = await creationShowcaseResponse(request(reference), reference);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: { code: 'showcaseChanged' } });
    expect(fetch).not.toHaveBeenCalled();
  },
);
test('a preview never grants access to reference inputs', async () => {
  item = { ...item, usage: 'preview', recipe: null, recipeHash: null, reuseNotice: null };
  const response = await creationShowcaseResponse(request(true), true);
  expect(response.status).toBe(422);
  expect(fetch).not.toHaveBeenCalled();
});
test.each(['digest', 'mime', 'size', 'dimensions', 'redirect'] as const)(
  'invalid reference %s is rejected and the upstream body is released',
  async (failure) => {
    if (failure === 'digest') item.assets[asset.bindingId] = { ...asset, digest: '0'.repeat(64) };
    if (failure === 'dimensions') item.assets[asset.bindingId] = { ...asset, width: 33 };
    vi.mocked(fetch).mockResolvedValue(
      new Response(bytes, {
        status: failure === 'redirect' ? 302 : 200,
        headers: {
          'Content-Type': failure === 'mime' ? 'text/html' : 'image/png',
          'Content-Length': failure === 'size' ? '9000000' : String(bytes.length),
          ...(failure === 'redirect' ? { Location: 'http://127.0.0.1/admin' } : {}),
        },
      }),
    );
    expect((await creationShowcaseResponse(request(true), true)).status).toBe(502);
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);
test('Core failure keeps the public artwork and reports unknown capability and rates instead of a fake zero price', async () => {
  const response = await creationShowcaseResponse(request());
  expect(response.status).toBe(200);
  const value = await response.json();
  expect(value).toMatchObject({
    modelVersionId: id(2),
    capabilities: null,
    rates: [],
    availability: { state: 'unavailable', reason: 'capabilityUnavailable' },
  });
  expect(value.media[asset.bindingId]).toMatchObject({
    bindingId: asset.bindingId,
    digest: asset.digest,
  });
  expect(value.showcase).not.toHaveProperty('assets');
  expect(value.showcase).not.toHaveProperty('prompt');
});
test('caller cancellation interrupts a pending read and never exposes partial reference bytes', async () => {
  const controller = new AbortController();
  vi.mocked(getPublishedModel).mockReturnValue(new Promise(() => {}));
  const original = request(true);
  const pending = creationShowcaseResponse(
    new Request(original, { signal: controller.signal }),
    true,
  );
  controller.abort();
  expect((await pending).status).toBe(504);
});

test.each(['23', 'Wed, 21 Oct 2037 07:28:00 GMT'])(
  'reference throttling retains standard Retry-After %s and structured errors',
  async (retryAfter) => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(null, { status: 429, headers: { 'Retry-After': retryAfter } }),
    );
    const response = await creationShowcaseResponse(request(true), true);
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe(retryAfter);
    expect(await response.json()).toEqual({ error: { code: 'showcaseLimited' } });
  },
);

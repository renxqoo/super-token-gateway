import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { realEnvelope, realModelIndex, realRequest } from '../../../e2e/real/content-http';
import {
  privateRecord,
  readRealDraft,
  requestRealPreview,
} from '../../../e2e/real/preview-requests';

const revision = 'a'.repeat(64);
afterEach(() => vi.unstubAllGlobals());
function reply(value: unknown, status = 200) {
  return Response.json(value, { status });
}
it('native aggregate readers validate a single new contract through its sole public contract', async () => {
  const calls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL) => {
      calls.push(input);
      return Promise.resolve(
        reply({
          contractVersion: 'oneaster-public.v3',
          locale: 'en',
          revision,
          data: { model: { title: 'Native' } },
        }),
      );
    }),
  );
  expect(
    (await realEnvelope('https://cms.example', '/v1/public/models/native', { locale: 'en' })).data,
  ).toEqual({ model: { title: 'Native' } });
  expect(calls.map((url) => url.pathname + url.search)).toEqual([
    '/v1/public/models/native?locale=en',
  ]);
});
it.each([
  { contractVersion: 'retired' },
  { locale: 'zh' },
  { revision: 'not-a-digest' },
  { data: null },
])('malformed aggregate %j cannot look successful', async (change) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        reply({
          contractVersion: 'oneaster-public.v3',
          locale: 'en',
          revision,
          data: {},
          ...change,
        }),
      ),
    ),
  );
  await expect(
    realEnvelope('https://cms.example', '/v1/public/models/native', { locale: 'en' }),
  ).rejects.toThrow();
});
function indexBody(
  change: {
    sequence?: number;
    count?: number;
    digest?: string;
    complete?: boolean;
    error?: boolean;
  } = {},
) {
  const start = JSON.stringify({
    type: 'start',
    contractVersion: 'oneaster-public.v3',
    kind: 'model-guides',
    locale: 'en',
    id: '10000000-0000-4000-8000-000000000001',
  });
  const item = JSON.stringify({
    data: { slug: 'native' },
    sequence: change.sequence ?? 0,
    type: change.error ? 'error' : 'item',
  });
  const digest = change.digest ?? createHash('sha256').update(`${item}\n`).digest('hex');
  return `${start}\n${item}\n${
    change.complete === false
      ? ''
      : `${JSON.stringify({ type: 'end', count: change.count ?? 1, digest })}\n`
  }`;
}
it('real model enumeration consumes the complete digest-checked NDJSON export', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(indexBody(), { headers: { 'content-type': 'application/x-ndjson' } }),
      ),
    ),
  );
  expect(await realModelIndex('https://cms.example', 'en')).toEqual([{ slug: 'native' }]);
});
it.each([
  { sequence: 1 },
  { count: 2 },
  { digest: 'b'.repeat(64) },
  { complete: false },
  { error: true },
])('real index %j fails as a whole instead of enumerating partial subjects', async (change) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(indexBody(change), { headers: { 'content-type': 'application/x-ndjson' } }),
      ),
    ),
  );
  await expect(realModelIndex('https://cms.example', 'en')).rejects.toThrow();
});
it('opaque preview requests use bearer only upstream and exact grant entry keys locally', async () => {
  const calls: { url: URL; init: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: URL, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(
        reply(
          {
            contractVersion: 'oneaster-public.v3',
            locale: 'en',
            revision,
            data: { model: { title: 'Draft' } },
          },
          200,
        ),
      );
    }),
  );
  await requestRealPreview({
    appOrigin: 'https://app.example',
    slug: 'native',
    locale: 'en',
    grant: 'g'.repeat(43),
  });
  expect([...calls[0].url.searchParams.keys()]).toEqual(['slug', 'locale', 'grant']);
  expect(calls[0].url.pathname).toBe('/api/content-preview');
  vi.stubGlobal(
    'fetch',
    vi.fn((url: URL, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            contractVersion: 'oneaster-public.v3',
            locale: 'en',
            revision,
            data: { model: { title: 'Draft' } },
          }),
          {
            headers: {
              'content-type': 'application/json',
              'x-preview-expires-at': '2099-01-01T00:00:00.000Z',
            },
          },
        ),
      );
    }),
  );
  expect(
    (
      await readRealDraft({
        access: { cmsOrigin: 'https://cms.example', slug: 'native', locale: 'en' },
        grant: 'g'.repeat(43),
      })
    ).model.title,
  ).toBe('Draft');
  expect(calls[1].url.pathname + calls[1].url.search).toBe('/v1/preview/models/native?locale=en');
  expect(new Headers(calls[1].init.headers).get('authorization')).toBe(`Bearer ${'g'.repeat(43)}`);
});
it('private rejection JSON remains readable without accepting it as a successful draft', async () => {
  expect(await privateRecord(reply({ error: 'invalid_preview' }, 401))).toEqual({
    error: 'invalid_preview',
  });
});
it('the real HTTP harness cannot follow a cross-origin path or redirect', async () => {
  const fetch = vi.fn((_input: URL, _init: RequestInit) => Promise.resolve(reply({})));
  vi.stubGlobal('fetch', fetch);
  await expect(realRequest('https://cms.example', 'https://attacker.example')).rejects.toThrow(
    'change origin',
  );
  expect(fetch).not.toHaveBeenCalled();
  await realRequest('https://cms.example', '/v1/public/home');
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({
    redirect: 'manual',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
});

it.each(['oneaster-public.v1', 'oneaster-public.v47'])(
  'all real-service content readers reject incompatible CMS contract %s',
  async (contractVersion) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json(
            { contractVersion, locale: 'en', revision, data: { model: { title: 'Published' } } },
            { headers: { 'X-Preview-Expires-At': '2030-01-01T00:00:00.000Z' } },
          ),
        ),
      ),
    );
    await expect(
      realEnvelope('https://cms.example', '/v1/public/models/native', { locale: 'en' }),
    ).rejects.toThrow(/invalid public aggregate envelope/);
    await expect(
      readRealDraft({
        access: { cmsOrigin: 'https://cms.example', slug: 'native', locale: 'en' },
        grant: 'test-grant',
      }),
    ).rejects.toThrow(/invalid private aggregate/);
  },
);

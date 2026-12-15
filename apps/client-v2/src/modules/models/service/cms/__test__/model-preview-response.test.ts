import { expect, test, vi } from 'vitest';
import { readModelPreviewResponse } from '../read-model-preview-response.server';
import { ContentReadError } from '../../../../../lib/content/server';
import {
  readPreviewValue,
  request,
  access,
  response,
  fetchResponse,
  targetUrl,
  configurePreviewFixtures,
} from './model-preview-response-fixture';

configurePreviewFixtures();

test('preview sends the scoped Bearer only to the fixed trusted CMS control endpoint', async () => {
  vi.useFakeTimers();
  const fetcher = fetchResponse(response('{"id":1,"slug":"published-model"}'));
  expect(await readPreviewValue(request, access.grant)).toEqual({
    id: 1,
    slug: 'published-model',
  });
  const [[target, options]] = fetcher.mock.calls;
  expect(targetUrl(target)).toBe(
    'https://cms.oneaster.test/v1/preview/models/published-model?locale=sv-SE',
  );
  expect(options).toMatchObject({
    method: 'GET',
    cache: 'no-store',
    redirect: 'manual',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  const headers = new Headers(options?.headers);
  expect([...headers.keys()].map((name) => name.toLowerCase()).toSorted()).toEqual([
    'accept',
    'accept-language',
    'authorization',
  ]);
  expect(headers.get('authorization')).toBe(`Bearer ${access.grant}`);
  expect(headers.get('accept')).toBe('application/json');
  expect(headers.get('accept-language')).toBe('sv-SE');
  expect(targetUrl(target)).not.toContain(access.grant);
  expect(options?.body).toBeUndefined();
  expect(options?.signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test.each(['http://localhost:4192', 'http://127.0.0.1:4192', 'http://[::1]:4192'])(
  'explicit local CMS control origin %s remains usable',
  async (origin) => {
    vi.stubEnv('ONEASTER_CONTENT_ORIGIN', origin);
    const fetcher = fetchResponse(response('null'));
    await expect(readPreviewValue(request, access.grant)).resolves.toBeNull();
    expect(targetUrl(fetcher.mock.calls[0][0])).toBe(
      `${origin}/v1/preview/models/published-model?locale=sv-SE`,
    );
  },
);

test.each([
  null,
  '',
  'invalid',
  'http://cms.oneaster.test',
  'https://user:password@cms.oneaster.test',
  'https://cms.oneaster.test/api',
  'https://cms.oneaster.test?token=private',
  'https://cms.oneaster.test/#preview',
  'http://localhost.evil.test',
  'http://192.168.1.1',
  'file:///private/config',
])('untrusted control origin %s is rejected before attaching a Bearer token', async (origin) => {
  vi.useFakeTimers();
  if (origin === null) delete process.env.ONEASTER_CONTENT_ORIGIN;
  else vi.stubEnv('ONEASTER_CONTENT_ORIGIN', origin);
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  await expect(readPreviewValue(request, access.grant)).rejects.toMatchObject({
    reason: 'configuration',
  });
  expect(fetcher).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test.each([
  '',
  '//other.test',
  '../other',
  'a/b',
  '%2e%2e',
  'Model',
  'a--b',
  'a?token=x',
  'x#fragment',
  'a'.repeat(121),
])('an unsafe model slug %s cannot redirect the preview request', async (slug) => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  await expect(readPreviewValue({ ...request, slug }, access.grant)).rejects.toMatchObject({
    reason: 'configuration',
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([
  '',
  'en-us',
  'en_US',
  'https://other.test',
  'en\r\nX-Token:x',
  'en?token=x',
  'en#x',
  'a'.repeat(101),
])('invalid or noncanonical language %s cannot change the fixed request', async (locale) => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  await expect(readPreviewValue({ ...request, locale }, access.grant)).rejects.toMatchObject({
    reason: 'configuration',
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([
  [401, 'rejected'],
  [403, 'rejected'],
  [404, 'not-found'],
  [400, 'rejected'],
  [409, 'rejected'],
  [429, 'rejected'],
  [500, 'unavailable'],
  [503, 'unavailable'],
  [201, 'invalid-response'],
  [204, 'invalid-response'],
  [301, 'invalid-response'],
  [302, 'invalid-response'],
  [307, 'invalid-response'],
  [308, 'invalid-response'],
] as const)(
  'status %s does not expose error bodies or follow redirects',
  async (status, reason) => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const upstream = response(status === 204 ? null : body, {
      status,
      headers: { location: 'https://other.test/steal' },
    });
    const fetcher = fetchResponse(upstream);
    await expect(readPreviewValue(request, access.grant)).rejects.toEqual(
      new ContentReadError(reason, status === 429 ? 429 : undefined),
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    if (status !== 204) expect(cancel).toHaveBeenCalledTimes(1);
  },
);

test('an opaque or network-error response cannot become a successful preview', async () => {
  fetchResponse(Response.error());
  await expect(readPreviewValue(request, access.grant)).rejects.toMatchObject({
    reason: 'invalid-response',
  });
});

test.each(['text/html', 'application/jsonp', 'text/json', 'application/octet-stream'])(
  'non-JSON content type %s is rejected before rendering',
  async (contentType) => {
    fetchResponse(response('{}', { headers: { 'content-type': contentType } }));
    await expect(readPreviewValue(request, access.grant)).rejects.toMatchObject({
      reason: 'invalid-response',
    });
  },
);

test('missing media type and missing response body fail the explicit JSON contract', async () => {
  fetchResponse(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.close();
        },
      }),
    ),
  );
  await expect(readPreviewValue(request, access.grant)).rejects.toMatchObject({
    reason: 'invalid-response',
  });
  fetchResponse(response(null));
  await expect(readPreviewValue(request, access.grant)).rejects.toMatchObject({
    reason: 'invalid-response',
  });
});

test('private integration generation uses only the grant-bound integrations endpoint and selection whitelist', async () => {
  const fetcher = fetchResponse(response('{}'));
  await readModelPreviewResponse(
    {
      ...request,
      selection: { exampleId: '10000000-0000-4000-8000-000000000001', recipeKey: 'core.http' },
    },
    access.grant,
  );
  expect(targetUrl(fetcher.mock.calls[0][0])).toBe(
    'https://cms.oneaster.test/v1/preview/models/published-model/integrations?locale=sv-SE&exampleId=10000000-0000-4000-8000-000000000001&recipeKey=core.http',
  );
});
test.each([
  null,
  '',
  'not-a-date',
  new Date(Date.now() - 1000).toISOString(),
  new Date(Date.now() + 650000).toISOString(),
])('missing, malformed or out-of-window preview expiry %j is rejected', async (expiry) => {
  const upstream = response('{}');
  if (expiry === null) upstream.headers.delete('X-Preview-Expires-At');
  else upstream.headers.set('X-Preview-Expires-At', expiry);
  fetchResponse(upstream);
  await expect(readPreviewValue(request, access.grant)).rejects.toBeInstanceOf(ContentReadError);
});

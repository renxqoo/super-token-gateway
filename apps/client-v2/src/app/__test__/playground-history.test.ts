import { beforeEach, expect, test, vi } from 'vitest';
import type { AuthenticatedAccess } from '../../modules/auth/server';
import { runNextAuthenticatedRequest } from '../../modules/auth/server';
import { getPublishedModel } from '../../modules/models/server';
import { publishedModelViewFixture } from '../../modules/models/testing';
import { GET as list } from '../api/playground/generations/route';
import { GET as detail } from '../api/playground/generations/[generationId]/route';
import {
  GET as asset,
  HEAD as assetHead,
} from '../api/playground/generations/[generationId]/assets/[assetKey]/content/route';
import { handleHistory } from '../api/playground/generations/handle-history';

vi.mock('../../modules/auth/server', () => ({ runNextAuthenticatedRequest: vi.fn() }));
vi.mock('../../modules/models/server', () => ({ getPublishedModel: vi.fn() }));
const access: AuthenticatedAccess = {
  accessToken: 'private-session-token',
  upstreamUrl: 'https://core.example',
  origin: 'https://oneaster.example',
  timeoutMs: 1000,
  user: { id: '42', issuer: 'https://core.example', username: 'fixture', displayName: 'Fixture' },
};
function request(extra: Record<string, string> = {}, suffix = '', method = 'GET') {
  return new Request(
    `https://oneaster.example/api/playground/generations?locale=en&modelSlug=sample-model&expectedModelId=vendor%2Fmodel&kind=image${suffix}`,
    {
      method,
      headers: {
        'X-OneAster-Owner-ID': '42',
        'X-OneAster-Issuer': 'https://core.example',
        ...extra,
      },
    },
  );
}
function fixture() {
  return {
    id: 'request_1',
    request_id: 'request_1',
    model: 'vendor/model',
    kind: 'image',
    source: 'playground',
    operation: 'image.generate',
    status: 'succeeded',
    created_at: 1,
    updated_at: 2,
    task_id: null,
    prompt_excerpt: 'Original',
    input_available: true,
    failure: null,
    artifacts: [
      {
        key: 'image-0',
        type: 'image',
        mime_type: 'image/png',
        content_url:
          '/pg/generations/request_1/assets/image-0/content?model=vendor%2Fmodel&kind=image&source=playground',
        availability: 'available',
        expires_at: null,
      },
    ],
    input: { prompt: 'Complete original', settings: {}, reference_assets: [] },
  };
}
beforeEach(() => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
  vi.mocked(getPublishedModel).mockResolvedValue({
    ...publishedModelViewFixture(),
    modelId: 'vendor/model',
    modelKind: 'image',
    category: { key: 'image', name: 'image', id: '00000000-0000-4000-8000-000000000517' },
  });
});

test('list route binds the real published model and exposes a private legitimate empty response', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ items: [], next_cursor: null }));
  vi.stubGlobal('fetch', fetcher);
  const response = await list(request());
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('vary')).toBe('Cookie');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(await response.json()).toEqual({ items: [], next_cursor: null });
  expect(getPublishedModel).toHaveBeenCalledWith('en', 'sample-model', expect.any(AbortSignal));
  expect(runNextAuthenticatedRequest).toHaveBeenCalledWith(expect.any(Function), false);
  expect(fetcher.mock.calls[0][1]?.body).toBeUndefined();
  vi.unstubAllGlobals();
});

test.each([
  ['X-OneAster-Owner-ID', '43', 409],
  ['X-OneAster-Issuer', 'https://other.example', 409],
  ['X-OneAster-Owner-ID', '0', 400],
  ['X-OneAster-Owner-ID', '9223372036854775808', 400],
  ['X-OneAster-Issuer', 'https://core.example/?token=secret', 400],
  ['origin', 'https://evil.example', 403],
] as const)(
  'identity binding rejects %s=%s before any model or history read',
  async (header, value, status) => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetcher);
    const input = request({ [header]: value });
    input.headers.set(header, value);
    const response = await list(input);
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(getPublishedModel).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(await response.text()).not.toContain('secret');
    vi.unstubAllGlobals();
  },
);

test.each([
  ['unauthenticated', 401],
  ['forbidden', 403],
  ['configuration', 503],
] as const)('session %s failures stay private errors', async (kind, status) => {
  vi.mocked(runNextAuthenticatedRequest).mockResolvedValue({ ok: false, error: { kind } });
  const response = await list(request());
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(getPublishedModel).not.toHaveBeenCalled();
});

test.each([404, 405, 500, 501, 502, 503, 504])(
  'undeployed or unavailable history HTTP %s is visible and never empty',
  async (status) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response('<html>private upstream token</html>', { status })),
    );
    const response = await list(request());
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      error: { code: 'playground_history_unavailable', message: 'History request failed' },
    });
    vi.unstubAllGlobals();
  },
);

test('details route resolves promised parameters and rewrites every authorized content URL', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json(fixture())));
  const response = await detail(request(), {
    params: Promise.resolve({ generationId: 'request_1' }),
  });
  expect(response.status).toBe(200);
  const value = await response.json();
  expect(value.artifacts[0].content_url).toBe(
    '/api/playground/generations/request_1/assets/image-0/content?locale=en&modelSlug=sample-model&expectedModelId=vendor%2Fmodel&kind=image',
  );
  expect(JSON.stringify(value)).not.toContain('private-session-token');
  expect(JSON.stringify(value)).not.toContain('https://core.example');
  vi.unstubAllGlobals();
});

test.each(['GET', 'HEAD'])(
  'asset route supports %s without accepting an arbitrary source URL',
  async (method) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(fixture()))
      .mockResolvedValueOnce(
        new Response(method === 'HEAD' ? null : new Uint8Array([1]), {
          headers: { 'Content-Type': 'image/png', 'Content-Length': '1' },
        }),
      );
    vi.stubGlobal('fetch', fetcher);
    const route = method === 'HEAD' ? assetHead : asset;
    const response = await route(request({}, '', method), {
      params: Promise.resolve({ generationId: 'request_1', assetKey: 'image-0' }),
    });
    expect(response.status).toBe(200);
    expect((await response.arrayBuffer()).byteLength).toBe(method === 'HEAD' ? 0 : 1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  },
);

test('malicious source parameters and mutation methods are rejected without upstream calls', async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  expect((await list(request({}, '&url=https://evil.example'))).status).toBe(400);
  expect((await handleHistory(request({}, '', 'POST'))).status).toBe(405);
  expect(fetcher).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

test('HEAD asset errors return no body and never expose upstream private responses', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          { error: { code: 'generation_not_found', message: 'provider secret' } },
          { status: 404 },
        ),
      ),
  );
  const response = await assetHead(request({}, '', 'HEAD'), {
    params: Promise.resolve({ generationId: 'request_1', assetKey: 'image-0' }),
  });
  expect(response.status).toBe(404);
  expect(response.headers.get('X-OneAster-Playground-Error')).toBe('generation_not_found');
  expect(await response.text()).toBe('');
  vi.unstubAllGlobals();
});

test.each([
  [
    new Response('<html>provider secret</html>', { status: 404 }),
    503,
    'playground_history_unavailable',
  ],
  [
    Response.json({ error: { code: 'unknown', message: 'provider secret' } }, { status: 404 }),
    503,
    'playground_history_unavailable',
  ],
  [
    Response.json(
      { error: { code: 'generation_not_found', message: 'provider secret' } },
      { status: 404 },
    ),
    404,
    'generation_not_found',
  ],
] as const)('a detail 404 is classified by its valid envelope', async (upstream, status, code) => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(upstream));
  try {
    const response = await detail(request(), {
      params: Promise.resolve({ generationId: 'request_1' }),
    });
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ error: { code, message: 'History request failed' } });
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([
  ['12', '12'],
  ['Tue, 10 Nov 2026 00:00:20 GMT', '20'],
  ['invalid', null],
  ['-5', null],
  ['1.5', null],
])('rate-limited BFF reads preserve only a safe Retry-After from %s', async (source, expected) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-10T00:00:00Z'));
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response('provider secret', { status: 429, headers: { 'Retry-After': source } }),
      ),
  );
  try {
    const response = await list(request());
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe(expected);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      error: { code: 'playground_history_unavailable', message: 'History request failed' },
    });
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test.each(['GET', 'HEAD'])(
  'a valid %s asset 416 preserves only safe range metadata and an error envelope',
  async (method) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(fixture()))
      .mockResolvedValueOnce(
        new Response('provider secret', {
          status: 416,
          headers: { 'Content-Range': 'bytes */4', 'X-Private-Token': 'secret' },
        }),
      );
    vi.stubGlobal('fetch', fetcher);
    try {
      const route = method === 'HEAD' ? assetHead : asset;
      const response = await route(request({ Range: 'bytes=10-20' }, '', method), {
        params: Promise.resolve({ generationId: 'request_1', assetKey: 'image-0' }),
      });
      expect(response.status).toBe(416);
      expect(response.headers.get('content-range')).toBe('bytes */4');
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(response.headers.has('x-private-token')).toBe(false);
      expect(await response.text()).toBe(
        method === 'HEAD'
          ? ''
          : JSON.stringify({
              error: { code: 'playground_history_unavailable', message: 'History request failed' },
            }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GET as keys } from '../route';
import { GET as models } from '../../key-models/route';
import { GET as analytics } from '../../analytics/route';
import { GET as ledger } from '../../billing/ledger/route';
import { runNextAuthenticatedRequest } from '../../../../../modules/auth/server';

const issuer = 'https://core.example';
const access = {
  user: { id: '42', issuer, username: 'reader', displayName: 'Reader' },
  accessToken: 'private-access',
  upstreamUrl: issuer,
  timeoutMs: 1000,
};
vi.mock('../../../../../modules/auth/server', () => ({
  readAuthConfig: () => ({ ok: true, data: { appOrigin: 'https://oneaster.test' } }),
  runNextAuthenticatedRequest: vi.fn(),
}));
const fetcher = vi.fn<typeof fetch>();
const routes = [
  {
    name: 'keys',
    get: keys,
    path: '/api/console/keys',
    search: 'page=1&size=20',
    calls: 1,
    status: 200,
  },
  {
    name: 'models',
    get: models,
    path: '/api/console/key-models',
    search: '',
    calls: 1,
    status: 200,
  },
  {
    name: 'analytics',
    get: analytics,
    path: '/api/console/analytics',
    search: 'from=2026-11-01T00:00:00Z&to=2026-11-01T00:10:00Z&page=1&size=20',
    calls: 2,
    status: 200,
  },
  {
    name: 'ledger',
    get: ledger,
    path: '/api/console/billing/ledger',
    search: 'page=1&size=20',
    calls: 0,
    status: 403,
  },
];

beforeEach(() => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
  fetcher.mockReset().mockImplementation((url) => {
    const path = new URL(url instanceof Request ? url.url : url.toString());
    let data: unknown = { items: [], total: 0, page: 1, size: 20 };
    if (path.pathname.endsWith('/model-catalog'))
      data = { items: [{ model_name: 'org/model' }], page: 1, size: 100, total: 1 };
    else if (path.pathname.endsWith('/stat'))
      data = { quota: '0', quota_credits: '0.0000', quota_per_usd: 1000000 };
    return Promise.resolve(Response.json({ success: true, data }));
  });
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllGlobals());

function request(
  route: (typeof routes)[number],
  headers: Record<string, string | undefined> = {},
  signal?: AbortSignal,
) {
  const input = new Request(
    `https://oneaster.test${route.path}${route.search ? `?${route.search}` : ''}`,
    {
      headers: { 'X-OneAster-Owner': '42', 'X-OneAster-Issuer': issuer },
      signal,
    },
  );
  for (const [key, value] of Object.entries(headers))
    if (value !== undefined) input.headers.set(key, value);
  return input;
}

test.each(routes)(
  '$name authenticates every request, preserves the DTO and disables HTTP storage',
  async (route) => {
    for (let index = 0; index < 2; index++) {
      const response = await route.get(request(route));
      expect(response.status).toBe(route.status);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(response.headers.get('Vary')).toBe('Cookie');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      const body = await response.json();
      if (route.name === 'ledger')
        expect(body).toEqual({ ok: false, error: { kind: 'forbidden' } });
      else if (route.name === 'models')
        expect(body).toEqual({ ok: true, data: [{ id: 'org/model', available: true }] });
      else if (route.name === 'keys')
        expect(body).toEqual({ ok: true, data: { items: [], total: '0', page: 1, size: 20 } });
      else
        expect(body).toMatchObject({
          ok: true,
          data: {
            total: '0',
            items: [],
            totals: { requests: '0', chargeMicro: '0' },
            trend: { ok: true, data: { tokens: null, series: [] } },
          },
        });
    }
    expect(runNextAuthenticatedRequest).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(route.calls * 2);
    for (const [, init] of fetcher.mock.calls) {
      expect(init?.cache).toBe('no-store');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer private-access');
    }
  },
);

test.each(routes)(
  '$name rejects absent or malformed owner headers before authentication',
  async (route) => {
    for (const header of [
      { 'X-OneAster-Owner': '' },
      { 'X-OneAster-Owner': '0' },
      { 'X-OneAster-Issuer': 'bad issuer' },
    ]) {
      const response = await route.get(request(route, header));
      expect(response.status).toBe(400);
    }
    expect(runNextAuthenticatedRequest).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each(routes)(
  '$name refuses an old owner, a mismatched issuer and missing authenticated issuer',
  async (route) => {
    for (const header of [
      { 'X-OneAster-Owner': '43' },
      { 'X-OneAster-Issuer': 'https://other.example' },
    ]) {
      const response = await route.get(request(route, header));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { kind: 'session-changed' } });
    }
    const input = request(route);
    input.headers.delete('X-OneAster-Issuer');
    expect(await (await route.get(input)).json()).toMatchObject({
      error: { kind: 'session-changed' },
    });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each(routes)(
  '$name relies on Cookie authentication and rejects a foreign Origin',
  async (route) => {
    expect((await route.get(request(route, { Origin: 'https://foreign.test' }))).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
    vi.mocked(runNextAuthenticatedRequest).mockResolvedValue({
      ok: false,
      error: { kind: 'unauthenticated' },
    });
    expect((await route.get(request(route))).status).toBe(401);
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each(routes)('$name never dispatches reads cancelled during authentication', async (route) => {
  const controller = new AbortController();
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => {
    controller.abort();
    return operation(access);
  });
  expect(await (await route.get(request(route, {}, controller.signal))).json()).toMatchObject({
    error: { kind: 'aborted' },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test.each(routes)('$name rejects unknown and repeated parameters', async (route) => {
  for (const search of ['unknown=1', 'page=1&page=2', 'size=1e2', 'page=-1', 'page=01']) {
    const input = request(route);
    const url = new URL(input.url);
    url.search = search;
    expect((await route.get(new Request(url, input))).status).toBe(400);
  }
  expect(fetcher).not.toHaveBeenCalled();
});

test('a keys response body stops reading when the browser disconnects', async () => {
  const controller = new AbortController();
  const cancelled = vi.fn();
  fetcher.mockResolvedValue(
    new Response(new ReadableStream({ cancel: cancelled }), {
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  const pending = keys(request(routes[0], {}, controller.signal));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  controller.abort();
  expect(await (await pending).json()).toMatchObject({ error: { kind: 'aborted' } });
  expect(cancelled).toHaveBeenCalledOnce();
});

test('unsupported key filters remain forbidden without inventing an upstream capability', async () => {
  const input = request(routes[0]);
  expect(await (await keys(new Request(`${input.url}&model=org%2Fmodel`, input))).json()).toEqual({
    ok: false,
    error: { kind: 'forbidden' },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

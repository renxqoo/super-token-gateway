import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GET as bootstrap } from '../bootstrap/route';
import { GET as tickets } from '../tickets/route';
import { GET as detail } from '../tickets/[id]/route';
import { GET as references } from '../references/route';
import { runNextAuthenticatedRequest } from '../../../../../modules/auth/server';
import { createConsoleRequest } from '../../../../../modules/console/service/server';
import {
  ticket,
  ticketId,
  capabilities,
  conversation,
} from '../../../../../modules/console/support/testing';

const issuer = 'https://core.example';
const access = {
  user: { id: '6', issuer, username: 'reader', displayName: 'Reader' },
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
  { name: 'bootstrap', get: bootstrap, path: 'bootstrap', search: '', calls: 2 },
  { name: 'tickets', get: tickets, path: 'tickets', search: 'mode=user&page=1&size=20', calls: 1 },
  {
    name: 'detail',
    get: (input: Request) => detail(input, { params: Promise.resolve({ id: ticketId }) }),
    path: `tickets/${ticketId}`,
    search: 'mode=user&page=1',
    calls: 2,
  },
  {
    name: 'references',
    get: references,
    path: 'references',
    search: 'type=task&page=1&search=task-6',
    calls: 1,
  },
];
beforeEach(() => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
  fetcher.mockReset().mockImplementation((input) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    let data: unknown = { items: [ticket], total: 1, page: 1, size: 20 };
    if (url.pathname.endsWith('/capabilities')) data = capabilities;
    else if (url.pathname.endsWith('/account')) data = { id: '6', role: 10, status: 1 };
    else if (url.pathname.endsWith('/messages')) data = conversation.messages;
    else if (url.pathname.endsWith(ticketId)) data = ticket;
    else if (url.pathname.endsWith('/self'))
      data = {
        items: [{ task_id: 'task-6', provider_secret: 'never returned' }],
        total: 1,
        page: 1,
        page_size: 20,
      };
    return Promise.resolve(Response.json({ success: true, data }));
  });
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllGlobals());
function request(
  route: (typeof routes)[number],
  search = route.search,
  options: { headers?: Record<string, string | undefined>; signal?: AbortSignal } = {},
) {
  const input = new Request(
    `https://oneaster.test/api/console/support/${route.path}${search ? `?${search}` : ''}`,
    {
      headers: { 'X-OneAster-Owner': '6', 'X-OneAster-Issuer': issuer },
      signal: options.signal,
    },
  );
  for (const [key, value] of Object.entries(options.headers ?? {}))
    if (value !== undefined) input.headers.set(key, value);
  return input;
}
test.each(routes)(
  '$name authenticates every read and returns validated private DTOs without HTTP storage',
  async (route) => {
    for (let index = 0; index < 2; index++) {
      const response = await route.get(request(route));
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(response.headers.get('Vary')).toBe('Cookie');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      const result = await response.json();
      if (route.name === 'bootstrap')
        expect(result).toMatchObject({
          ok: true,
          data: { canManage: true, capabilities: { enabled: true } },
        });
      if (route.name === 'tickets')
        expect(result).toEqual({
          ok: true,
          data: { items: [ticket], total: 1, page: 1, size: 20 },
        });
      if (route.name === 'detail') expect(result).toEqual({ ok: true, data: conversation });
      if (route.name === 'references')
        expect(result).toEqual({
          ok: true,
          data: { items: [{ type: 'task', id: 'task-6' }], total: 1, page: 1, size: 20 },
        });
      expect(JSON.stringify(result)).not.toContain('private-access');
    }
    expect(runNextAuthenticatedRequest).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(route.calls * 2);
    for (const [, init] of fetcher.mock.calls) {
      expect(init?.method).toBe('GET');
      expect(init?.cache).toBe('no-store');
      expect(new Headers(init?.headers).get('Origin')).toBeNull();
    }
  },
);
test.each(routes)(
  '$name rejects missing owner or malformed issuer before authentication',
  async (route) => {
    for (const header of [
      { 'X-OneAster-Owner': '' },
      { 'X-OneAster-Owner': '0' },
      { 'X-OneAster-Issuer': 'bad issuer' },
    ])
      expect((await route.get(request(route, route.search, { headers: header }))).status).toBe(400);
    expect(runNextAuthenticatedRequest).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  },
);
test.each(routes)(
  '$name rejects old owner and missing or mismatched authenticated issuer',
  async (route) => {
    for (const header of [
      { 'X-OneAster-Owner': '7' },
      { 'X-OneAster-Issuer': 'https://other.example' },
    ])
      expect(
        await (await route.get(request(route, route.search, { headers: header }))).json(),
      ).toMatchObject({
        error: { kind: 'session-changed' },
      });
    const input = request(route);
    input.headers.delete('X-OneAster-Issuer');
    expect((await route.get(input)).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  },
);
test.each(routes)(
  '$name relies on Cookie authentication and preserves GET Origin policy',
  async (route) => {
    expect(
      (
        await route.get(
          request(route, route.search, { headers: { Origin: 'https://foreign.test' } }),
        )
      ).status,
    ).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
    expect(
      (
        await route.get(
          request(route, route.search, { headers: { Origin: 'https://oneaster.test' } }),
        )
      ).status,
    ).toBe(200);
    for (const [input, init] of fetcher.mock.calls) {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      expect(new Headers(init?.headers).get('Origin')).toBe(
        url.pathname.endsWith('/account') ? null : 'https://oneaster.test',
      );
    }
    fetcher.mockClear();
    vi.mocked(runNextAuthenticatedRequest).mockResolvedValue({
      ok: false,
      error: { kind: 'unauthenticated' },
    });
    expect((await route.get(request(route))).status).toBe(401);
    expect(fetcher).not.toHaveBeenCalled();
  },
);
test.each(routes)('$name rejects unknown and repeated query parameters', async (route) => {
  for (const extra of [
    'unknown=1',
    'page=1&page=2',
    'page=01',
    'page=1e2',
    'page=0',
    'mode=root',
  ]) {
    const search = `${route.search}${route.search ? '&' : ''}${extra}`;
    expect((await route.get(request(route, search))).status).toBe(400);
  }
  expect(fetcher).not.toHaveBeenCalled();
});
test.each(routes)(
  '$name does not dispatch after cancellation during authentication',
  async (route) => {
    const controller = new AbortController();
    vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => {
      controller.abort();
      return operation(access);
    });
    expect(
      await (await route.get(request(route, route.search, { signal: controller.signal }))).json(),
    ).toMatchObject({ error: { kind: 'aborted' } });
    expect(fetcher).not.toHaveBeenCalled();
  },
);
test('admin mode selects the existing admin path and lets Core make the final authorization decision', async () => {
  fetcher.mockResolvedValue(
    Response.json({ error: { code: 'support_forbidden', message: 'Denied' } }, { status: 403 }),
  );
  const response = await tickets(request(routes[1], 'mode=admin&page=2&size=10&user_id=6'));
  expect(response.status).toBe(403);
  const [[input]] = fetcher.mock.calls;
  const url = new URL(input instanceof Request ? input.url : input.toString());
  expect(url.pathname).toBe('/oneaster/v1/admin/support/tickets');
  expect(url.searchParams.get('user_id')).toBe('6');
  expect((await tickets(request(routes[1], 'mode=user&user_id=6'))).status).toBe(400);
});
test('missing modes, invalid ticket IDs, filters and reference searches cannot become upstream reads', async () => {
  expect((await tickets(request(routes[1], 'page=1'))).status).toBe(400);
  expect((await tickets(request(routes[1], 'mode=user&status=unknown'))).status).toBe(400);
  expect((await references(request(routes[3], 'type=request&search=contains+spaces'))).status).toBe(
    400,
  );
  expect(
    (await detail(request(routes[2]), { params: Promise.resolve({ id: 'invalid' }) })).status,
  ).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
});
test.each([routes[2], routes[3]])(
  '$name cancels an unfinished upstream body on browser disconnect',
  async (route) => {
    const cancelled = vi.fn();
    const controller = new AbortController();
    fetcher.mockImplementation(() =>
      Promise.resolve(
        new Response(new ReadableStream({ cancel: cancelled }), {
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const pending = route.get(request(route, route.search, { signal: controller.signal }));
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(route.calls));
    controller.abort();
    expect(await (await pending).json()).toMatchObject({ error: { kind: 'aborted' } });
    expect(cancelled).toHaveBeenCalledTimes(route.calls);
  },
);
test('reference paths reject traversal or non-console prefixes', async () => {
  const read = createConsoleRequest(access);
  for (const path of ['/api/v1/../admin/users', '/api/v1/..\\secret'] as const)
    expect(await read({ path, method: 'POST' })).toEqual({
      ok: false,
      error: { kind: 'forbidden' },
    });
  expect(fetcher).not.toHaveBeenCalled();
});

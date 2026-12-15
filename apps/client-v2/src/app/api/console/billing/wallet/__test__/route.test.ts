import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GET } from '../route';
import { runNextAuthenticatedRequest } from '../../../../../../modules/auth/server';

const issuer = 'https://core.example';
const access = {
  user: { id: '42', issuer, username: 'reader', displayName: 'Reader' },
  accessToken: 'private-access',
  upstreamUrl: issuer,
  timeoutMs: 1000,
};
vi.mock('../../../../../../modules/auth/server', () => ({
  readAuthConfig: () => ({ ok: true, data: { appOrigin: 'https://oneaster.test' } }),
  runNextAuthenticatedRequest: vi.fn(),
}));
const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
  fetcher.mockReset();
  fetcher.mockImplementation((url) =>
    Promise.resolve(
      Response.json({
        success: true,
        data: (url instanceof Request ? url.url : url.toString()).endsWith('/account')
          ? { id: '42' }
          : {
              balance_credits: '1.2345',
              currency: 'CREDITS',
              credits_per_usd: 100,
              quota_per_usd: 1000000,
            },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllGlobals());
function request(headers: Record<string, string> = {}, signal?: AbortSignal) {
  const input = new Request('https://oneaster.test/api/console/billing/wallet', {
    headers: { 'X-OneAster-Owner': '42', 'X-OneAster-Issuer': issuer, ...headers },
    signal,
  });
  if (headers.Origin) input.headers.set('Origin', headers.Origin);
  return input;
}

test('real wallet GET validates each authenticated request and returns only a private DTO', async () => {
  for (let i = 0; i < 2; i++) {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: { userId: '42', balanceMicro: '12345' },
    });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('vary')).toBe('Cookie');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  }
  expect(runNextAuthenticatedRequest).toHaveBeenCalledTimes(2);
  expect(fetcher).toHaveBeenCalledTimes(4);
  const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
  expect(headers.get('origin')).toBeNull();
  expect(headers.get('authorization')).toBe('Bearer private-access');
});

test.each([
  ['X-OneAster-Owner', ''],
  ['X-OneAster-Owner', '0'],
  ['X-OneAster-Issuer', 'bad issuer'],
])('malformed owner header %s fails closed before authentication', async (key, value) => {
  const response = await GET(request({ [key]: value }));
  expect(response.status).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([{ 'X-OneAster-Owner': '43' }, { 'X-OneAster-Issuer': 'https://other.example' }])(
  'an old wallet owner cannot read the newly authenticated account',
  async (headers) => {
    const response = await GET(
      request(
        Object.fromEntries(Object.entries(headers).filter((entry) => entry[1] !== undefined)),
      ),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { kind: 'session-changed' } });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test('missing issuer is not a wildcard for an authenticated issuer', async () => {
  const input = request();
  input.headers.delete('X-OneAster-Issuer');
  expect((await GET(input)).status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
});

test('issuer may be omitted only when the authenticated account also has none', async () => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) =>
    operation({
      ...access,
      user: { ...access.user, issuer: undefined },
    }),
  );
  const input = request();
  input.headers.delete('X-OneAster-Issuer');
  expect((await GET(input)).status).toBe(200);
});

test('an explicitly foreign Origin cannot dispatch a wallet read', async () => {
  const response = await GET(request({ Origin: 'https://foreign.example' }));
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({
    error: { kind: 'forbidden', upstreamCode: 'origin_denied' },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test('failed authentication never dispatches a wallet read', async () => {
  vi.mocked(runNextAuthenticatedRequest).mockResolvedValue({
    ok: false,
    error: { kind: 'unauthenticated' },
  });
  expect((await GET(request())).status).toBe(401);
  expect(fetcher).not.toHaveBeenCalled();
});

test('a Core account mismatch is rejected rather than cached under the requested owner', async () => {
  fetcher.mockImplementation(() =>
    Promise.resolve(
      Response.json({
        data: {
          id: '43',
          balance_credits: '1.0000',
          currency: 'CREDITS',
          credits_per_usd: 100,
          quota_per_usd: 1000000,
        },
      }),
    ),
  );
  const response = await GET(request());
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ error: { kind: 'session-changed' } });
});

test('cancellation during authentication cannot dispatch business reads', async () => {
  const controller = new AbortController();
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => {
    controller.abort();
    return operation(access);
  });
  const response = await GET(request({}, controller.signal));
  expect(await response.json()).toMatchObject({ error: { kind: 'aborted' } });
  expect(fetcher).not.toHaveBeenCalled();
});

test('disconnect cancels both real wallet response bodies without timeout feedback', async () => {
  const controller = new AbortController();
  const cancelled = vi.fn();
  fetcher.mockImplementation(() =>
    Promise.resolve(
      new Response(new ReadableStream({ cancel: cancelled }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  );
  const result = GET(request({}, controller.signal));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  controller.abort();
  expect(await (await result).json()).toMatchObject({ error: { kind: 'aborted' } });
  expect(cancelled).toHaveBeenCalledTimes(2);
});

test.each([['page=1'], ['page=1&page=2'], ['unknown=1']])(
  'wallet rejects unsupported query parameters %s',
  async (search) => {
    const input = request();
    expect((await GET(new Request(`${input.url}?${search}`, input))).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  },
);

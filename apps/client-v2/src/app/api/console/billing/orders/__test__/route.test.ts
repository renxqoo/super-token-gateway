import { beforeEach, afterEach, expect, test, vi } from 'vitest';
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
const raw = {
  id: 321,
  user_id: 42,
  amount: 5,
  money: 5,
  trade_no: 'native-321',
  payment_method: 'usdcsol',
  payment_provider: 'nowpayments',
  create_time: 1794211200,
  complete_time: 0,
  status: 'pending',
};
const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
  fetcher
    .mockReset()
    .mockImplementation(() =>
      Promise.resolve(
        Response.json({ success: true, data: { page: 1, page_size: 20, total: 1, items: [raw] } }),
      ),
    );
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllGlobals());
function request(
  search = 'page=1&size=20',
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) {
  const result = new Request(`https://oneaster.test/api/console/billing/orders?${search}`, {
    headers: { 'X-OneAster-Owner': '42', 'X-OneAster-Issuer': issuer, ...headers },
    signal,
  });
  if (headers.Origin) result.headers.set('Origin', headers.Origin);
  return result;
}
test('real unified orders GET authenticates each read, preserves non-Stripe channels and never invents credits', async () => {
  for (let i = 0; i < 2; i++) {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: {
        page: 1,
        size: 20,
        total: 1,
        items: [
          {
            id: '321',
            userId: '42',
            paymentProvider: 'nowpayments',
            paymentMethod: 'usdcsol',
            creditMicro: null,
          },
        ],
      },
    });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('vary')).toBe('Cookie');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  }
  expect(runNextAuthenticatedRequest).toHaveBeenCalledTimes(2);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[0][0]).toEqual(
    new URL('https://core.example/api/user/topup/self?p=1&page_size=20'),
  );
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('origin')).toBeNull();
});
test('an account-owned order lookup forwards the exact keyword to the user history endpoint', async () => {
  const response = await GET(request('page=1&size=20&keyword=ref_a%26b'));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true });
  expect(fetcher.mock.calls[0][0]).toEqual(
    new URL('https://core.example/api/user/topup/self?p=1&page_size=20&keyword=ref_a%26b'),
  );
});
test.each([
  '',
  'page=1&size=20&keyword=',
  'page=1&size=20&keyword=a&keyword=b',
  'page=1&size=20&keyword=bad%0Dvalue',
  'page=1',
  'page=1&size=20&other=1',
  'page=1&page=2&size=20',
  'page=1&size=20&size=20',
  'page=01&size=20',
  'page=1e2&size=20',
  'page=0&size=20',
  'page=1000001&size=20',
  'page=1&size=101',
])('invalid history parameters %s dispatch no Core read', async (search) => {
  expect((await GET(request(search))).status).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
});
test.each([{ 'X-OneAster-Owner': '43' }, { 'X-OneAster-Issuer': 'https://other.example' }])(
  'old history owner %j is denied before Core access',
  async (headers) => {
    const response = await GET(
      request(
        undefined,
        Object.fromEntries(Object.entries(headers).filter((entry) => entry[1] !== undefined)),
      ),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { kind: 'session-changed' } });
    expect(fetcher).not.toHaveBeenCalled();
  },
);
test('history owner mismatch in an otherwise valid Core DTO is rejected', async () => {
  fetcher.mockResolvedValueOnce(
    Response.json({
      success: true,
      data: { page: 1, page_size: 20, total: 1, items: [{ ...raw, user_id: 43 }] },
    }),
  );
  expect(await (await GET(request())).json()).toMatchObject({ error: { kind: 'session-changed' } });
});
test('foreign history Origin is denied locally while a real valid Origin is accepted without synthesizing a Core Origin', async () => {
  expect((await GET(request(undefined, { Origin: 'https://foreign.example' }))).status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
  expect((await GET(request(undefined, { Origin: 'https://oneaster.test' }))).status).toBe(200);
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('origin')).toBeNull();
});
test('unauthenticated history never dispatches Core', async () => {
  vi.mocked(runNextAuthenticatedRequest).mockResolvedValueOnce({
    ok: false,
    error: { kind: 'unauthenticated' },
  });
  expect((await GET(request())).status).toBe(401);
  expect(fetcher).not.toHaveBeenCalled();
});
test('cancelled history response body is released and returns aborted', async () => {
  const controller = new AbortController();
  const cancelled = vi.fn();
  fetcher.mockResolvedValueOnce(
    new Response(new ReadableStream({ cancel: cancelled }), {
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  const response = GET(request(undefined, undefined, controller.signal));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  controller.abort();
  expect(await (await response).json()).toMatchObject({ error: { kind: 'aborted' } });
  expect(cancelled).toHaveBeenCalledOnce();
});

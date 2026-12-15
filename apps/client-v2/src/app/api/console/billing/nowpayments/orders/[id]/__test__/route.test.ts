import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { GET } from '../route';
import { runNextAuthenticatedRequest } from '../../../../../../../../modules/auth/server';

const issuer = 'https://core.example';
const access = {
  user: { id: '42', issuer, username: 'reader', displayName: 'Reader' },
  accessToken: 'private-access',
  upstreamUrl: issuer,
  timeoutMs: 1000,
};
vi.mock('../../../../../../../../modules/auth/server', () => ({
  readAuthConfig: () => ({ ok: true, data: { appOrigin: 'https://oneaster.test' } }),
  runNextAuthenticatedRequest: vi.fn(),
}));
const id = '123e4567-e89b-42d3-a456-426614174000';
const raw = {
  id,
  user_id: '42',
  currency: 'usd',
  amount_usd_cents: '501',
  amount_quota: '5010000',
  quota_per_usd: '1000000',
  credited_quota: '0',
  credited_credits: '0.0000',
  credit_status: 'none',
  fee_mode: 'deduct',
  state: 'open',
  invoice_id: '1234',
  checkout_url: 'https://nowpayments.io/payment/?iid=1234',
  latest_payment_status: null,
  created_at: '2026-10-26T09:00:00Z',
  updated_at: '2026-10-26T09:00:01Z',
  paid_at: null,
  archived: false,
  archived_at: null,
  pay_currency: 'usdttrc20',
  expires_at: null,
  payment_window_expired: false,
};
const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
  fetcher.mockReset().mockImplementation(() => Promise.resolve(Response.json({ data: raw })));
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllGlobals());
function request(headers: Record<string, string> = {}, search = '', signal?: AbortSignal) {
  const result = new Request(
    `https://oneaster.test/api/console/billing/nowpayments/orders/${id}${search}`,
    { headers: { 'X-OneAster-Owner': '42', 'X-OneAster-Issuer': issuer, ...headers }, signal },
  );
  if (headers.Origin) result.headers.set('Origin', headers.Origin);
  return result;
}
function read(input = request(), value = id) {
  return GET(input, { params: Promise.resolve({ id: value }) });
}

test('real NOW detail GET authenticates every read and forwards an exact validated ID without inventing Origin', async () => {
  for (let i = 0; i < 2; i++) {
    const response = await read();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      data: { id, userId: '42', creditMicro: '0', state: 'open', feeMode: 'deduct' },
    });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('vary')).toBe('Cookie');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  }
  expect(runNextAuthenticatedRequest).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[0][0]).toEqual(
    new URL(`https://core.example/oneaster/v1/billing/nowpayments/orders/${id}`),
  );
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('origin')).toBeNull();
});
test.each(['bad', '', '../orders', `${id}/x`, '123e4567-e89b-12d3-a456-426614174000?admin=1'])(
  'malformed NOW ID %s dispatches no Core read',
  async (value) => {
    expect((await read(request(), value)).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  },
);
test.each(['?unknown=1', '?id=1', '?id=1&id=2'])(
  'NOW detail rejects any query parameters %s',
  async (search) => {
    expect((await read(request({}, search))).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  },
);
test('old NOW owner and foreign Origin cannot reach Core', async () => {
  expect((await read(request({ 'X-OneAster-Owner': '43' }))).status).toBe(403);
  expect((await read(request({ Origin: 'https://foreign.example' }))).status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
});
test('NOW DTO owner mismatch is denied rather than seeded under the requested owner', async () => {
  fetcher.mockResolvedValueOnce(Response.json({ data: { ...raw, user_id: '43' } }));
  expect(await (await read()).json()).toMatchObject({ error: { kind: 'session-changed' } });
});
test('real NOW Origin is accepted without synthesizing a Core Origin, unauthenticated reads dispatch no Core request', async () => {
  expect((await read(request({ Origin: 'https://oneaster.test' }))).status).toBe(200);
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('origin')).toBeNull();
  fetcher.mockClear();
  vi.mocked(runNextAuthenticatedRequest).mockResolvedValueOnce({
    ok: false,
    error: { kind: 'unauthenticated' },
  });
  expect((await read()).status).toBe(401);
  expect(fetcher).not.toHaveBeenCalled();
});
test('cancelled NOW read releases its Core body and returns aborted', async () => {
  const controller = new AbortController();
  const cancelled = vi.fn();
  fetcher.mockResolvedValueOnce(
    new Response(new ReadableStream({ cancel: cancelled }), {
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  const response = read(request({}, '', controller.signal));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  controller.abort();
  expect(await (await response).json()).toMatchObject({ error: { kind: 'aborted' } });
  expect(cancelled).toHaveBeenCalledOnce();
});

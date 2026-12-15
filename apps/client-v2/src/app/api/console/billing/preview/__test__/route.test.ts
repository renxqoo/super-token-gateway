import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { POST } from '../route';
import { GET as stripe } from '../../stripe/capabilities/route';
import { GET as now } from '../../nowpayments/capabilities/route';
import { runNextAuthenticatedRequest } from '../../../../../../modules/auth/server';
import {
  readPaymentCapabilities,
  readStripeCapabilities,
} from '../../../../../../modules/console/billing/server';

const issuer = 'https://core.example';
const owner = { id: '42', issuer };
const access = {
  user: { ...owner, username: 'reader', displayName: 'Reader' },
  accessToken: 'private-access',
  upstreamUrl: issuer,
  timeoutMs: 1000,
};
vi.mock('../../../../../../modules/auth/server', () => ({
  readAuthConfig: () => ({ ok: true, data: { appOrigin: 'https://oneaster.test' } }),
  runNextAuthenticatedRequest: vi.fn(),
}));
vi.mock('next/headers', () => ({ headers: () => Promise.resolve(new Headers()) }));
const fetcher = vi.fn<typeof fetch>();
const rawNow = {
  enabled: true,
  currency: 'usd',
  min_amount_usd_cents: '1500',
  max_amount_usd_cents: '100000',
  max_pending_orders: 50,
  pending_order_count: '0',
  payment_options: ['usdttrc20'],
  default_pay_currency: 'usdttrc20',
  payment_window_seconds: 900,
  archive_enabled: false,
  cancellation_enabled: false,
};
const body = { amountUsdCents: '2000', payCurrency: 'usdttrc20', providers: ['stripe'] };
beforeEach(() => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
  fetcher.mockReset().mockImplementation((url) => {
    const path = new URL(url instanceof Request ? url.url : url.toString()).pathname;
    return Promise.resolve(
      Response.json({
        success: true,
        data: path.includes('nowpayments')
          ? rawNow
          : { enable_stripe_topup: true, stripe_min_topup: 3 },
      }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllGlobals());
function request(
  value: unknown = body,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) {
  const input = new Request('https://oneaster.test/api/console/billing/preview', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://oneaster.test',
      'X-OneAster-Owner': owner.id,
      'X-OneAster-Issuer': issuer,
      Cookie: 'session=private',
      ...headers,
    },
    body: JSON.stringify(value),
    signal,
  });
  input.headers.set('Origin', headers.Origin ?? 'https://oneaster.test');
  return input;
}

test.each([stripe, now])(
  'capability GET authenticates every read with owner binding and no-store',
  async (read) => {
    for (let index = 0; index < 2; index++) {
      const input = request();
      input.headers.delete('Origin');
      const response = await read(input);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, data: { enabled: true } });
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(response.headers.get('vary')).toBe('Cookie');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    }
    expect(runNextAuthenticatedRequest).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('authorization')).toBe(
      'Bearer private-access',
    );
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('origin')).toBeNull();
  },
);

test.each([undefined, '', 'https://foreign.test', 'null'])(
  'missing or invalid preview Origin %s dispatches zero Core reads',
  async (origin) => {
    const input = request();
    if (origin === undefined) input.headers.delete('Origin');
    else input.headers.set('Origin', origin);
    const response = await POST(input);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { upstreamCode: 'origin_denied' } });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each([
  { ...body, providers: undefined },
  { ...body, providers: [] },
  { ...body, providers: ['stripe', 'nowpayments'] },
  { ...body, providers: ['stripe', 'stripe'] },
  { ...body, providers: ['unknown'] },
  { ...body, wechat: false },
  { ...body, wechat: true, providers: ['nowpayments'] },
  { ...body, amountUsdCents: 2000 },
  { ...body, amountUsdCents: '02000' },
  { ...body, payCurrency: 'usd' },
  { ...body, extra: true },
  null,
])('invalid single-provider preview body %j never dispatches a Core read', async (value) => {
  expect((await POST(request(value))).status).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
});

test('a large positive amount passes BFF input validation for Core to decide', async () => {
  const amountUsdCents = '312312312312312300';
  await POST(request({ ...body, amountUsdCents }));
  expect(fetcher).toHaveBeenCalledOnce();
  const [[url]] = fetcher.mock.calls;
  expect(url instanceof URL ? url.href : null).toContain(`amount_usd_cents=${amountUsdCents}`);
});

test('bounded preview JSON rejects oversized and malformed bodies before Core', async () => {
  expect((await POST(request({ ...body, extra: 'x'.repeat(1024) }))).status).toBe(400);
  const input = request();
  const malformed = new Request(input.url, { method: 'POST', headers: input.headers, body: '{' });
  malformed.headers.set('Origin', 'https://oneaster.test');
  expect((await POST(malformed)).status).toBe(400);
  expect((await POST(request(body, { 'Content-Type': 'text/plain' }))).status).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([
  { 'X-OneAster-Owner': '' },
  { 'X-OneAster-Owner': '43' },
  { 'X-OneAster-Issuer': '' },
  { 'X-OneAster-Issuer': 'https://other.test' },
])('capability and preview owner mismatch %j cannot read Core', async (headers) => {
  for (const read of [POST, stripe, now])
    expect(
      (
        await read(
          request(
            body,
            Object.fromEntries(
              Object.entries(headers).filter(
                (entry): entry is [string, string] => entry[1] !== undefined,
              ),
            ),
          ),
        )
      ).status,
    ).toBeGreaterThanOrEqual(400);
  expect(fetcher).not.toHaveBeenCalled();
});

test('a valid preview forwards the exact browser Origin and only its single provider without creating an order', async () => {
  fetcher.mockResolvedValue(
    Response.json(
      { error: { code: 'invalid_amount', message: 'Invalid amount' } },
      { status: 400 },
    ),
  );
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    ok: true,
    data: {
      amountUsdCents: '2000',
      methods: { stripe: { ok: false, error: { upstreamCode: 'invalid_amount' } } },
    },
  });
  expect(fetcher).toHaveBeenCalledOnce();
  const [[url, init]] = fetcher.mock.calls;
  expect(new URL(url instanceof Request ? url.url : url.toString()).pathname).toBe(
    '/oneaster/v1/billing/preview',
  );
  expect(new URL(url instanceof Request ? url.url : url.toString()).searchParams.toString()).toBe(
    'provider=stripe&amount_usd_cents=2000',
  );
  expect(init?.method).toBe('GET');
  expect(new Headers(init?.headers).get('origin')).toBe('https://oneaster.test');
  expect(init?.body).toBeUndefined();
});

test('disconnect cancels a preview response body and returns only silent cancellation', async () => {
  const controller = new AbortController();
  const cancel = vi.fn();
  fetcher.mockResolvedValue(
    new Response(new ReadableStream({ cancel }), {
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  const result = POST(request(body, {}, controller.signal));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  controller.abort();
  expect(await (await result).json()).toMatchObject({ error: { kind: 'aborted' } });
  expect(cancel).toHaveBeenCalledOnce();
});

test('a 10 USD WeChat preview preserves the HKD quote from the dedicated read', async () => {
  fetcher.mockResolvedValue(
    Response.json({
      data: {
        amount: 4,
        amount_unit: 'quota_usd',
        currency: 'USD',
        original_pay_usd_cents: '1000',
        pay_usd_cents: '1000',
        discount_usd_cents: '0',
        discount_ratio: '1.0000',
        expected_credits: '400.0000',
        credits_per_usd: 100,
        promotion_codes_enabled: false,
        discount_reason: 'no_discount',
        final_payment_amount_at_checkout: true,
        checkout_currency: 'HKD',
        checkout_amount_minor: '7833',
        checkout_exchange_rate: '7.8329',
        checkout_exchange_rate_date: '2026-12-03',
        checkout_request: {
          amount: 4,
          payment_method: 'stripe',
          expected_checkout_amount_minor: '7833',
        },
      },
    }),
  );
  const response = await POST(request({ ...body, amountUsdCents: '1000', wechat: true }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    ok: true,
    data: {
      methods: {
        stripe: {
          ok: true,
          data: {
            payUsdCents: '1000',
            expectedCredits: '400.0000',
            checkoutRequest: {
              amount: 4,
              payment_method: 'stripe',
              expected_checkout_amount_minor: '7833',
            },
          },
        },
      },
    },
  });
  expect(fetcher).toHaveBeenCalledOnce();
  const [[url, init]] = fetcher.mock.calls;
  expect(url instanceof URL ? url.href : null).toBe(
    `${issuer}/oneaster/v1/billing/stripe/wechat/preview?amount_usd_cents=1000`,
  );
  expect(new Headers(init?.headers).get('origin')).toBe('https://oneaster.test');
});

test('SSR capability reads bind the owner directly and retain real completion times', async () => {
  const before = Date.now();
  const [payment, card] = await Promise.all([
    readPaymentCapabilities(owner),
    readStripeCapabilities(owner),
  ]);
  expect(payment).toMatchObject({
    owner,
    result: { ok: true, data: { minAmountUsdCents: '1500' } },
  });
  expect(card).toMatchObject({ owner, result: { ok: true, data: { minQuantity: 3 } } });
  expect(payment.dataUpdatedAt).toBeGreaterThanOrEqual(before);
  expect(card.dataUpdatedAt).toBeLessThanOrEqual(Date.now());
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each([
  '{"amountUsdCents":"2000","amountUsdCents":"3000","payCurrency":"usdttrc20","providers":["stripe"]}',
  '{"amountUsdCents":"2000","payCurrency":"usdttrc20","providers":["stripe"],"providers":["nowpayments"]}',
  '{"amountUsdCents":"2000","payCurrency":"usdttrc20","providers":["stripe"],"\\u0070roviders":["nowpayments"]}',
])('duplicate JSON fields cannot silently change preview semantics', async (json) => {
  const base = request();
  const duplicate = new Request(base.url, { method: 'POST', headers: base.headers, body: json });
  duplicate.headers.set('Origin', 'https://oneaster.test');
  expect((await POST(duplicate)).status).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
});

test('missing issuer is never a wildcard and is accepted only for an issuer-free authenticated account', async () => {
  const input = request();
  input.headers.delete('X-OneAster-Issuer');
  expect((await stripe(input)).status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) =>
    operation({ ...access, user: { ...access.user, issuer: undefined } }),
  );
  expect((await stripe(input)).status).toBe(200);
});

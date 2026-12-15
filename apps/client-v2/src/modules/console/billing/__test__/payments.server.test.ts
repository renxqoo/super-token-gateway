import { expect, test, vi } from 'vitest';
import type { ConsoleRequest } from '../../service/server';
import { createConsoleRequest } from '../../service/server';
import { createPaymentService } from '../server';
import { rawOrder, capabilities } from './payment-fixtures';

function service(data: unknown) {
  const request = vi.fn<ConsoleRequest>().mockResolvedValue({ ok: true, data });
  return { api: createPaymentService(request), request };
}

test('NOWPayments capability comes from its own API with exact dynamic limits', async () => {
  const { api, request } = service({
    enabled: false,
    currency: 'usd',
    micro_per_usd_cent: '10000',
    min_amount_usd_cents: '123',
    max_amount_usd_cents: '456',
    max_pending_orders: 50,
    pending_order_count: '0',
    pending_order_states: ['creating', 'unknown', 'open'],
    payment_options: ['usdttrc20'],
    default_pay_currency: 'usdttrc20',
    payment_window_seconds: 900,
    archive_enabled: false,
    cancellation_enabled: false,
  });
  expect(await api.capabilities()).toEqual({
    ok: true,
    data: {
      enabled: false,
      currency: 'usd',
      minAmountUsdCents: '123',
      maxAmountUsdCents: '456',
      maxPendingOrders: 50,
      pendingOrderCount: '0',
      paymentOptions: capabilities.paymentOptions.slice(0, 1),
      defaultPayCurrency: 'usdttrc20',
      paymentWindowSeconds: 900,
      archiveEnabled: false,
      cancellationEnabled: false,
    },
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: '/oneaster/v1/billing/nowpayments/capabilities',
  });
});

test.each([true, false])(
  'create sends only USD cents and the original idempotency key, reused=%s',
  async (reused) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          { success: true, data: { reused, order: rawOrder } },
          { status: reused ? 200 : 201 },
        ),
      );
    const api = createPaymentService(
      createConsoleRequest(
        { accessToken: 'test-private-session', upstreamUrl: 'https://api.example', timeoutMs: 100 },
        fetcher,
      ),
    );
    const result = await api.create({
      amountUsdCents: '501',
      payCurrency: 'usdttrc20',
      key: 'a-retained-intent',
      user_id: 'injected',
    });
    expect(result).toMatchObject({
      ok: true,
      data: {
        reused,
        order: {
          id: rawOrder.id,
          invoiceId: '9007199254740994',
          amountUsdCents: '501',
          creditMicro: '5010000',
        },
      },
    });
    const [[requestedUrl]] = fetcher.mock.calls;
    expect(requestedUrl instanceof URL ? requestedUrl.href : '').toBe(
      'https://api.example/oneaster/v1/billing/nowpayments/orders',
    );
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      cache: 'no-store',
      redirect: 'manual',
      body: '{"amount_usd_cents":"501","pay_currency":"usdttrc20"}',
      headers: {
        Authorization: 'Bearer test-private-session',
        'Idempotency-Key': 'a-retained-intent',
      },
    });
  },
);

test.each(['creating', 'unknown'])(
  'a successful %s creation without a checkout remains a queryable order',
  async (state) => {
    const { api } = service({
      reused: false,
      order: { ...rawOrder, state, invoice_id: null, checkout_url: null },
    });
    expect(
      await api.create({ amountUsdCents: '501', payCurrency: 'usdttrc20', key: 'retained' }),
    ).toMatchObject({
      ok: true,
      data: { order: { state, checkoutUrl: null } },
    });
  },
);

test.each([500, '0500', '5.00', '5e2', '0', '-1'])(
  'invalid cents %s never reach Core',
  async (amountUsdCents) => {
    const { api, request } = service(null);
    expect(await api.create({ key: 'original', amountUsdCents })).toEqual({
      ok: false,
      error: { kind: 'validation' },
    });
    expect(request).not.toHaveBeenCalled();
  },
);

test.each(['', ' a', 'a ', 'a\r\nb', 'a'.repeat(129)])(
  'invalid idempotency key %# cannot reach upstream',
  async (key) => {
    const { api, request } = service(null);
    expect(
      await api.create({ key, amountUsdCents: '501', payCurrency: 'usdttrc20' }),
    ).toMatchObject({ ok: false });
    expect(request).not.toHaveBeenCalled();
  },
);

test('detail reads data directly and rejects another order ID', async () => {
  const { api, request } = service(rawOrder);
  expect(await api.read(rawOrder.id)).toMatchObject({
    ok: true,
    data: { id: rawOrder.id, latestPaymentStatus: null },
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: `/oneaster/v1/billing/nowpayments/orders/${rawOrder.id}`,
  });
  expect(await api.read('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')).toMatchObject({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});

test.each([
  { ...rawOrder, amount_usd_cents: 501 },
  { ...rawOrder, user_id: 123 },
  { ...rawOrder, state: 'finished' },
  { ...rawOrder, latest_payment_status: 'paid' },
  { ...rawOrder, created_at: 'yesterday' },
  { ...rawOrder, invoice_id: 123 },
])('malformed upstream order fails closed %#', async (data) => {
  expect(await service(data).api.read(rawOrder.id)).toMatchObject({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});

test('errors retain the stable Core code without exposing an upstream 5xx message', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json(
      {
        success: false,
        data: null,
        error: {
          code: 'nowpayments_disabled',
          message: 'private configuration',
          type: 'oneaster_error',
        },
      },
      { status: 503 },
    ),
  );
  const api = createPaymentService(
    createConsoleRequest(
      { accessToken: 'test', upstreamUrl: 'https://api.example', timeoutMs: 100 },
      fetcher,
    ),
  );
  expect(await api.capabilities()).toEqual({
    ok: false,
    error: { kind: 'network', httpStatus: 503, upstreamCode: 'nowpayments_disabled' },
  });
});

test.each([
  new Response('proxy failed', { status: 502 }),
  new Response('{', { headers: { 'content-type': 'application/json' } }),
])('a non-JSON or truncated proxy response cannot become a paid order %#', async (response) => {
  const api = createPaymentService(
    createConsoleRequest(
      { accessToken: 'test', upstreamUrl: 'https://api.example', timeoutMs: 100 },
      vi.fn<typeof fetch>().mockResolvedValue(response),
    ),
  );
  expect(await api.read(rawOrder.id)).toMatchObject({ ok: false });
});

test('invoice identifiers keep the backend 128-digit string contract without numeric conversion', async () => {
  const invoice = '9'.repeat(128);
  const { api } = service({
    ...rawOrder,
    invoice_id: invoice,
    checkout_url: `https://nowpayments.io/payment/?iid=${invoice}`,
  });
  expect(await api.read(rawOrder.id)).toMatchObject({ ok: true, data: { invoiceId: invoice } });
});

test('creation sends the selected network and rejects a mismatched returned network', async () => {
  const { api, request } = service({
    reused: false,
    order: { ...rawOrder, pay_currency: 'usdcsol' },
  });
  expect(
    await api.create({ key: 'original', amountUsdCents: '501', payCurrency: 'usdcsol' }),
  ).toMatchObject({ ok: true });
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      body: { amount_usd_cents: '501', pay_currency: 'usdcsol' },
      idempotencyKey: 'original',
    }),
  );
  expect(
    await api.create({ key: 'original', amountUsdCents: '501', payCurrency: 'usdttrc20' }),
  ).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
});

test('native currency-code capabilities restore the payment form and preserve exact provider options', async () => {
  const { api } = service({
    enabled: true,
    currency: 'usd',
    min_amount_usd_cents: '500',
    max_amount_usd_cents: '100000',
    max_pending_orders: 50,
    pending_order_count: '0',
    payment_options: [
      'usdttrc20',
      'usdtbsc',
      'usdterc20',
      'usdtmatic',
      'usdcsol',
      'usdcbsc',
      'usdc',
      'usdcmatic',
    ],
    default_pay_currency: 'usdttrc20',
    payment_window_seconds: 900,
    archive_enabled: false,
    cancellation_enabled: false,
  });
  expect(await api.capabilities()).toMatchObject({
    ok: true,
    data: {
      paymentOptions: [
        { payCurrency: 'usdttrc20', asset: 'USDT', network: 'tron', label: 'TRON (TRC20)' },
        { payCurrency: 'usdtbsc', asset: 'USDT', network: 'bsc', label: 'BNB Smart Chain (BEP20)' },
        { payCurrency: 'usdterc20', asset: 'USDT', network: 'ethereum', label: 'Ethereum (ERC20)' },
        { payCurrency: 'usdtmatic', asset: 'USDT', network: 'polygon', label: 'Polygon' },
        { payCurrency: 'usdcsol', asset: 'USDC', network: 'solana', label: 'Solana' },
        { payCurrency: 'usdcbsc', asset: 'USDC', network: 'bsc', label: 'BNB Smart Chain (BEP20)' },
        { payCurrency: 'usdc', asset: 'USDC', network: 'ethereum', label: 'Ethereum (ERC20)' },
        { payCurrency: 'usdcmatic', asset: 'USDC', network: 'polygon', label: 'Polygon' },
      ],
    },
  });
});

test.each([
  ['usdttrc20', 'btc'],
  ['usdttrc20', 'usdttrc20'],
  [{ pay_currency: 'usdttrc20', asset: 'USDT', network: 'tron', label: 'TRON' }],
  [],
])('invalid native currency options fail closed: %j', async (...options) => {
  const { api } = service({
    enabled: true,
    currency: 'usd',
    min_amount_usd_cents: '500',
    max_amount_usd_cents: '100000',
    max_pending_orders: 50,
    pending_order_count: '0',
    payment_options: options,
    default_pay_currency: 'usdttrc20',
    payment_window_seconds: 900,
    archive_enabled: false,
    cancellation_enabled: false,
  });
  expect(await api.capabilities()).toEqual({ ok: false, error: { kind: 'invalid-response' } });
});

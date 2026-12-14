import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createAuthTestAccount } from '../../auth-e2e/create-auth-test-state';
import type { AuthTestAccount } from '../../auth-e2e/auth-test-types';
import {
  startStripeHttpFixture,
  stripeControl,
  stripeFixtureHttpRequest,
  stripeServices,
  stripeSnapshot,
  type StripeHttpFixture,
} from './stripe-fixture-http';

let fixture: StripeHttpFixture;
let account: AuthTestAccount;
beforeAll(async () => {
  fixture = await startStripeHttpFixture();
});
beforeEach(() => {
  account = createAuthTestAccount(
    `stripe-upstream-${fixture.state.accounts.size}`,
    String(200 + fixture.state.accounts.size),
  );
  fixture.state.accounts.set(account.username, account);
});
afterAll(async () => {
  await fixture?.close();
});

const purchaseBody = (amount: unknown = 5) => ({
  amount,
  payment_method: 'stripe',
  success_url: 'https://api.oneaster.ai/billing/return/success',
  cancel_url: 'https://api.oneaster.ai/billing/return/cancel',
});

function post(
  body: unknown,
  path = '/api/user/stripe/pay',
  origin: string | null = fixture.appOrigin,
) {
  return stripeFixtureHttpRequest(`${fixture.origin}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${account.token}`,
      'Content-Type': 'application/json',
      ...(origin === null ? {} : { Origin: origin }),
    },
    body: JSON.stringify(body),
  });
}

it.each([
  [1, '100', '100.0000'],
  [5, '500', '500.0000'],
  [10000, '1000000', '1000000.0000'],
])(
  'real service quotes quantity %i with native string dollars and independent credits',
  async (quantity, cents, credits) => {
    const { stripe } = stripeServices(fixture, account);
    expect(await stripe.preview(String(quantity * 100))).toMatchObject({
      ok: true,
      data: {
        amountUsdCents: cents,
        expectedCredits: credits,
        checkoutRequest: { amount: quantity, payment_method: 'stripe' },
      },
    });
    const snapshot = await stripeSnapshot(fixture, account);
    expect(snapshot.metrics).toEqual({ infoCount: 0, quoteCount: 1, payCount: 0, listCount: 0 });
    expect(snapshot.orders).toEqual([]);
  },
);

it('native creation records exact return body and keeps a numeric pending order without wallet credit', async () => {
  const { stripe, billing } = stripeServices(fixture, account);
  const before = Math.floor(Date.now() / 1000);
  expect(await stripe.create({ amount: 5, payment_method: 'stripe' })).toEqual({
    ok: true,
    data: {
      checkoutUrl: `https://checkout.stripe.com/g/pay/cs_test_fixture_${account.id}_1?locale=en#fixture-fragment`,
      tradeNo: `stripe_fixture_${account.id}_1`,
      preview: { amount: 5, payUsdCents: '500', expectedCredits: '500.0000' },
    },
  });
  const snapshot = await stripeSnapshot(fixture, account);
  expect(snapshot.payBodies).toEqual([purchaseBody()]);
  expect(snapshot.metrics).toEqual({ infoCount: 1, quoteCount: 0, payCount: 1, listCount: 0 });
  expect(snapshot.orders).toEqual([
    {
      id: 1,
      user_id: Number(account.id),
      amount: 5,
      money: 5,
      expected_pay_usd_cents: '500',
      trade_no: `stripe_fixture_${account.id}_1`,
      payment_method: 'stripe',
      payment_provider: 'stripe',
      create_time: expect.any(Number),
      complete_time: 0,
      status: 'pending',
      credit_status: 'none',
      credited_credits: '0.0000',
    },
  ]);
  expect(snapshot.orders[0].create_time).toBeGreaterThanOrEqual(before);
  expect(snapshot.orders[0].create_time).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  expect(snapshot.creditedMicro).toBe('0');
  expect(await billing.wallet()).toMatchObject({ ok: true, data: { balanceMicro: '1234567' } });
  expect(await stripe.list({ page: 1, size: 20 })).toMatchObject({
    ok: true,
    data: {
      total: 1,
      items: [
        {
          id: '1',
          userId: account.id,
          amountUsdCents: '500',
          creditMicro: null,
          completedAt: null,
          status: 'pending',
        },
      ],
    },
  });
});

it('native pay is intentionally non-idempotent and every explicit request creates a new pending order', async () => {
  const { stripe } = stripeServices(fixture, account);
  expect((await stripe.create({ amount: 1, payment_method: 'stripe' })).ok).toBe(true);
  expect((await stripe.create({ amount: 1, payment_method: 'stripe' })).ok).toBe(true);
  const snapshot = await stripeSnapshot(fixture, account);
  expect(snapshot.metrics.payCount).toBe(2);
  expect(snapshot.orders.map(({ id, status }) => ({ id, status }))).toEqual([
    { id: 1, status: 'pending' },
    { id: 2, status: 'pending' },
  ]);
  expect(snapshot.creditedMicro).toBe('0');
});

it('native pay accepts the exact upper quantity boundary without converting it to cents input', async () => {
  expect((await post(purchaseBody(10000))).status).toBe(200);
  const snapshot = await stripeSnapshot(fixture, account);
  expect(snapshot.orders).toMatchObject([{ amount: 10000, money: 10000, status: 'pending' }]);
  expect(snapshot.creditedMicro).toBe('0');
});

it('the WeChat checkout freezes the HKD quote and records the USD amount', async () => {
  const path = '/api/user/stripe/wechat/pay';
  const response = await post(
    { ...purchaseBody(10), expected_checkout_amount_minor: '7833' },
    path,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const { orders } = await stripeSnapshot(fixture, account);
  expect(orders).toMatchObject([{ expected_pay_usd_cents: '1000' }]);
  expect(await response.json()).toMatchObject({
    message: 'success',
    data: {
      trade_no: orders[0].trade_no,
      preview: {
        amount: 10,
        currency: 'USD',
        pay_usd_cents: '1000',
        expected_credits: '1000.0000',
        checkout_currency: 'HKD',
        checkout_amount_minor: '7833',
      },
    },
  });
});

it('a changed WeChat quote returns 409 without recording an order', async () => {
  const response = await post(
    { ...purchaseBody(10), expected_checkout_amount_minor: '7800' },
    '/api/user/stripe/wechat/pay',
  );
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: 'preview_changed' } });
  expect((await stripeSnapshot(fixture, account)).orders).toEqual([]);
});

it('the default USD checkout allows omitted return URLs and returns the native link', async () => {
  const response = await post({ amount: 5, payment_method: 'stripe' });
  expect(response.status).toBe(200);
  const { data } = await response.json();
  expect(data.pay_link).toContain('https://checkout.stripe.com/');
  expect(data).not.toHaveProperty('checkout_method');
  expect(data).not.toHaveProperty('checkout_mode');
  expect(data).not.toHaveProperty('client_secret');
  expect(data.preview).not.toHaveProperty('checkout_currency');
});

it.each([
  { checkout_method: 'card', return_url: 'https://oneaster.ai/wallet' },
  { return_url: 'https://oneaster.ai/wallet' },
  { checkout_method: 'google_pay' },
  { checkout_method: 'apple_pay', success_url: undefined, cancel_url: undefined },
  { checkout_method: 'paypal' },
  { checkout_method: null },
  { expected_checkout_amount_minor: '7833' },
])('invalid hosted checkout selection %j does not create an order', async (selection) => {
  const response = await post({ ...purchaseBody(), ...selection });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: 'invalid_checkout_request' } });
  expect((await stripeSnapshot(fixture, account)).orders).toHaveLength(0);
});

it.each([0, -1, 1.5, 10001, '5', null])(
  'upstream rejects invalid quantity %j without creating an order',
  async (quantity) => {
    expect((await post(purchaseBody(quantity))).status).toBe(400);
    expect((await stripeSnapshot(fixture, account)).orders).toEqual([]);
  },
);

it.each([
  { payment_method: 'nowpayments' },
  { success_url: 'https://foreign.test/success' },
  { cancel_url: 'https://foreign.test/cancel' },
  { extra: true },
])('upstream refuses incorrect checkout body %j', async (change) => {
  expect((await post({ ...purchaseBody(), ...change })).status).toBe(400);
  expect((await stripeSnapshot(fixture, account)).orders).toEqual([]);
});

it.each(['/api/user/stripe/pay'])(
  'actual HTTPS upstream requires matching app Origin for %s',
  async (path) => {
    const body = path.endsWith('amount') ? { amount: 5, payment_method: 'stripe' } : purchaseBody();
    expect((await post(body, path, null)).status).toBe(403);
    expect((await post(body, path, 'https://foreign.test')).status).toBe(403);
    expect((await post(body, path)).status).toBe(200);
    expect((await stripeSnapshot(fixture, account)).orders).toHaveLength(
      path.endsWith('pay') ? 1 : 0,
    );
  },
);

it('capabilities dynamically disable purchases and apply the current integer minimum', async () => {
  const { stripe } = stripeServices(fixture, account);
  expect(
    (
      await stripeControl(fixture, account, {
        action: 'configure',
        settings: { enabled: false, min: 3 },
      })
    ).status,
  ).toBe(200);
  expect(await stripe.capabilities()).toEqual({
    ok: true,
    data: { enabled: false, minQuantity: 3, maxQuantity: 10000 },
  });
  expect(await stripe.create({ amount: 5, payment_method: 'stripe' })).toMatchObject({
    ok: false,
    error: { kind: 'business' },
  });
  expect(
    (await stripeControl(fixture, account, { action: 'configure', settings: { enabled: true } }))
      .status,
  ).toBe(200);
  expect(await stripe.preview(String(2 * 100))).toMatchObject({
    ok: false,
    error: { kind: 'business', httpStatus: 400, upstreamCode: 'invalid_amount' },
  });
  expect(await stripe.preview(String(3 * 100))).toMatchObject({
    ok: true,
    data: { amountUsdCents: '300', checkoutRequest: { amount: 3, payment_method: 'stripe' } },
  });
  const snapshot = await stripeSnapshot(fixture, account);
  expect(snapshot.metrics.payCount).toBe(0);
  expect(snapshot.metrics.quoteCount).toBe(2);
});

it('native pagination preserves accurate totals, newest-first ordering and account isolation', async () => {
  const { stripe } = stripeServices(fixture, account);
  for (const quantity of [1, 5, 2])
    expect((await stripe.create({ amount: quantity, payment_method: 'stripe' })).ok).toBe(true);
  expect(await stripe.list({ page: 1, size: 2 })).toMatchObject({
    ok: true,
    data: {
      page: 1,
      size: 2,
      total: 3,
      items: [
        { id: '3', amount: 2 },
        { id: '2', amount: 5 },
      ],
    },
  });
  expect(await stripe.list({ page: 2, size: 2 })).toMatchObject({
    ok: true,
    data: { page: 2, size: 2, total: 3, items: [{ id: '1', amount: 1 }] },
  });
  expect(await stripe.list({ page: 3, size: 2 })).toEqual({
    ok: true,
    data: { page: 3, size: 2, total: 3, items: [] },
  });
  const other = createAuthTestAccount('stripe-other', '901');
  fixture.state.accounts.set(other.username, other);
  expect(await stripeServices(fixture, other).stripe.list({ page: 1, size: 2 })).toEqual({
    ok: true,
    data: { page: 1, size: 2, total: 0, items: [] },
  });
  expect((await stripeSnapshot(fixture, other)).metrics.payCount).toBe(0);
  expect((await stripeSnapshot(fixture, account)).metrics.payCount).toBe(3);
});

it.each(['p=0&page_size=20', 'p=1&page_size=101', 'p=1.5&page_size=20', 'page_size=20'])(
  'native list rejects malformed pagination %s',
  async (query) => {
    const response = await stripeFixtureHttpRequest(
      `${fixture.origin}/api/user/topup/self?${query}`,
      { headers: { Authorization: `Bearer ${account.token}` } },
    );
    expect(response.status).toBe(400);
  },
);

it('native Stripe endpoints preserve authentication and do not accept arbitrary topup routes', async () => {
  const unauthorized = await stripeFixtureHttpRequest(`${fixture.origin}/api/user/topup/info`);
  expect(unauthorized.status).toBe(401);
  const unknown = await stripeFixtureHttpRequest(`${fixture.origin}/api/user/topup/unknown`, {
    headers: { Authorization: `Bearer ${account.token}` },
  });
  expect(unknown.status).toBe(404);
});

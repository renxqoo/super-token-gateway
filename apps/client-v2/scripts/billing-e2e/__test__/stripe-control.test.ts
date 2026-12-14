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
    `stripe-control-${fixture.state.accounts.size}`,
    String(400 + fixture.state.accounts.size),
  );
  fixture.state.accounts.set(account.username, account);
});
afterAll(async () => {
  await fixture?.close();
});

it('only explicit native success credits 500 once, while pending reads and terminal repeats cannot add credit', async () => {
  const { stripe, billing } = stripeServices(fixture, account);
  expect((await stripe.create({ amount: 5, payment_method: 'stripe' })).ok).toBe(true);
  expect(await billing.wallet()).toMatchObject({ ok: true, data: { balanceMicro: '1234567' } });
  expect((await stripe.list({ page: 1, size: 20 })).ok).toBe(true);
  expect(
    (await stripeControl(fixture, account, { action: 'status', orderId: 1, status: 'success' }))
      .status,
  ).toBe(200);
  expect(await stripe.list({ page: 1, size: 20 })).toMatchObject({
    ok: true,
    data: {
      items: [
        {
          status: 'success',
          completedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
          creditMicro: '5000000',
        },
      ],
    },
  });
  expect(await billing.wallet()).toMatchObject({ ok: true, data: { balanceMicro: '6234567' } });
  expect(
    (await stripeControl(fixture, account, { action: 'status', orderId: 1, status: 'success' }))
      .status,
  ).toBe(200);
  expect(await billing.wallet()).toMatchObject({ ok: true, data: { balanceMicro: '6234567' } });
  expect(
    (await stripeControl(fixture, account, { action: 'status', orderId: 1, status: 'failed' }))
      .status,
  ).toBe(409);
  const snapshot = await stripeSnapshot(fixture, account);
  expect(snapshot.metrics.payCount).toBe(1);
  expect(snapshot.creditedMicro).toBe('5000000');
});

it.each(['failed', 'expired'])('native %s orders never credit the wallet', async (status) => {
  const { stripe, billing } = stripeServices(fixture, account);
  expect((await stripe.create({ amount: 5, payment_method: 'stripe' })).ok).toBe(true);
  expect(
    (await stripeControl(fixture, account, { action: 'status', orderId: 1, status })).status,
  ).toBe(200);
  expect(await stripe.list({ page: 1, size: 20 })).toMatchObject({
    ok: true,
    data: { items: [{ status }] },
  });
  expect(await billing.wallet()).toMatchObject({ ok: true, data: { balanceMicro: '1234567' } });
  expect((await stripeSnapshot(fixture, account)).creditedMicro).toBe('0');
});

it('price mismatch rejects previews and confirmed credits use independent receipt evidence', async () => {
  const { stripe, billing } = stripeServices(fixture, account);
  expect(
    (await stripeControl(fixture, account, { action: 'configure', settings: { quoteCents: 129 } }))
      .status,
  ).toBe(200);
  expect(await stripe.preview('500')).toMatchObject({ ok: false, error: { httpStatus: 409 } });
  expect((await stripe.create({ amount: 5, payment_method: 'stripe' })).ok).toBe(true);
  expect((await stripeSnapshot(fixture, account)).orders).toMatchObject([
    { money: 5, expected_pay_usd_cents: '129' },
  ]);
  expect(await stripe.list({ page: 1, size: 20 })).toMatchObject({
    ok: true,
    data: { items: [{ amount: 5, amountUsdCents: '129', creditMicro: null }] },
  });
  expect(
    (await stripeControl(fixture, account, { action: 'status', orderId: 1, status: 'success' }))
      .status,
  ).toBe(200);
  expect(await billing.wallet()).toMatchObject({ ok: true, data: { balanceMicro: '6234567' } });
});

it('HTTP200 native business failure reaches the real service without creating an order or retry', async () => {
  expect(
    (
      await stripeControl(fixture, account, {
        action: 'configure',
        settings: { payMode: 'business-failure' },
      })
    ).status,
  ).toBe(200);
  const { stripe, billing } = stripeServices(fixture, account);
  expect(await stripe.create({ amount: 5, payment_method: 'stripe' })).toEqual({
    ok: false,
    error: { kind: 'business', httpStatus: 200 },
  });
  expect(await billing.wallet()).toMatchObject({ ok: true, data: { balanceMicro: '1234567' } });
  const snapshot = await stripeSnapshot(fixture, account);
  expect(snapshot.metrics.payCount).toBe(1);
  expect(snapshot.orders).toEqual([]);
});

it('a disconnected creation response leaves a real pending order for read-only recovery without reissuing pay', async () => {
  expect(
    (
      await stripeControl(fixture, account, {
        action: 'configure',
        settings: { payMode: 'disconnect' },
      })
    ).status,
  ).toBe(200);
  const { stripe, billing } = stripeServices(fixture, account);
  expect(await stripe.create({ amount: 5, payment_method: 'stripe' })).toEqual({
    ok: false,
    error: { kind: 'network' },
  });
  expect(await stripe.list({ page: 1, size: 20 })).toMatchObject({
    ok: true,
    data: { total: 1, items: [{ status: 'pending' }] },
  });
  expect(await billing.wallet()).toMatchObject({ ok: true, data: { balanceMicro: '1234567' } });
  const snapshot = await stripeSnapshot(fixture, account);
  expect(snapshot.metrics.payCount).toBe(1);
  expect(snapshot.payBodies).toHaveLength(1);
  expect(snapshot.creditedMicro).toBe('0');
});

it('quote holds expose request count and release the captured price while later quotes see the new price', async () => {
  expect(
    (
      await stripeControl(fixture, account, {
        action: 'configure',
        settings: { quoteMode: 'hold', quoteCents: 475 },
      })
    ).status,
  ).toBe(200);
  const { stripe } = stripeServices(fixture, account);
  const pending = stripe.preview(String(5 * 100));
  await expect.poll(async () => (await stripeSnapshot(fixture, account)).held.quote).toBe(1);
  expect((await stripeSnapshot(fixture, account)).metrics.quoteCount).toBe(1);
  expect(
    (await stripeControl(fixture, account, { action: 'configure', settings: { quoteCents: null } }))
      .status,
  ).toBe(200);
  expect(
    (await stripeControl(fixture, account, { action: 'release', operation: 'quote' })).status,
  ).toBe(200);
  expect(await pending).toMatchObject({ ok: false, error: { httpStatus: 409 } });
  expect(await stripe.preview('700')).toMatchObject({
    ok: true,
    data: { amountUsdCents: '700', checkoutRequest: { amount: 7, payment_method: 'stripe' } },
  });
  expect((await stripeSnapshot(fixture, account)).held.quote).toBe(0);
});

it('held pay is observable before release and releasing another account cannot complete it', async () => {
  const other = createAuthTestAccount('stripe-held-other', '902');
  fixture.state.accounts.set(other.username, other);
  expect(
    (await stripeControl(fixture, account, { action: 'configure', settings: { payMode: 'hold' } }))
      .status,
  ).toBe(200);
  const { stripe, billing } = stripeServices(fixture, account);
  const pending = stripe.create({ amount: 5, payment_method: 'stripe' });
  await expect.poll(async () => (await stripeSnapshot(fixture, account)).held.pay).toBe(1);
  expect(
    (await stripeControl(fixture, other, { action: 'release', operation: 'pay' })).status,
  ).toBe(200);
  const snapshot = await stripeSnapshot(fixture, account);
  expect(snapshot.held.pay).toBe(1);
  expect(snapshot.metrics.payCount).toBe(1);
  expect(snapshot.orders).toMatchObject([{ status: 'pending' }]);
  expect(await billing.wallet()).toMatchObject({ ok: true, data: { balanceMicro: '1234567' } });
  expect(
    (await stripeControl(fixture, account, { action: 'release', operation: 'pay' })).status,
  ).toBe(200);
  expect(await pending).toMatchObject({
    ok: true,
    data: { checkoutUrl: expect.stringContaining('cs_test_fixture_') },
  });
  expect((await stripeSnapshot(fixture, account)).held.pay).toBe(0);
});

it('client cancellation removes held responses but preserves the already created pending order', async () => {
  expect(
    (await stripeControl(fixture, account, { action: 'configure', settings: { payMode: 'hold' } }))
      .status,
  ).toBe(200);
  const controller = new AbortController();
  const pending = stripeFixtureHttpRequest(`${fixture.origin}/api/user/stripe/pay`, {
    method: 'POST',
    signal: controller.signal,
    headers: { Authorization: `Bearer ${account.token}`, Origin: fixture.appOrigin },
    body: JSON.stringify({
      amount: 5,
      payment_method: 'stripe',
      success_url: 'https://api.oneaster.ai/billing/return/success',
      cancel_url: 'https://api.oneaster.ai/billing/return/cancel',
    }),
  });
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await expect.poll(async () => (await stripeSnapshot(fixture, account)).held.pay).toBe(1);
  controller.abort();
  await rejected;
  await expect.poll(async () => (await stripeSnapshot(fixture, account)).held.pay).toBe(0);
  expect((await stripeSnapshot(fixture, account)).orders).toMatchObject([{ status: 'pending' }]);
});

it.each([
  { action: 'configure', settings: { min: 0 } },
  { action: 'configure', settings: { min: 1.5 } },
  { action: 'configure', settings: { min: 10001 } },
  { action: 'configure', settings: { enabled: 'true' } },
  { action: 'configure', settings: { quoteCents: 0 } },
  { action: 'configure', settings: { quoteCents: 1.5 } },
  { action: 'configure', settings: { quoteMode: 'delayed' } },
  { action: 'configure', settings: { payMode: 'success' } },
  { action: 'configure', settings: { enabled: false, unknown: true } },
  { action: 'release', operation: 'all' },
  { action: 'status', orderId: 1, status: 'pending' },
  { action: 'inspect', unknown: true },
])('control rejects invalid input atomically: %j', async (body) => {
  expect((await stripeControl(fixture, account, body)).status).toBe(400);
  expect((await stripeSnapshot(fixture, account)).settings).toMatchObject({
    enabled: true,
    min: 1,
    payMode: 'normal',
    quoteMode: 'normal',
    quoteCents: null,
  });
});

it('control requires the selected account credentials and cannot mutate another account order', async () => {
  account.password = 'unique-stripe-control-password';
  const other = createAuthTestAccount('stripe-control-other', '903');
  fixture.state.accounts.set(other.username, other);
  expect(
    (await stripeServices(fixture, account).stripe.create({ amount: 5, payment_method: 'stripe' }))
      .ok,
  ).toBe(true);
  expect(
    (await stripeControl(fixture, account, { action: 'inspect', password: other.password })).status,
  ).toBe(403);
  expect(
    (await stripeControl(fixture, account, { action: 'inspect', username: 'missing-account' }))
      .status,
  ).toBe(403);
  expect(
    (await stripeControl(fixture, other, { action: 'status', orderId: 1, status: 'success' }))
      .status,
  ).toBe(404);
  expect((await stripeSnapshot(fixture, account)).orders).toMatchObject([{ status: 'pending' }]);
  expect(
    (await stripeControl(fixture, account, { action: 'status', orderId: 1, status: 'success' }))
      .status,
  ).toBe(200);
  expect(await stripeServices(fixture, other).billing.wallet()).toMatchObject({
    ok: true,
    data: { balanceMicro: '1234567' },
  });
  const snapshot = await stripeSnapshot(fixture, account);
  expect(JSON.stringify(snapshot)).not.toContain(account.password);
  expect(JSON.stringify(snapshot)).not.toContain(account.token);
});

it('replacing an authentication account does not expose the previous account object orders or credits', async () => {
  expect(
    (await stripeServices(fixture, account).stripe.create({ amount: 5, payment_method: 'stripe' }))
      .ok,
  ).toBe(true);
  expect(
    (await stripeControl(fixture, account, { action: 'status', orderId: 1, status: 'success' }))
      .status,
  ).toBe(200);
  const replacement = createAuthTestAccount(account.username, account.id);
  fixture.state.accounts.set(account.username, replacement);
  expect(await stripeServices(fixture, replacement).stripe.list({ page: 1, size: 20 })).toEqual({
    ok: true,
    data: { page: 1, size: 20, total: 0, items: [] },
  });
  expect(await stripeServices(fixture, replacement).billing.wallet()).toMatchObject({
    ok: true,
    data: { balanceMicro: '1234567' },
  });
  expect((await stripeSnapshot(fixture, replacement)).metrics.payCount).toBe(0);
});

it('closing the test proxy disposes held quote and pay responses without timers or live connections', async () => {
  const isolated = await startStripeHttpFixture();
  const local = createAuthTestAccount('stripe-close', '904');
  isolated.state.accounts.set(local.username, local);
  try {
    expect(
      (
        await stripeControl(isolated, local, {
          action: 'configure',
          settings: { quoteMode: 'hold', payMode: 'hold' },
        })
      ).status,
    ).toBe(200);
    const { stripe } = stripeServices(isolated, local);
    const pending = Promise.all([
      stripe.preview(String(5 * 100)),
      stripe.create({ amount: 5, payment_method: 'stripe' }),
    ]);
    await expect
      .poll(async () => (await stripeSnapshot(isolated, local)).held)
      .toEqual({ quote: 1, pay: 1 });
    await isolated.closeProxy();
    expect(await pending).toMatchObject([
      { ok: false, error: { kind: expect.stringMatching(/^(network|invalid-response)$/) } },
      { ok: false, error: { kind: expect.stringMatching(/^(network|invalid-response)$/) } },
    ]);
  } finally {
    await isolated.close();
  }
});

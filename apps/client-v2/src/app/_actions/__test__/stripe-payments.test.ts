import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AuthResult } from '../../../modules/auth';
import type { AuthenticatedAccess } from '../../../modules/auth/server';
import { createStripeCheckout } from '../payments';

const authenticate = vi.hoisted(() => vi.fn());
vi.mock('../../../modules/auth/server', () => ({ runNextAuthenticatedRequest: authenticate }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ origin: 'https://oneaster.ai' })),
}));
const owner = { id: '42', issuer: 'core-test' };
const access: AuthenticatedAccess = {
  user: { ...owner, username: 'alice', displayName: 'Alice' },
  accessToken: 'private-session',
  upstreamUrl: 'https://api.example',
  timeoutMs: 100,
};

beforeEach(() => {
  authenticate
    .mockReset()
    .mockImplementation(
      (operation: (access: AuthenticatedAccess) => Promise<AuthResult<unknown>>) =>
        operation(access),
    );
});
afterEach(() => vi.unstubAllGlobals());

test.each([false, true])(
  'Stripe creation selects the native endpoint for the quote (WeChat %s) and uses trusted return URLs',
  async (wechat) => {
    const selection = wechat ? { expected_checkout_amount_minor: '3917' } : {};
    const checkoutFields = wechat
      ? { checkout_currency: 'HKD', checkout_amount_minor: '3917' }
      : {};
    const endpoint = wechat ? '/api/user/stripe/wechat/pay' : '/api/user/stripe/pay';
    const fetcher = vi.fn<typeof fetch>((url) => {
      const path = url instanceof URL ? url.pathname : null;
      if (path === '/api/user/topup/info')
        return Promise.resolve(
          Response.json({
            success: true,
            data: { enable_stripe_topup: true, stripe_min_topup: 1 },
          }),
        );
      if (path === endpoint)
        return Promise.resolve(
          Response.json({
            message: 'success',
            data: {
              pay_link: 'https://checkout.stripe.com/c/pay/cs_live_contract',
              trade_no: 'ref_action',
              preview: {
                amount: 5,
                currency: 'USD',
                pay_usd_cents: '500',
                expected_credits: '530.0000',
                ...checkoutFields,
              },
            },
          }),
        );
      return Promise.resolve(
        Response.json({ success: true, data: { page: 1, page_size: 20, total: 0, items: [] } }),
      );
    });
    vi.stubGlobal('fetch', fetcher);
    expect(
      await createStripeCheckout(owner, {
        amount: 5,
        payment_method: 'stripe',
        ...selection,
      }),
    ).toEqual({
      ok: true,
      data: {
        checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_live_contract',
        tradeNo: 'ref_action',
        preview: {
          amount: 5,
          payUsdCents: '500',
          expectedCredits: '530.0000',
          ...(wechat && { checkoutHkdMinor: '3917' }),
        },
      },
    });
    expect(authenticate.mock.calls.map(([, mutation]) => mutation)).toEqual([true]);
    const payment = fetcher.mock.calls.filter(
      ([url]) => url instanceof URL && url.pathname === endpoint,
    );
    expect(payment).toHaveLength(1);
    const [[, options]] = payment;
    expect(JSON.parse(typeof options?.body === 'string' ? options.body : 'null')).toEqual({
      amount: 5,
      payment_method: 'stripe',
      ...selection,
      success_url: 'https://api.oneaster.ai/billing/return/success',
      cancel_url: 'https://api.oneaster.ai/billing/return/cancel',
    });
    expect(new Headers(payment[0][1]?.headers).get('Origin')).toBe('https://oneaster.ai');
  },
);

test.each([
  null,
  undefined,
  { id: '42', issuer: 'other-core' },
  { id: '41', issuer: owner.issuer },
])('changed or missing Stripe owner %j cannot reach native APIs', async (value) => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const result: unknown = await Reflect.apply(createStripeCheckout, undefined, [
    value,
    { amount: 5, payment_method: 'stripe' },
  ]);
  expect(result).toEqual({ ok: false, error: { kind: 'session-changed' } });
  expect(fetcher).not.toHaveBeenCalled();
});

test('an unknown native create result is returned once without replaying pay', async () => {
  const fetcher = vi.fn<typeof fetch>((url) =>
    url instanceof URL && url.pathname.endsWith('/api/user/topup/info')
      ? Promise.resolve(
          Response.json({
            success: true,
            data: { enable_stripe_topup: true, stripe_min_topup: 1 },
          }),
        )
      : Promise.reject(new Error('connection lost after possible checkout creation')),
  );
  vi.stubGlobal('fetch', fetcher);
  expect(await createStripeCheckout(owner, { amount: 1, payment_method: 'stripe' })).toEqual({
    ok: false,
    error: { kind: 'network' },
  });
  expect(
    fetcher.mock.calls.filter(
      ([url]) => url instanceof URL && url.pathname.endsWith('/api/user/stripe/pay'),
    ),
  ).toHaveLength(1);
});

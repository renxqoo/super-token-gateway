import { expect, test, vi } from 'vitest';
import { createConsoleRequest } from '../../service/server';
import { createTopupPreviewService } from '../server';

const stripe = {
  provider: 'stripe',
  amount_usd_cents: '1000',
  currency: 'USD',
  original_pay_usd_cents: '1000',
  pay_usd_cents: '1000',
  discount_usd_cents: '0',
  discount_ratio: '1.0000',
  expected_credits: '537.6789',
  credits_per_usd: 100,
  credit_basis: 'purchased_quota',
  fee_usd_cents: null,
  estimated_net_credits: null,
  fee_mode: null,
  promotion_codes_enabled: true,
  discount_reason: 'checkout_promotion_only',
  final_payment_amount_at_checkout: true,
  checkout_request: { amount: 4, payment_method: 'stripe' },
};
const now = {
  ...stripe,
  provider: 'nowpayments',
  expected_credits: '1000.0000',
  credit_basis: 'net_settlement',
  fee_mode: 'deduct',
  promotion_codes_enabled: false,
  discount_reason: 'no_discount',
  checkout_request: { amount_usd_cents: '1000', pay_currency: 'usdcsol', fee_mode: 'deduct' },
};
function setup(change: unknown = stripe, status = 200) {
  const fetcher = vi.fn<typeof fetch>((url) => {
    const data =
      url instanceof URL && url.searchParams.get('provider') === 'nowpayments' ? now : change;
    return Promise.resolve(
      Response.json(
        status === 200 || data === now
          ? { data }
          : { error: { code: 'preview_changed', message: 'Refresh preview' } },
        { status: data === now ? 200 : status },
      ),
    );
  });
  const service = createTopupPreviewService(
    createConsoleRequest(
      { accessToken: 'test', upstreamUrl: 'https://core.test', timeoutMs: 100 },
      fetcher,
    ),
  );
  return { service, fetcher };
}

test('one BFF preview returns independent authoritative provider credits and exact checkout requests without assuming Stripe unit price', async () => {
  const { service, fetcher } = setup();
  const result = await service.preview({ amountUsdCents: '1000', payCurrency: 'usdcsol' });
  expect(result).toMatchObject({
    ok: true,
    data: {
      amountUsdCents: '1000',
      methods: {
        stripe: {
          ok: true,
          data: {
            expectedCredits: '537.6789',
            checkoutRequest: { amount: 4, payment_method: 'stripe' },
            promotionCodesEnabled: true,
          },
        },
        nowpayments: {
          ok: true,
          data: {
            expectedCredits: '1000.0000',
            feeUsdCents: null,
            estimatedNetCredits: null,
            feeMode: 'deduct',
            creditBasis: 'net_settlement',
            checkoutRequest: now.checkout_request,
          },
        },
      },
    },
  });
  expect(fetcher.mock.calls.map(([url]) => (url instanceof URL ? url.href : null))).toEqual([
    'https://core.test/oneaster/v1/billing/preview?provider=stripe&amount_usd_cents=1000',
    'https://core.test/oneaster/v1/billing/preview?provider=nowpayments&amount_usd_cents=1000&pay_currency=usdcsol',
  ]);
  for (const [, options] of fetcher.mock.calls)
    expect(options).toMatchObject({ method: 'GET', cache: 'no-store', body: undefined });
});

test('a provider preview failure does not remove the other payment method', async () => {
  expect(
    await setup(null, 409).service.preview({ amountUsdCents: '1000', payCurrency: 'usdcsol' }),
  ).toMatchObject({
    ok: true,
    data: {
      methods: {
        stripe: { ok: false, error: { httpStatus: 409, upstreamCode: 'preview_changed' } },
        nowpayments: { ok: true },
      },
    },
  });
});

const rangeError = {
  code: 'topup_amount_out_of_range',
  message: 'Outside the supported range',
  provider: 'stripe',
  currency: 'USD',
  amount_usd_cents: '1000',
  min_amount_usd_cents: '1025',
  max_amount_usd_cents: '98750',
  step_usd_cents: '25',
};
test.each([
  { change: {}, valid: true },
  { change: { provider: 'nowpayments' }, valid: false },
  { change: { currency: 'EUR' }, valid: false },
  { change: { amount_usd_cents: '1500' }, valid: false },
  { change: { step_usd_cents: null }, valid: true },
  { change: { step_usd_cents: 'invalid' }, valid: false },
  {
    change: { min_amount_usd_cents: null, max_amount_usd_cents: null, step_usd_cents: null },
    valid: false,
  },
  { change: { min_amount_usd_cents: '100000' }, valid: false },
])(
  'Stripe preview keeps only confirmed limits for the requested quote with $change',
  async ({ change, valid }) => {
    const errorBody = { ...rangeError, ...change };
    const request = createConsoleRequest(
      { accessToken: 'test', upstreamUrl: 'https://core.test', timeoutMs: 100 },
      () => Promise.resolve(Response.json({ error: errorBody }, { status: 400 })),
    );
    const result = await createTopupPreviewService(request).preview({
      amountUsdCents: '1000',
      payCurrency: 'usdcsol',
      providers: ['stripe'],
    });
    expect(result).toMatchObject({
      ok: true,
      data: {
        methods: {
          stripe: {
            ok: false,
            error: {
              upstreamCode: 'topup_amount_out_of_range',
              message: 'Outside the supported range',
            },
          },
        },
      },
    });
    if (!result.ok || result.data.methods.stripe?.ok !== false)
      throw new Error('Expected a Stripe preview rejection');
    const { error } = result.data.methods.stripe;
    if (valid)
      expect(error).toHaveProperty('previewAmountLimits', {
        provider: 'stripe',
        minimum: '1025',
        maximum: '98750',
        step: errorBody.step_usd_cents,
      });
    else expect(error).not.toHaveProperty('previewAmountLimits');
  },
);

test('changing the crypto network can preview only NOWPayments', async () => {
  const { service, fetcher } = setup();
  expect(
    await service.preview({
      amountUsdCents: '1000',
      payCurrency: 'usdcsol',
      providers: ['nowpayments'],
    }),
  ).toMatchObject({ ok: true, data: { methods: { nowpayments: { ok: true } } } });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][0] instanceof URL ? fetcher.mock.calls[0][0].href : null).toContain(
    'provider=nowpayments',
  );
});

test.each([
  { amount_usd_cents: '999' },
  { currency: 'EUR' },
  { expected_credits: '1e3' },
  { expected_credits: `${'9'.repeat(101)}.0000` },
  { expected_credits: '900719925474.0992' },
  { fee_usd_cents: '0' },
  { checkout_request: { amount: 4.5, payment_method: 'stripe' } },
])('malformed preview %j never supplies a checkout', async (change) => {
  expect(
    await setup({ ...stripe, ...change }).service.preview({
      amountUsdCents: '1000',
      payCurrency: 'usdcsol',
    }),
  ).toMatchObject({
    ok: true,
    data: { methods: { stripe: { ok: false, error: { kind: 'invalid-response' } } } },
  });
});

test.each(['0', '01000', '10.00'])(
  'invalid principal %s does not query Core',
  async (amountUsdCents) => {
    const { service, fetcher } = setup();
    expect(await service.preview({ amountUsdCents, payCurrency: 'usdcsol' })).toMatchObject({
      ok: false,
      error: { kind: 'validation' },
    });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test('a large positive principal is forwarded to Core for the payment decision', async () => {
  const { service, fetcher } = setup(null, 409);
  const amountUsdCents = '312312312312312300';
  const result = await service.preview({
    amountUsdCents,
    payCurrency: 'usdcsol',
    providers: ['stripe'],
  });
  expect(result).toMatchObject({
    ok: true,
    data: { methods: { stripe: { ok: false, error: { httpStatus: 409 } } } },
  });
  expect(fetcher.mock.calls[0][0] instanceof URL ? fetcher.mock.calls[0][0].href : null).toContain(
    `amount_usd_cents=${amountUsdCents}`,
  );
});

test.each([
  ['49', false],
  ['50', true],
  ['99999999', true],
  ['100000000', false],
] as const)(
  'a Stripe preview for %s cents respects the supported checkout charge range',
  async (amountUsdCents, valid) => {
    const { service } = setup({
      ...stripe,
      amount_usd_cents: amountUsdCents,
      original_pay_usd_cents: amountUsdCents,
      pay_usd_cents: amountUsdCents,
    });
    const result = await service.preview({
      amountUsdCents,
      payCurrency: 'usdcsol',
      providers: ['stripe'],
    });
    expect(result).toMatchObject({
      ok: true,
      data: {
        methods: {
          stripe: valid
            ? { ok: true, data: { payUsdCents: amountUsdCents, expectedCredits: '537.6789' } }
            : { ok: false, error: { kind: 'invalid-response' } },
        },
      },
    });
  },
);

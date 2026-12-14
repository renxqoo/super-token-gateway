import { expect, test } from 'vitest';
import { setup, info } from './stripe-service-fixture';

const checkoutUrl = 'https://checkout.stripe.com/c/pay/cs_live_contract#retained-fragment';
const receipt = {
  pay_link: checkoutUrl,
  trade_no: 'ref_created',
  preview: { amount: 1, currency: 'USD', pay_usd_cents: '175', expected_credits: '248.4321' },
};
test('Stripe capability reads only the native switch and minimum', async () => {
  const { api, fetcher } = setup(() => Response.json({}), {
    ...info,
    stripe_min_topup: 3,
    enable_stripe_topup: false,
  });
  expect(await api.capabilities()).toEqual({
    ok: true,
    data: { enabled: false, minQuantity: 3, maxQuantity: 10000 },
  });
  const [[url]] = fetcher.mock.calls;
  expect(url instanceof URL ? url.href : null).toBe(
    'https://api.example/safe-prefix/api/user/topup/info',
  );
});

test.each([1, 10000])(
  'Stripe creation accepts boundary quantity %s and fixes both return URLs',
  async (quantity) => {
    const { api, fetcher } = setup(() =>
      Response.json({
        message: 'success',
        data: { ...receipt, preview: { ...receipt.preview, amount: quantity } },
      }),
    );
    expect(
      await api.create({
        amount: quantity,
        payment_method: 'stripe',
        key: 'not-a-Stripe-contract',
        success_url: 'https://evil.example',
      }),
    ).toEqual({
      ok: true,
      data: {
        checkoutUrl,
        tradeNo: 'ref_created',
        preview: { amount: quantity, payUsdCents: '175', expectedCredits: '248.4321' },
      },
    });
    const [, [url, options]] = fetcher.mock.calls;
    expect(JSON.parse(typeof options?.body === 'string' ? options.body : 'null')).toEqual({
      amount: quantity,
      payment_method: 'stripe',
      success_url: 'https://api.oneaster.ai/billing/return/success',
      cancel_url: 'https://api.oneaster.ai/billing/return/cancel',
    });
    expect(new Headers(options?.headers).has('Idempotency-Key')).toBe(false);
    expect(url instanceof URL ? url.href : null).toBe(
      'https://api.example/safe-prefix/api/user/stripe/pay',
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

test.each([
  { checkout_method: 'card' },
  { checkout_method: 'alipay' },
  { checkout_method: 'wechat_pay' },
  { checkout_method: null },
  { return_url: 'https://example.org/return' },
  { expected_checkout_amount_minor: '399' },
  { expected_checkout_amount_minor: '07833' },
  { expected_checkout_amount_minor: '100000000' },
  { expected_checkout_amount_minor: 7833 },
])('a retired option or invalid HKD guard %j is rejected before a purchase', async (fields) => {
  const { api, fetcher } = setup(() => Response.json({ message: 'success', data: receipt }));
  expect(await api.create({ amount: 1, payment_method: 'stripe', ...fields })).toEqual({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([
  [undefined, { checkout_currency: 'HKD', checkout_amount_minor: '7833' }],
  ['7833', {}],
  ['7833', { checkout_currency: 'HKD', checkout_amount_minor: '7834' }],
  ['7833', { checkout_currency: 'USD', checkout_amount_minor: '7833' }],
])(
  'a receipt whose collection amount or currency differs from the request is rejected: %j, %j',
  async (minor, projection) => {
    const { api, fetcher } = setup(() =>
      Response.json({
        message: 'success',
        data: { ...receipt, preview: { ...receipt.preview, ...projection } },
      }),
    );
    expect(
      await api.create({
        amount: 1,
        payment_method: 'stripe',
        expected_checkout_amount_minor: minor,
      }),
    ).toEqual({ ok: false, error: { kind: 'invalid-response' } });
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  },
);

test.each([
  { client_secret: 'synthetic' },
  { checkout_method: null, checkout_mode: null },
  { checkout_mode: 'hosted' },
  { checkout_method: 'alipay' },
  { checkout_method: 'auto', checkout_mode: 'hosted' },
  { checkout_method: 'wechat_pay', checkout_mode: 'hosted' },
  { checkout_method: 'alipay', checkout_mode: 'custom', client_secret: 'synthetic' },
])('an unsupported receipt %j does not open another checkout or replay the order', async (echo) => {
  const { api, fetcher } = setup(() =>
    Response.json({ message: 'success', data: { ...receipt, ...echo } }),
  );
  expect(await api.create({ amount: 1, payment_method: 'stripe' })).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each([
  null,
  {},
  { payment_method: 'stripe', amount: 0 },
  { payment_method: 'stripe', amount: 10001 },
  { payment_method: 'stripe', amount: 1.5 },
  { payment_method: 'stripe', amount: '5' },
  { payment_method: 'stripe', amount: Number.MAX_SAFE_INTEGER + 1 },
])('invalid quantity never starts native requests: %j', async (input) => {
  const { api, fetcher } = setup(() => Response.json({}));
  expect(await api.create(input)).toMatchObject({ ok: false, error: { kind: 'validation' } });
  expect(fetcher).not.toHaveBeenCalled();
});

test.each(['c', 'g'])(
  'a valid /%s/pay/ pay_link is not misclassified as an unknown creation',
  async (path) => {
    const payLink = `https://checkout.stripe.com/${path}/pay/cs_live_contract?locale=en#retained-fragment`;
    const { api, fetcher } = setup(() =>
      Response.json({ message: 'success', data: { ...receipt, pay_link: payLink } }),
    );
    expect(await api.create({ amount: 1, payment_method: 'stripe' })).toMatchObject({
      ok: true,
      data: { checkoutUrl: payLink },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

test.each([
  ['below dynamic minimum', { ...info, stripe_min_topup: 6 }, 'validation'],
  ['disabled', { ...info, enable_stripe_topup: false }, 'business'],
] as const)('a %s purchase cannot reach pay or amount', async (_name, capabilities, kind) => {
  const { api, fetcher } = setup(() => Response.json({}), capabilities);
  expect(await api.create({ payment_method: 'stripe', amount: 5 })).toMatchObject({
    ok: false,
    error: { kind },
  });
  expect(
    fetcher.mock.calls.every(
      ([url]) => url instanceof URL && url.pathname.endsWith('/api/user/topup/info'),
    ),
  ).toBe(true);
});

test.each([
  null,
  { enable_stripe_topup: 'true', stripe_min_topup: 1 },
  { ...info, stripe_min_topup: '1' },
  { ...info, stripe_min_topup: 1.5 },
  { ...info, stripe_min_topup: 0 },
  { ...info, stripe_min_topup: 10001 },
])('malformed capability fails closed: %j', async (data) => {
  expect(await setup(() => Response.json({}), data).api.capabilities()).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});

test.each([
  { message: 'error', data: 'private upstream payment failure' },
  { message: 'error', data: 'Stripe price unavailable', message_key: 'Stripe price unavailable' },
  { success: false, message: 'failed' },
])('HTTP 200 native business failure is not a checkout or quote: %j', async (response) => {
  const { api, fetcher } = setup(() => Response.json(response));
  expect(await api.create({ payment_method: 'stripe', amount: 1 })).toEqual({
    ok: false,
    error: { kind: 'business', httpStatus: 200 },
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each([
  {},
  { ...receipt, pay_link: 'https://evil.example/c/pay/session' },
  { ...receipt, pay_link: null },
  { ...receipt, client_secret: 'synthetic' },
  { ...receipt, checkout_method: 'apple_pay', checkout_mode: 'custom' },
  { ...receipt, trade_no: null },
  { ...receipt, trade_no: '  ' },
  { ...receipt, trade_no: 'ref_a\nref_b' },
  { ...receipt, preview: undefined },
  { ...receipt, preview: { ...receipt.preview, currency: 'EUR' } },
  { ...receipt, preview: { ...receipt.preview, amount: 0 } },
  { ...receipt, preview: { ...receipt.preview, amount: 2 } },
  { ...receipt, preview: { ...receipt.preview, pay_usd_cents: '49' } },
  { ...receipt, preview: { ...receipt.preview, expected_credits: '0.0000' } },
  { ...receipt, preview: { ...receipt.preview, expected_credits: '900719925474.0992' } },
])(
  'an invalid checkout URL, order number or creation quote is rejected without retry: %j',
  async (data) => {
    const { api, fetcher } = setup(() => Response.json({ message: 'success', data }));
    expect(await api.create({ payment_method: 'stripe', amount: 1 })).toEqual({
      ok: false,
      error: { kind: 'invalid-response' },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

import { expect, test } from 'vitest';
import { setup } from './stripe-service-fixture';

const order = {
  id: 12,
  user_id: 42,
  amount: 5,
  money: 5,
  trade_no: 'ref_contract',
  payment_method: 'stripe',
  payment_provider: 'stripe',
  create_time: 1794182400,
  complete_time: 0,
  status: 'pending',
};

test('native history preserves all providers, exact pagination, cents, and Unix seconds', async () => {
  const { api, fetcher } = setup(() =>
    Response.json({
      success: true,
      data: {
        page: 2,
        page_size: 2,
        total: 4,
        items: [
          {
            ...order,
            money: 12.375,
            expected_pay_usd_cents: '529',
            status: 'success',
            complete_time: 1794182460,
          },
          { ...order, id: 11, amount: 900, payment_method: 'alipay', payment_provider: 'epay' },
        ],
      },
    }),
  );
  expect(await api.list({ page: 2, size: 2 })).toEqual({
    ok: true,
    data: {
      page: 2,
      size: 2,
      total: 4,
      items: [
        {
          id: '12',
          userId: '42',
          amount: 5,
          amountUsdCents: '529',
          creditMicro: null,
          tradeNo: 'ref_contract',
          paymentMethod: 'stripe',
          paymentProvider: 'stripe',
          createdAt: '2026-11-09T00:00:00.000Z',
          completedAt: '2026-11-09T00:01:00.000Z',
          status: 'success',
        },
        {
          id: '11',
          userId: '42',
          amount: 900,
          amountUsdCents: '500',
          creditMicro: null,
          tradeNo: 'ref_contract',
          paymentMethod: 'alipay',
          paymentProvider: 'epay',
          createdAt: '2026-11-09T00:00:00.000Z',
          completedAt: null,
          status: 'pending',
        },
      ],
    },
  });
  const [[url]] = fetcher.mock.calls;
  expect(url instanceof URL ? url.href : null).toBe(
    'https://api.example/safe-prefix/api/user/topup/self?p=2&page_size=2',
  );
});

test.each([
  {
    name: 'legacy Stripe provider omitted with snapshot',
    provider: '',
    method: 'stripe',
    money: 3.125,
    snapshot: '123',
    expected: '123',
  },
  {
    name: 'legacy Stripe missing quote',
    provider: '',
    method: 'stripe',
    money: 5.01,
    snapshot: undefined,
    expected: null,
  },
  {
    name: 'Stripe null quote',
    provider: 'stripe',
    method: 'stripe',
    money: 6.5,
    snapshot: null,
    expected: null,
  },
  {
    name: 'Stripe zero snapshot',
    provider: 'stripe',
    method: 'stripe',
    money: 7.125,
    snapshot: '0',
    expected: null,
  },
  {
    name: 'a completed Stripe checkout with unknown actual charge',
    provider: 'stripe',
    method: 'stripe',
    money: 0,
    snapshot: '999',
    expected: '999',
  },
  {
    name: 'int64 Stripe quote above JavaScript integer precision',
    provider: 'stripe',
    method: 'stripe',
    money: 1,
    snapshot: '9007199254740993',
    expected: '9007199254740993',
  },
  {
    name: 'another provider with Stripe as its method',
    provider: 'epay',
    method: 'stripe',
    money: 0,
    snapshot: '999',
    expected: '0',
  },
])(
  '$name preserves the order and only its authoritative amount',
  async ({ provider, method, money, snapshot, expected }) => {
    const item = {
      ...order,
      status: 'success',
      money,
      expected_pay_usd_cents: snapshot,
      payment_provider: provider,
      payment_method: method,
    };
    const { api } = setup(() =>
      Response.json({ success: true, data: { page: 1, page_size: 20, total: 1, items: [item] } }),
    );
    expect(await api.list({ page: 1, size: 20 })).toMatchObject({
      ok: true,
      data: { items: [{ amountUsdCents: expected, status: 'success' }] },
    });
  },
);

test.each(['pending', 'success', 'expired', 'failed'])(
  'native status %s is kept without declaring wallet success',
  async (status) => {
    const { api } = setup(() =>
      Response.json({
        success: true,
        data: { page: 1, page_size: 20, total: 1, items: [{ ...order, status }] },
      }),
    );
    expect(await api.list({ page: 1, size: 20 })).toMatchObject({
      ok: true,
      data: { items: [{ status }] },
    });
  },
);

test.each([
  { id: '12' },
  { id: Number.MAX_SAFE_INTEGER + 1 },
  { user_id: 1.5 },
  { amount: -1 },
  { amount: Number.MAX_SAFE_INTEGER + 1 },
  { payment_provider: 'epay', money: '5' },
  { payment_provider: 'epay', money: 0.001 },
  { payment_provider: 'epay', money: -1 },
  { payment_provider: 'epay', money: 90071992547409.92 },
  { expected_pay_usd_cents: '9223372036854775808' },
  { expected_pay_usd_cents: -1 },
  { expected_pay_usd_cents: '01' },
  { create_time: 1794182400.5 },
  { complete_time: -1 },
  { create_time: 8640000000001 },
  { status: 'paid' },
  { trade_no: 'bad\nreference' },
])('malformed native row cannot be silently dropped: %j', async (change) => {
  const { api } = setup(() =>
    Response.json({
      success: true,
      data: { page: 1, page_size: 20, total: 1, items: [{ ...order, ...change }] },
    }),
  );
  expect(await api.list({ page: 1, size: 20 })).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});

test.each([
  { page: 2, page_size: 20, total: 1, items: [order] },
  { page: 1, page_size: 10, total: 1, items: [order] },
  { page: 1, page_size: 20, total: '1', items: [order] },
  { page: 1, page_size: 20, total: 0, items: [order] },
  { page: 1, page_size: 20, total: 2, items: [order] },
  { page: 1, page_size: 20, total: 1, items: [] },
  { page: 1, page_size: 20, total: 2, items: [order, order] },
])('native pagination cannot invent a complete or different page: %j', async (data) => {
  expect(
    await setup(() => Response.json({ success: true, data })).api.list({ page: 1, size: 20 }),
  ).toEqual({ ok: false, error: { kind: 'invalid-response' } });
});

test.each([
  { page: 1, size: 20, total: 0 },
  { page: 3, size: 20, total: 21 },
])('an empty native page beyond the total is valid: %j', async (data) => {
  expect(
    await setup(() =>
      Response.json({
        success: true,
        data: { page: data.page, page_size: data.size, total: data.total, items: [] },
      }),
    ).api.list({ page: data.page, size: data.size }),
  ).toEqual({ ok: true, data: { ...data, items: [] } });
});

test.each([
  null,
  { page: 0, size: 20 },
  { page: 1, size: 101 },
  { page: 1.5, size: 20 },
  { page: 1000001, size: 20 },
])('invalid history pagination never requests Core: %j', async (input) => {
  const { api, fetcher } = setup(() => Response.json({}));
  expect(await api.list(input)).toEqual({ ok: false, error: { kind: 'validation' } });
  expect(fetcher).not.toHaveBeenCalled();
});

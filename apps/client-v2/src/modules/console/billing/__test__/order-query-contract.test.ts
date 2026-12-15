import { expect, test } from 'vitest';
import { parsePaymentOrderDto, parseOrderPageDto } from '../order-query-contract';
import { order } from './payment-fixtures';
import { stripeOrder, stripePage } from './stripe-ui-fixtures';
const owner = { id: order.userId, issuer: 'https://core.example' };

test.each([
  { ...order, id: '123e4567-e89b-42d3-a456-426614174001' },
  { ...order, userId: '43' },
  { ...order, amountUsdCents: '5.01' },
  { ...order, amountQuota: '6000000' },
  { ...order, creditedCredits: '1.2345' },
  { ...order, feeMode: 'unknown' },
  { ...order, expiresAt: 'tomorrow' },
  { ...order, state: 'success' },
  { ...order, binary: new Blob() },
])('malformed or mismatched NOW JSON never becomes an order DTO: %j', (value) => {
  expect(() => parsePaymentOrderDto(value, owner, order.id)).toThrow();
});
test.each([
  { page: 2, size: 20, total: 1, items: [stripeOrder] },
  { page: 1, size: 20, total: 2, items: [stripeOrder] },
  { page: 1, size: 20, total: 2, items: [stripeOrder, stripeOrder] },
  { page: 1, size: 20, total: 1, items: [{ ...stripeOrder, amountUsdCents: 500 }] },
])('wrong history page identity, counts or duplicate rows are rejected: %j', (value) => {
  expect(() => parseOrderPageDto(value, { id: '42' }, { page: 1, size: 20 })).toThrow();
});
test.each([
  ['stripe', 'stripe', true],
  ['', 'stripe', true],
  ['epay', 'stripe', false],
])(
  'a null quoted amount is valid only for Stripe history (%s / %s)',
  (provider, method, accepted) => {
    const value = {
      ...stripePage,
      total: 1,
      items: [
        { ...stripeOrder, paymentProvider: provider, paymentMethod: method, amountUsdCents: null },
      ],
    };
    const parse = () => parseOrderPageDto(value, { id: '42' }, { page: 1, size: 20 });
    if (accepted) expect(parse().items[0].amountUsdCents).toBeNull();
    else expect(parse).toThrowError(expect.objectContaining({ kind: 'invalid-response' }));
  },
);

test('unified history keeps non-Stripe native fields and null credits without inferring Stripe amounts', () => {
  const value = {
    ...stripePage,
    total: 1,
    items: [
      { ...stripeOrder, paymentProvider: 'epay', paymentMethod: 'alipay', creditMicro: null },
    ],
  };
  expect(parseOrderPageDto(value, { id: '42' }, { page: 1, size: 20 }).items).toMatchObject([
    { paymentProvider: 'epay', paymentMethod: 'alipay', creditMicro: null },
  ]);
});

test.each([
  { ...order, creditMicro: '1'.repeat(101) },
  { ...order, amountUsdCents: '1'.repeat(101) },
  { ...order, amountQuota: 'invalid' },
  { ...order, amountQuota: '5010000', creditMicro: 'invalid' },
])(
  'oversized or malformed monetary DTO fields are invalid responses rather than formatter crashes or network errors: %j',
  (value) => {
    expect(() => parsePaymentOrderDto(value, owner, order.id)).toThrowError(
      expect.objectContaining({ kind: 'invalid-response' }),
    );
  },
);

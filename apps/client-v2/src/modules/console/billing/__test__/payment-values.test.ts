import { expect, test } from 'vitest';
import {
  formatPaymentAmount,
  isPayableAmount,
  trustedCheckoutUrl,
  usdInputToCents,
} from '../payment-values';
import { capabilities, order } from './payment-fixtures';

test.each([
  ['5', '500'],
  ['5.01', '501'],
  ['10.00', '1000'],
  ['0.01', '1'],
  ['999999.99', '99999999'],
  ['1000000.00', '100000000'],
])('USD input %s produces exact cents %s', (input, cents) =>
  expect(usdInputToCents(input)).toBe(cents),
);
test.each(['', ' 5', '5 ', '05', '.5', '5.', '5.001', '1e2', '-5', '1,000'])(
  'ambiguous or out-of-grammar USD %s is rejected',
  (input) => expect(usdInputToCents(input)).toBeNull(),
);
test('stablecoin amounts follow the inclusive minimum and maximum from the Core capabilities', () => {
  const limits = { ...capabilities, minAmountUsdCents: '1500', maxAmountUsdCents: '1999' };
  expect(isPayableAmount('1499', limits)).toBe(false);
  expect(isPayableAmount('1500', limits)).toBe(true);
  expect(isPayableAmount('1501', limits)).toBe(true);
  expect(isPayableAmount('1999', limits)).toBe(true);
  expect(isPayableAmount('2000', limits)).toBe(false);
  const changed = { ...capabilities, minAmountUsdCents: '2501' };
  expect(isPayableAmount('2500', changed)).toBe(false);
  expect(isPayableAmount('2501', changed)).toBe(true);
});
test('USD and credits keep integer precision and independently round credit micro values', () => {
  expect(formatPaymentAmount('501', 'en', 'usd')).toBe('$5.01');
  expect(formatPaymentAmount('5010000', 'en', 'credits')).toBe('501.00');
  expect(formatPaymentAmount('10049', 'en', 'credits')).toBe('1.00');
  expect(formatPaymentAmount('10050', 'en', 'credits')).toBe('1.01');
  expect(formatPaymentAmount('900719925474099301', 'en', 'usd')).toBe('$9,007,199,254,740,993.01');
  expect(formatPaymentAmount('501', 'de', 'usd')).toBe('5,01 $');
});
test('only an open original NOWPayments invoice is a payment link', () => {
  expect(trustedCheckoutUrl(order)).toBe('https://nowpayments.io/payment/?iid=9007199254740994');
  expect(trustedCheckoutUrl({ ...order, state: 'paid' })).toBeNull();
  expect(trustedCheckoutUrl({ ...order, state: 'unknown' })).toBeNull();
});
test.each([
  'http://nowpayments.io/payment/?iid=9007199254740994',
  'https://nowpayments.io.evil.example/payment/?iid=9007199254740994',
  'https://user@nowpayments.io/payment/?iid=9007199254740994',
  'https://nowpayments.io:444/payment/?iid=9007199254740994',
  'https://nowpayments.io/payment/?iid=1',
  'https://nowpayments.io/payment/?iid=9007199254740994&iid=1',
  'javascript:alert(1)',
  'https://nowpayments.io/other/?iid=9007199254740994',
])('untrusted checkout %s never produces a link', (checkoutUrl) =>
  expect(trustedCheckoutUrl({ ...order, checkoutUrl })).toBeNull(),
);

test('an invoice link cannot carry foreign query parameters or even an empty fragment', () => {
  expect(
    trustedCheckoutUrl({
      ...order,
      checkoutUrl: `${order.checkoutUrl}&redirect=https://evil.example`,
    }),
  ).toBeNull();
  expect(trustedCheckoutUrl({ ...order, checkoutUrl: `${order.checkoutUrl}#` })).toBeNull();
  const invoiceId = '9'.repeat(128);
  expect(
    trustedCheckoutUrl({
      ...order,
      invoiceId,
      checkoutUrl: `https://nowpayments.io/payment/?iid=${invoiceId}`,
    }),
  ).toBe(`https://nowpayments.io/payment/?iid=${invoiceId}`);
});

test('a $10,000 top-up is accepted by the current amount grammar', () => {
  expect(usdInputToCents('10000.00')).toBe('1000000');
});

test('an archived or locally expired order cannot expose its old checkout link', () => {
  expect(trustedCheckoutUrl({ ...order, archived: true })).toBeNull();
  expect(trustedCheckoutUrl({ ...order, expiresAt: '2020-01-01T00:00:00Z' })).toBeNull();
});

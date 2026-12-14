import { beforeEach, expect, test, vi } from 'vitest';
import { clearAccountSessionStorage } from '../../../../lib/account-session-storage';
import {
  stripeAttemptScope,
  hasStripeAttempt,
  saveStripeAttempt,
  readStripeTradeNo,
  readStripePendingAttempt,
  clearStripePendingAttempt,
  readStripeReceipt,
  beginStripeAttempt,
  recordStripeOrder,
} from '../stripe-attempt-storage';
import {
  paymentIntentScope,
  readPaymentIntent,
  savePaymentIntent,
} from '../payment-intent-storage';

beforeEach(() => sessionStorage.clear());
const owner = { id: '42', issuer: 'core-a' };
function replaceStorage(overrides: Partial<Storage>) {
  const original = sessionStorage;
  vi.spyOn(window, 'sessionStorage', 'get').mockReturnValue({
    length: original.length,
    clear: () => original.clear(),
    key: (index) => original.key(index),
    getItem: (key) => original.getItem(key),
    setItem: (key, value) => original.setItem(key, value),
    removeItem: (key) => original.removeItem(key),
    ...overrides,
  });
}

test('Stripe recovery is isolated by issuer and user and cannot consume a NOWPayments intent', () => {
  const original = {
    key: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    amountUsdCents: '501',
    payCurrency: 'usdttrc20' as const,
  };
  savePaymentIntent(paymentIntentScope(owner), original);
  expect(saveStripeAttempt(stripeAttemptScope(owner), true)).toBe(true);
  expect(hasStripeAttempt(stripeAttemptScope({ ...owner, issuer: 'core-b' }))).toBe(false);
  expect(hasStripeAttempt(stripeAttemptScope({ ...owner, id: '43' }))).toBe(false);
  expect(readPaymentIntent(paymentIntentScope(owner))).toEqual(original);
  clearAccountSessionStorage({ id: '43', issuer: 'core-a' });
  expect(hasStripeAttempt(stripeAttemptScope(owner))).toBe(false);
});

test('logout clears Stripe recovery while unrelated browser state survives', () => {
  saveStripeAttempt(stripeAttemptScope(owner), true);
  sessionStorage.setItem('unrelated', 'keep');
  clearAccountSessionStorage();
  expect(hasStripeAttempt(stripeAttemptScope(owner))).toBe(false);
  expect(sessionStorage.getItem('unrelated')).toBe('keep');
});

test('a storage implementation that silently drops writes cannot authorize Stripe create', () => {
  replaceStorage({ setItem: () => {} });
  expect(saveStripeAttempt(stripeAttemptScope(owner), true)).toBe(false);
});

test('storage exceptions expose failed save and failed explicit new topup without deleting the marker', () => {
  const scope = stripeAttemptScope(owner);
  saveStripeAttempt(scope, true);
  replaceStorage({
    removeItem: () => {
      throw new Error('blocked');
    },
  });
  expect(saveStripeAttempt(scope, false)).toBe(false);
  expect(hasStripeAttempt(scope)).toBe(true);
});

test('later responses cannot replace a newer checkout or recreate a cleared attempt', () => {
  const scope = stripeAttemptScope(owner);
  const first = beginStripeAttempt(scope);
  if (!first) throw new Error('Missing first attempt');
  const second = beginStripeAttempt(scope);
  if (!second) throw new Error('Missing checkout attempt');
  expect(second).not.toBe(first);
  expect(recordStripeOrder(scope, first, { tradeNo: 'ref_old' })).toBe(false);
  expect(readStripeTradeNo(scope)).toBeNull();
  expect(recordStripeOrder(scope, second, { tradeNo: 'ref_new' })).toBe(true);
  expect(recordStripeOrder(scope, second, { tradeNo: 'ref_new' })).toBe(true);
  expect(readStripeTradeNo(scope)).toBe('ref_new');
  expect(readStripeTradeNo(stripeAttemptScope({ ...owner, issuer: 'other' }))).toBeNull();
  expect(JSON.parse(sessionStorage.getItem(scope) ?? 'null')).toEqual({
    attempted: true,
    tradeNo: 'ref_new',
  });
  expect(saveStripeAttempt(scope, false)).toBe(true);
  expect(recordStripeOrder(scope, second, { tradeNo: 'ref_new' })).toBe(false);
  expect(readStripeTradeNo(scope)).toBeNull();
});

test('checking an interrupted checkout cannot clear a newer attempt or a known receipt', () => {
  const scope = stripeAttemptScope(owner);
  saveStripeAttempt(scope, true);
  expect(readStripePendingAttempt(scope)).toBeNull();
  const previous = beginStripeAttempt(scope);
  if (!previous) throw new Error('Missing previous attempt');
  expect(clearStripePendingAttempt(scope, previous)).toBe(true);
  const current = beginStripeAttempt(scope);
  if (!current) throw new Error('Missing checkout attempt');
  expect(clearStripePendingAttempt(scope, previous)).toBe(false);
  expect(readStripePendingAttempt(scope)).toBe(current);
  expect(
    recordStripeOrder(scope, previous, {
      tradeNo: 'previous_order',
      quote: {
        payUsdCents: '750',
        expectedCredits: '610.5500',
      },
    }),
  ).toBe(false);
  const quote = { payUsdCents: '650', expectedCredits: '537.6250' };
  expect(recordStripeOrder(scope, current, { tradeNo: 'current_order', quote })).toBe(true);
  expect(clearStripePendingAttempt(scope, current)).toBe(false);
  expect(readStripePendingAttempt(scope)).toBeNull();
  expect(recordStripeOrder(scope, current, { tradeNo: 'current_order' })).toBe(true);
  expect(readStripeReceipt(scope)).toEqual({ tradeNo: 'current_order', quote });
});

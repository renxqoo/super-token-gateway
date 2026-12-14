import { beforeEach, expect, test, vi } from 'vitest';
import {
  paymentIntentScope,
  readPaymentIntent,
  savePaymentIntent,
} from '../payment-intent-storage';
import { clearAccountSessionStorage } from '../../../../lib/account-session-storage';
import { order } from './payment-fixtures';

beforeEach(() => sessionStorage.clear());
const intent = {
  key: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  amountUsdCents: '501',
  payCurrency: 'usdttrc20' as const,
};
const first = paymentIntentScope({ id: '1', issuer: 'core-a' });
const second = paymentIntentScope({ id: '2', issuer: 'core-a' });

test('refresh retains the original key and cents without saving credentials or checkout URL', () => {
  savePaymentIntent(first, {
    ...intent,
    orderId: order.id,
    checkoutUrl: order.checkoutUrl,
    accessToken: 'never-save',
  } as typeof intent);
  expect(readPaymentIntent(first)).toEqual({ ...intent, orderId: order.id });
  expect(sessionStorage.getItem(first)).not.toContain('checkout');
  expect(sessionStorage.getItem(first)).not.toContain('never-save');
});
test('account switches clear other users and issuers while logout removes all payment intents', () => {
  savePaymentIntent(first, intent);
  savePaymentIntent(second, intent);
  const otherIssuer = paymentIntentScope({ id: '1', issuer: 'core-b' });
  savePaymentIntent(otherIssuer, intent);
  sessionStorage.setItem('unrelated', 'preserved');
  clearAccountSessionStorage({ id: '2', issuer: 'core-a' });
  expect(readPaymentIntent(first)).toBeNull();
  expect(readPaymentIntent(otherIssuer)).toBeNull();
  expect(readPaymentIntent(second)).toEqual(intent);
  clearAccountSessionStorage();
  expect(readPaymentIntent(second)).toBeNull();
  expect(sessionStorage.getItem('unrelated')).toBe('preserved');
});
test.each([
  '{',
  '{"key":"bad","amountUsdCents":"500"}',
  JSON.stringify({ ...intent, amountUsdCents: '0501' }),
  JSON.stringify({ ...intent, orderId: 'injected' }),
])('corrupt stored intent is ignored %#', (raw) => {
  sessionStorage.setItem(first, raw);
  expect(readPaymentIntent(first)).toBeNull();
});
test('storage failure is observable without throwing away the in-memory intent', () => {
  vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
    throw new Error('quota');
  });
  expect(savePaymentIntent(first, intent)).toBe(false);
});

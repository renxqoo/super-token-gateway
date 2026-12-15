import {
  hasControlCharacters,
  isControlFreeString,
  isSafeIntegerInRange,
} from '../../../lib/validation';

import { parseCreditInput } from '../../../lib/credits';
import type { StripeQuote } from './stripe-contract';

export function parseStripeQuote(
  payUsdCents: unknown,
  expectedCredits: unknown,
): StripeQuote | null {
  if (
    typeof payUsdCents !== 'string' ||
    !/^[1-9]\d{0,7}$/.test(payUsdCents) ||
    Number(payUsdCents) < 50 ||
    typeof expectedCredits !== 'string' ||
    !/^\d{1,12}\.\d{4}$/.test(expectedCredits) ||
    parseCreditInput(expectedCredits) === null
  )
    return null;
  return { payUsdCents, expectedCredits };
}

export const stripeMaxQuantity = 10000;

export function isStripeQuantity(value: unknown, minimum = 1): value is number {
  return isSafeIntegerInRange(value, minimum, stripeMaxQuantity);
}

export function isStripeOrderPayment(provider: unknown, method: unknown): boolean {
  return provider === 'stripe' || (provider === '' && method === 'stripe');
}

export function isStripeOrderQuote(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[1-9]\d{0,18}$/.test(value) &&
    BigInt(value) <= 9223372036854775807n
  );
}

export function isStripeTradeNo(value: unknown): value is string {
  return isControlFreeString(value, 255) && value === value.trim();
}

export function trustedStripeCheckoutUrl(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    value.length > 8192 ||
    value !== value.trim() ||
    hasControlCharacters(value) ||
    /[\\\s]/u.test(value)
  )
    return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      url.hostname === 'checkout.stripe.com' &&
      !url.port &&
      !url.username &&
      !url.password &&
      /^\/[cg]\/pay\/[^/]+(?:\/.*)?$/u.test(url.pathname)
      ? url.href
      : null;
  } catch {
    return null;
  }
}
export function isWeChatCheckoutMinor(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{2,7}$/.test(value) && Number(value) >= 400;
}

import 'server-only';
import { hasControlCharacters, isRecord, isSafeIntegerInRange } from '../../../lib/validation';
import type {
  StripeCapabilities,
  StripeCheckout,
  StripePurchase,
  StripeOrder,
  StripeOrderPage,
  StripeOrderQuery,
  StripeOrderStatus,
} from './stripe-contract';
import {
  isStripeOrderPayment,
  isStripeOrderQuote,
  isStripeQuantity,
  parseStripeQuote,
  isStripeTradeNo,
  stripeMaxQuantity,
  trustedStripeCheckoutUrl,
} from './stripe-values';

export function parseStripeCapabilities(value: unknown): StripeCapabilities | null {
  if (
    !isRecord(value) ||
    typeof value.enable_stripe_topup !== 'boolean' ||
    !isStripeQuantity(value.stripe_min_topup)
  )
    return null;
  return {
    enabled: value.enable_stripe_topup,
    minQuantity: value.stripe_min_topup,
    maxQuantity: stripeMaxQuantity,
  };
}

export function parseStripeCheckout(
  value: unknown,
  purchase: StripePurchase,
): StripeCheckout | null {
  if (
    !isRecord(value) ||
    !isStripeTradeNo(value.trade_no) ||
    !isRecord(value.preview) ||
    'client_secret' in value ||
    'checkout_method' in value ||
    'checkout_mode' in value
  )
    return null;
  const checkoutUrl = trustedStripeCheckoutUrl(value.pay_link);
  const {
    amount,
    currency,
    pay_usd_cents: payUsdCents,
    expected_credits: expectedCredits,
  } = value.preview;
  const quote = parseStripeQuote(payUsdCents, expectedCredits);
  const checkoutHkdMinor = purchase.expected_checkout_amount_minor;
  if (
    !checkoutUrl ||
    currency !== 'USD' ||
    amount !== purchase.amount ||
    !quote ||
    !matchesCheckoutAmount(value.preview, checkoutHkdMinor)
  )
    return null;
  return {
    checkoutUrl,
    tradeNo: value.trade_no,
    preview: { amount, ...quote, ...(checkoutHkdMinor && { checkoutHkdMinor }) },
  };
}

function matchesCheckoutAmount(preview: Record<string, unknown>, hkdMinor?: string) {
  if (hkdMinor !== undefined)
    return preview.checkout_currency === 'HKD' && preview.checkout_amount_minor === hkdMinor;
  return !('checkout_currency' in preview) && !('checkout_amount_minor' in preview);
}

export function stripeUsdToCents(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 32) return null;
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) return null;
  const cents = BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? cents.toString() : null;
}

function orderAmountUsdCents(value: Record<string, unknown>): string | null | undefined {
  if (isStripeOrderPayment(value.payment_provider, value.payment_method)) {
    const quote = value.expected_pay_usd_cents;
    if (quote === undefined || quote === null || quote === '0') return null;
    return isStripeOrderQuote(quote) ? quote : undefined;
  }
  return typeof value.money === 'number'
    ? (stripeUsdToCents(String(value.money)) ?? undefined)
    : undefined;
}

function parseOrder(value: unknown): StripeOrder | null {
  if (!isRecord(value)) return null;
  const amountUsdCents = orderAmountUsdCents(value);
  if (
    !isSafeIntegerInRange(value.id, 1, Number.MAX_SAFE_INTEGER) ||
    !isSafeIntegerInRange(value.user_id, 1, Number.MAX_SAFE_INTEGER) ||
    !isSafeIntegerInRange(value.amount, 0, Number.MAX_SAFE_INTEGER) ||
    amountUsdCents === undefined ||
    !validText(value.trade_no, 255) ||
    !validText(value.payment_method, 50, true) ||
    !validText(value.payment_provider, 50, true) ||
    !isSafeIntegerInRange(value.create_time, 1, 8640000000000) ||
    !isSafeIntegerInRange(value.complete_time, 0, 8640000000000) ||
    !isOrderStatus(value.status)
  )
    return null;
  return {
    id: String(value.id),
    userId: String(value.user_id),
    amount: value.amount,
    amountUsdCents,
    creditMicro: parseOrderCredits(value),
    tradeNo: value.trade_no,
    paymentMethod: value.payment_method,
    paymentProvider: value.payment_provider,
    createdAt: new Date(value.create_time * 1000).toISOString(),
    completedAt:
      value.complete_time === 0 ? null : new Date(value.complete_time * 1000).toISOString(),
    status: value.status,
  };
}

function parseOrderCredits(value: Record<string, unknown>): string | null {
  if (
    value.credit_status !== 'credited' ||
    typeof value.credited_credits !== 'string' ||
    !/^(0|[1-9]\d{0,11})\.\d{4}$/.test(value.credited_credits)
  )
    return null;
  return BigInt(value.credited_credits.replace('.', '')).toString();
}

function isOrderStatus(value: unknown): value is StripeOrderStatus {
  return value === 'pending' || value === 'success' || value === 'expired' || value === 'failed';
}

function validText(value: unknown, maximum: number, empty = false): value is string {
  return (
    typeof value === 'string' &&
    (empty || value.length > 0) &&
    value.length <= maximum &&
    !hasControlCharacters(value)
  );
}

export function parseStripeOrderPage(
  value: unknown,
  query: StripeOrderQuery,
): StripeOrderPage | null {
  if (
    !isRecord(value) ||
    value.page !== query.page ||
    value.page_size !== query.size ||
    !isSafeIntegerInRange(value.total, 0, Number.MAX_SAFE_INTEGER) ||
    !Array.isArray(value.items) ||
    value.items.length > query.size
  )
    return null;
  const items: StripeOrder[] = [];
  const ids = new Set<string>();
  for (const valueItem of value.items) {
    const item = parseOrder(valueItem);
    if (!item || ids.has(item.id)) return null;
    ids.add(item.id);
    items.push(item);
  }
  if (
    items.length !== Math.min(query.size, Math.max(0, value.total - (query.page - 1) * query.size))
  )
    return null;
  return { ...query, total: value.total, items };
}

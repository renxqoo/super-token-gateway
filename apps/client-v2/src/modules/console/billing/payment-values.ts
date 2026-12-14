import { isDecimalInteger } from '../../../lib/credits';
import {
  isInvoiceId,
  type PaymentCapabilities,
  type PaymentOption,
  type PaymentOrder,
} from './payment-contract';

export function paymentNetworkLabel(
  currency: PaymentOrder['payCurrency'],
  options: PaymentOption[],
) {
  if (!currency) return null;
  const option = options.find((item) => item.payCurrency === currency);
  return option ? `${option.asset} · ${option.label}` : currency;
}

export function usdInputToCents(input: string): string | null {
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(input);
  if (!match) return null;
  return (BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'))).toString();
}

export function isPayableAmount(cents: string | null, capabilities: PaymentCapabilities) {
  return (
    cents !== null &&
    isDecimalInteger(cents) &&
    BigInt(cents) >= BigInt(capabilities.minAmountUsdCents) &&
    BigInt(cents) <= BigInt(capabilities.maxAmountUsdCents)
  );
}

export function formatPaymentAmount(
  value: string,
  locale: string,
  unit: 'usd' | 'hkd' | 'credits',
) {
  const hundredths = unit === 'credits' ? (BigInt(value) + 50n) / 100n : BigInt(value);
  const formatter = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    ...(unit === 'usd' ? { style: 'currency', currency: 'USD' } : {}),
    ...(unit === 'hkd' ? { style: 'currency', currency: 'HKD', currencyDisplay: 'code' } : {}),
  });
  const fraction = (hundredths % 100n).toString().padStart(2, '0');
  const digits = new Intl.NumberFormat(locale, { useGrouping: false });
  return formatter
    .formatToParts(hundredths / 100n)
    .map((part) =>
      part.type === 'fraction'
        ? Array.from(fraction, (digit) => digits.format(Number(digit))).join('')
        : part.value,
    )
    .join('');
}

export function trustedCheckoutUrl(
  order: Pick<
    PaymentOrder,
    'state' | 'checkoutUrl' | 'invoiceId' | 'archived' | 'paymentWindowExpired' | 'expiresAt'
  >,
): string | null {
  if (!canPay(order) || !order.checkoutUrl || !isInvoiceId(order.invoiceId)) return null;
  try {
    const url = new URL(order.checkoutUrl);
    return url.protocol === 'https:' &&
      url.host === 'nowpayments.io' &&
      url.pathname === '/payment/' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !order.checkoutUrl.includes('#') &&
      url.search === `?iid=${order.invoiceId}`
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function canPay(
  order: Pick<PaymentOrder, 'state' | 'archived' | 'paymentWindowExpired' | 'expiresAt'>,
) {
  return (
    order.state === 'open' &&
    !order.archived &&
    !order.paymentWindowExpired &&
    (order.expiresAt === null || Date.parse(order.expiresAt) > Date.now())
  );
}

export function isPendingOrder(order: Pick<PaymentOrder, 'state'>) {
  return (
    order.state === 'creating' ||
    order.state === 'unknown' ||
    order.state === 'open' ||
    order.state === 'credit_pending'
  );
}

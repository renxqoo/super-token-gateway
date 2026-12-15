import 'server-only';
import { creditsToMicro } from '../service/server';
import { isDecimalInteger } from '../../../lib/credits';
import { isAccountId, isRecord, isUuid, isSafeIntegerInRange } from '../../../lib/validation';
import {
  isOrderState,
  isPayCurrency,
  type PaymentOption,
  isInvoiceId,
  isPaymentStatus,
  type PaymentCapabilities,
  type PaymentOrder,
} from './payment-contract';

export function parsePaymentCapabilities(value: unknown): PaymentCapabilities | null {
  if (!isRecord(value)) return null;
  const limits = parseLimits(value);
  const options = parseOptions(value.payment_options);
  if (
    !limits ||
    !options ||
    !isPayCurrency(value.default_pay_currency) ||
    !options.some((option) => option.payCurrency === value.default_pay_currency) ||
    !isSafeIntegerInRange(value.payment_window_seconds, 1, Number.MAX_SAFE_INTEGER) ||
    typeof value.archive_enabled !== 'boolean' ||
    typeof value.cancellation_enabled !== 'boolean'
  )
    return null;
  return {
    ...limits,
    paymentOptions: options,
    defaultPayCurrency: value.default_pay_currency,
    paymentWindowSeconds: value.payment_window_seconds,
    archiveEnabled: value.archive_enabled,
    cancellationEnabled: value.cancellation_enabled,
  };
}

function parseLimits(
  value: Record<string, unknown>,
): Pick<
  PaymentCapabilities,
  | 'enabled'
  | 'currency'
  | 'minAmountUsdCents'
  | 'maxAmountUsdCents'
  | 'maxPendingOrders'
  | 'pendingOrderCount'
> | null {
  if (
    typeof value.enabled !== 'boolean' ||
    value.currency !== 'usd' ||
    !positive(value.min_amount_usd_cents) ||
    !positive(value.max_amount_usd_cents) ||
    BigInt(value.min_amount_usd_cents) > BigInt(value.max_amount_usd_cents) ||
    !isSafeIntegerInRange(value.max_pending_orders, 1, Number.MAX_SAFE_INTEGER) ||
    !isDecimalInteger(value.pending_order_count)
  )
    return null;
  return {
    enabled: value.enabled,
    currency: value.currency,
    minAmountUsdCents: value.min_amount_usd_cents,
    maxAmountUsdCents: value.max_amount_usd_cents,
    maxPendingOrders: value.max_pending_orders,
    pendingOrderCount: value.pending_order_count,
  };
}

const paymentNetworks = {
  usdttrc20: { asset: 'USDT', network: 'tron', label: 'TRON (TRC20)' },
  usdtbsc: { asset: 'USDT', network: 'bsc', label: 'BNB Smart Chain (BEP20)' },
  usdterc20: { asset: 'USDT', network: 'ethereum', label: 'Ethereum (ERC20)' },
  usdtmatic: { asset: 'USDT', network: 'polygon', label: 'Polygon' },
  usdcsol: { asset: 'USDC', network: 'solana', label: 'Solana' },
  usdcbsc: { asset: 'USDC', network: 'bsc', label: 'BNB Smart Chain (BEP20)' },
  usdc: { asset: 'USDC', network: 'ethereum', label: 'Ethereum (ERC20)' },
  usdcmatic: { asset: 'USDC', network: 'polygon', label: 'Polygon' },
} as const;

function parseOption(value: unknown): PaymentOption | null {
  return isPayCurrency(value) ? { payCurrency: value, ...paymentNetworks[value] } : null;
}

function parseOptions(value: unknown): PaymentOption[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) return null;
  const result: PaymentOption[] = [];
  for (const item of value) {
    const option = parseOption(item);
    if (!option || result.some((existing) => existing.payCurrency === option.payCurrency))
      return null;
    result.push(option);
  }
  return result;
}

function feeMode(value: unknown): value is 'deduct' | 'on_top' {
  return value === 'deduct' || value === 'on_top';
}

function creditStatus(value: unknown): value is 'none' | 'partial' | 'complete' {
  return value === 'none' || value === 'partial' || value === 'complete';
}
function validCreditedAmount(value: Record<string, unknown>) {
  return (
    isDecimalInteger(value.credited_quota) &&
    positive(value.amount_quota) &&
    creditsToMicro(value.credited_credits) === value.credited_quota &&
    BigInt(value.credited_quota) <= BigInt(value.amount_quota)
  );
}

function orderIdentity(
  value: Record<string, unknown>,
): value is Record<string, unknown> & { id: string; user_id: string } {
  return isUuid(value.id) && isAccountId(value.user_id);
}

export function parsePaymentOrder(value: unknown): PaymentOrder | null {
  if (
    !isRecord(value) ||
    !orderIdentity(value) ||
    value.currency !== 'usd' ||
    !positive(value.amount_usd_cents) ||
    !positive(value.amount_quota) ||
    value.quota_per_usd !== '1000000' ||
    !validCreditedAmount(value) ||
    !isDecimalInteger(value.credited_quota) ||
    typeof value.credited_credits !== 'string' ||
    BigInt(value.amount_quota) !== BigInt(value.amount_usd_cents) * 10000n ||
    !creditStatus(value.credit_status) ||
    !feeMode(value.fee_mode) ||
    !isOrderState(value.state)
  )
    return null;
  const payment = parsePaymentFields(value);
  if (!payment) return null;
  return {
    id: value.id,
    userId: value.user_id,
    currency: 'usd',
    amountUsdCents: value.amount_usd_cents,
    creditMicro: value.credited_quota,
    creditedCredits: value.credited_credits,
    creditStatus: value.credit_status,
    feeMode: value.fee_mode,
    amountQuota: value.amount_quota,
    state: value.state,
    ...payment,
  };
}

function parsePaymentFields(value: Record<string, unknown>) {
  const window = parseWindowFields(value);
  if (!window) return null;
  if (
    !(value.invoice_id === null || isInvoiceId(value.invoice_id)) ||
    !(
      value.checkout_url === null ||
      (typeof value.checkout_url === 'string' && value.checkout_url.length <= 4096)
    ) ||
    !(value.latest_payment_status === null || isPaymentStatus(value.latest_payment_status)) ||
    !timestamp(value.created_at) ||
    !timestamp(value.updated_at) ||
    !(value.paid_at === null || timestamp(value.paid_at))
  )
    return null;
  return {
    invoiceId: value.invoice_id,
    checkoutUrl: value.checkout_url,
    latestPaymentStatus: value.latest_payment_status,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
    paidAt: value.paid_at,
    ...window,
  };
}

function parseWindowFields(value: Record<string, unknown>) {
  if (
    typeof value.archived !== 'boolean' ||
    !(value.archived_at === null || timestamp(value.archived_at)) ||
    !(value.pay_currency === null || isPayCurrency(value.pay_currency)) ||
    !(value.expires_at === null || timestamp(value.expires_at)) ||
    typeof value.payment_window_expired !== 'boolean'
  )
    return null;
  return {
    archived: value.archived,
    archivedAt: value.archived_at,
    payCurrency: value.pay_currency,
    expiresAt: value.expires_at,
    paymentWindowExpired: value.payment_window_expired,
  };
}

function positive(value: unknown): value is string {
  return isDecimalInteger(value) && value !== '0';
}

function timestamp(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length > 40 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  )
    return false;
  return Number.isFinite(Date.parse(value));
}

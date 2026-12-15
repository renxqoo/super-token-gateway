import 'server-only';
import { asText, atomsToMicroCredits } from '../../../lib/console-api/atoms';
import type { AuthResult } from '../../auth';
import { isDecimalInteger } from '../../../lib/credits';
import { isRecord, isUuid, hasControlCharacters } from '../../../lib/validation';
import { readConsoleAccountContext, type ConsoleRequest } from '../service/server';
import {
  isPayCurrency,
  type OrderState,
  type PaymentCapabilities,
  type PaymentOption,
  type PaymentOrder,
  type PayCurrency,
} from './payment-contract';
import { isFeeMode, type FeeMode } from './topup-preview-contract';

const validation = (): AuthResult<never> => ({ ok: false, error: { kind: 'validation' } });

const optionMeta: Record<PayCurrency, PaymentOption> = {
  usdttrc20: { payCurrency: 'usdttrc20', asset: 'USDT', network: 'TRC20', label: 'USDT (TRC20)' },
  usdtbsc: { payCurrency: 'usdtbsc', asset: 'USDT', network: 'BEP20', label: 'USDT (BEP20)' },
  usdterc20: { payCurrency: 'usdterc20', asset: 'USDT', network: 'ERC20', label: 'USDT (ERC20)' },
  usdtmatic: {
    payCurrency: 'usdtmatic',
    asset: 'USDT',
    network: 'Polygon',
    label: 'USDT (Polygon)',
  },
  usdcsol: { payCurrency: 'usdcsol', asset: 'USDC', network: 'Solana', label: 'USDC (Solana)' },
  usdcbsc: { payCurrency: 'usdcbsc', asset: 'USDC', network: 'BEP20', label: 'USDC (BEP20)' },
  usdc: { payCurrency: 'usdc', asset: 'USDC', network: 'ERC20', label: 'USDC (ERC20)' },
  usdcmatic: {
    payCurrency: 'usdcmatic',
    asset: 'USDC',
    network: 'Polygon',
    label: 'USDC (Polygon)',
  },
};

function mapOrderState(raw: unknown): OrderState {
  const s = asText(raw).toUpperCase();
  if (s === 'CREDITED') return 'paid';
  if (s === 'PAID') return 'credit_pending';
  if (s === 'EXPIRED') return 'expired';
  if (s === 'FAILED' || s === 'CANCELLED' || s === 'REFUNDED') return 'failed';
  return 'open';
}

async function readCapabilities(request: ConsoleRequest): Promise<AuthResult<PaymentCapabilities>> {
  const result = await request({ path: '/api/v1/billing/payment-capabilities' });
  if (!result.ok) return result;
  const now =
    isRecord(result.data) && isRecord(result.data.nowpayments) ? result.data.nowpayments : null;
  const rawCurrencies =
    now && Array.isArray(now.currencies)
      ? now.currencies.filter((c): c is PayCurrency => isPayCurrency(c))
      : [];
  const options = (rawCurrencies.length > 0 ? rawCurrencies : (['usdttrc20'] as PayCurrency[])).map(
    (code) => optionMeta[code],
  );
  return {
    ok: true,
    data: {
      enabled: now?.enabled === true,
      currency: 'usd',
      minAmountUsdCents: asText(now?.min_amount_minor, '1000'),
      maxAmountUsdCents: asText(now?.max_amount_minor, '5000000'),
      maxPendingOrders: 5,
      pendingOrderCount: '0',
      paymentOptions: options,
      defaultPayCurrency: options[0].payCurrency,
      paymentWindowSeconds: 1800,
      archiveEnabled: false,
      cancellationEnabled: false,
    },
  };
}

async function resolveCustomPackageId(
  request: ConsoleRequest,
  baId: string,
): Promise<string | null> {
  const res = await request({ path: `/api/v1/billing-accounts/${baId}/point-packages` });
  const list =
    res.ok && isRecord(res.data) && Array.isArray(res.data.items)
      ? res.data.items.filter(isRecord)
      : [];
  const pkg = list.find((p) => p.kind === 'CUSTOM_AMOUNT') ?? list[0];
  return pkg && typeof pkg.id === 'string' ? pkg.id : null;
}

function buildCreatedOrder(
  ctx: { orderId: string; userId: string },
  input: { amountUsdCents: string; payCurrency: PayCurrency },
  ck: Record<string, unknown>,
): PaymentOrder {
  const nowIso = new Date().toISOString();
  return {
    id: ctx.orderId,
    userId: ctx.userId,
    currency: 'usd',
    amountUsdCents: input.amountUsdCents,
    creditMicro: (BigInt(input.amountUsdCents) * 10_000n).toString(),
    state: 'open',
    invoiceId: typeof ck.provider_payment_id === 'string' ? ck.provider_payment_id : null,
    checkoutUrl: typeof ck.checkout_url === 'string' ? ck.checkout_url : null,
    latestPaymentStatus: 'waiting',
    createdAt: nowIso,
    updatedAt: nowIso,
    paidAt: null,
    archived: false,
    archivedAt: null,
    payCurrency: input.payCurrency,
    expiresAt: typeof ck.expires_at === 'string' ? ck.expires_at : null,
    paymentWindowExpired: false,
  };
}

async function createOrder(
  request: ConsoleRequest,
  input: unknown,
): Promise<AuthResult<{ order: PaymentOrder; reused: boolean }>> {
  if (!validIntent(input)) return validation();
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const baId = ctx.data.personalBillingAccountId;
  const packageId = await resolveCustomPackageId(request, baId);
  if (!packageId) {
    return {
      ok: false,
      error: { kind: 'business', message: 'No active point package configured for checkout' },
    };
  }
  const orderRes = await request({
    path: `/api/v1/billing-accounts/${baId}/point-orders`,
    method: 'POST',
    body: {
      package_id: packageId,
      payment_currency: 'USD',
      payment_minor_amount: input.amountUsdCents,
      idempotency_key: input.key,
    },
  });
  if (!orderRes.ok) return orderRes;
  const orderId =
    isRecord(orderRes.data) && typeof orderRes.data.id === 'string' ? orderRes.data.id : null;
  if (!orderId) return { ok: false, error: { kind: 'invalid-response' } };
  const checkoutRes = await request({
    path: `/api/v1/billing-accounts/${baId}/point-orders/${orderId}/checkout`,
    method: 'POST',
    body: { provider: 'nowpayments', method: 'crypto', pay_currency: input.payCurrency },
  });
  if (!checkoutRes.ok) return checkoutRes;
  const ck = isRecord(checkoutRes.data) ? checkoutRes.data : {};
  return {
    ok: true,
    data: {
      order: buildCreatedOrder({ orderId, userId: ctx.data.userId }, input, ck),
      reused: false,
    },
  };
}

function parsePaymentOrderRow(
  row: Record<string, unknown>,
  fallbackId: string,
  userId: string,
): PaymentOrder {
  const checkout = isRecord(row.checkout) ? row.checkout : null;
  const totalPoints = asText(row.total_points_atoms ?? row.base_points_atoms, '0');
  const rawPayCurrency = checkout?.pay_currency;
  return {
    id: asText(row.id, fallbackId),
    userId,
    currency: 'usd',
    amountUsdCents: asText(row.payment_minor_amount, '0'),
    creditMicro: atomsToMicroCredits(totalPoints, 'POINTS'),
    state: mapOrderState(row.state ?? row.status),
    invoiceId:
      typeof checkout?.provider_payment_id === 'string' ? checkout.provider_payment_id : null,
    checkoutUrl: typeof checkout?.checkout_url === 'string' ? checkout.checkout_url : null,
    latestPaymentStatus: null,
    createdAt: typeof row.created_at === 'string' ? row.created_at : new Date().toISOString(),
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : new Date().toISOString(),
    paidAt: typeof row.paid_at === 'string' ? row.paid_at : null,
    archived: false,
    archivedAt: null,
    payCurrency: isPayCurrency(rawPayCurrency) ? rawPayCurrency : null,
    expiresAt: typeof checkout?.expires_at === 'string' ? checkout.expires_at : null,
    paymentWindowExpired: false,
  };
}

async function readOrder(request: ConsoleRequest, id: unknown): Promise<AuthResult<PaymentOrder>> {
  if (!isUuid(id)) return validation();
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/point-orders/${id}`,
  });
  if (!res.ok) return res;
  if (!isRecord(res.data)) return { ok: false, error: { kind: 'invalid-response' } };
  return { ok: true, data: parsePaymentOrderRow(res.data, id, ctx.data.userId) };
}

export function createPaymentService(request: ConsoleRequest) {
  return {
    capabilities: () => readCapabilities(request),
    create: (input: unknown) => createOrder(request, input),
    read: (id: unknown) => readOrder(request, id),
  };
}

function validKey(key: string) {
  return /^[A-Za-z0-9_-]{1,128}$/.test(key) && !hasControlCharacters(key);
}

function validIntent(input: unknown): input is {
  amountUsdCents: string;
  payCurrency: PayCurrency;
  key: string;
  feeMode?: FeeMode;
} {
  return (
    isRecord(input) &&
    isDecimalInteger(input.amountUsdCents) &&
    input.amountUsdCents !== '0' &&
    isPayCurrency(input.payCurrency) &&
    (input.feeMode === undefined || isFeeMode(input.feeMode)) &&
    typeof input.key === 'string' &&
    input.key.length > 0 &&
    input.key.length <= 128 &&
    validKey(input.key)
  );
}

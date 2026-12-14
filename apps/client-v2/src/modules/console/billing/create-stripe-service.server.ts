import 'server-only';
import { asText, atomsToMicroCredits } from '../../../lib/console-api/atoms';
import type { AuthResult } from '../../auth';
import { isRecord, isSafeIntegerInRange } from '../../../lib/validation';
import { readConsoleAccountContext, type ConsoleRequest } from '../service/server';
import type {
  StripeCapabilities,
  StripeCheckout,
  StripeEnabledMethods,
  StripeOrder,
  StripeOrderPage,
  StripeOrderStatus,
} from './stripe-contract';
import { isStripeQuantity, isStripeTradeNo } from './stripe-values';

const validation = (): AuthResult<never> => ({ ok: false, error: { kind: 'validation' } });

function readStripeMethods(raw: unknown): StripeEnabledMethods {
  const obj = isRecord(raw) ? raw : {};
  return {
    card: obj.card === true,
    wechat_pay: obj.wechat_pay === true,
    alipay: obj.alipay === true,
    google_pay: obj.google_pay === true,
    apple_pay: obj.apple_pay === true,
    paypal: obj.paypal === true,
  };
}

function mapOrderStatus(raw: unknown): StripeOrderStatus {
  const s = asText(raw).toUpperCase();
  if (s === 'CREDITED' || s === 'PAID') return 'success';
  if (s === 'EXPIRED') return 'expired';
  if (s === 'FAILED' || s === 'REFUNDED' || s === 'CANCELLED') return 'failed';
  return 'pending';
}

function appOrigin(): string {
  return (
    process.env.CONSOLE_APP_ORIGIN ?? process.env.ONEASTER_APP_ORIGIN ?? 'http://127.0.0.1:9090'
  );
}

async function readStripeCaps(request: ConsoleRequest): Promise<AuthResult<StripeCapabilities>> {
  const result = await request({ path: '/api/v1/billing/payment-capabilities' });
  if (!result.ok) return result;
  const stripe = isRecord(result.data) && isRecord(result.data.stripe) ? result.data.stripe : null;
  if (!stripe) return { ok: true, data: { enabled: false, minQuantity: 5, maxQuantity: 10000 } };
  const minMinor = Number(stripe.min_amount_minor ?? 500);
  const maxMinor = Number(stripe.max_amount_minor ?? 1_000_000);
  return {
    ok: true,
    data: {
      enabled: stripe.enabled === true,
      minQuantity: Math.max(1, Math.ceil(minMinor / 100)),
      maxQuantity: Math.max(1, Math.floor(maxMinor / 100)),
      methods: readStripeMethods(stripe.methods),
    },
  };
}

async function resolveStripePackageId(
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

async function submitStripeOrder(
  request: ConsoleRequest,
  { baId, packageId, amountMinor }: { baId: string; packageId: string; amountMinor: number },
): Promise<AuthResult<string>> {
  const orderRes = await request({
    path: `/api/v1/billing-accounts/${baId}/point-orders`,
    method: 'POST',
    body: {
      package_id: packageId,
      payment_currency: 'USD',
      payment_minor_amount: String(amountMinor),
      idempotency_key: crypto.randomUUID(),
    },
  });
  if (!orderRes.ok) return orderRes;
  const orderId =
    isRecord(orderRes.data) && typeof orderRes.data.id === 'string' ? orderRes.data.id : null;
  return orderId ? { ok: true, data: orderId } : { ok: false, error: { kind: 'invalid-response' } };
}

async function createStripeCheckout(
  request: ConsoleRequest,
  input: unknown,
): Promise<AuthResult<StripeCheckout>> {
  if (!isRecord(input) || !isStripeQuantity(input.amount) || input.payment_method !== 'stripe') {
    return validation();
  }
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const amountMinor = Math.round(input.amount * 100);
  const baId = ctx.data.personalBillingAccountId;
  const packageId = await resolveStripePackageId(request, baId);
  if (!packageId) {
    return {
      ok: false,
      error: { kind: 'business', message: 'No active point package configured for checkout' },
    };
  }
  const orderIdRes = await submitStripeOrder(request, { baId, packageId, amountMinor });
  if (!orderIdRes.ok) return orderIdRes;
  const orderId = orderIdRes.data;
  const origin = appOrigin();
  const checkoutRes = await request({
    path: `/api/v1/billing-accounts/${baId}/point-orders/${orderId}/checkout`,
    method: 'POST',
    body: {
      provider: 'stripe',
      method: input.expected_checkout_amount_minor ? 'wechat_pay' : 'card',
      success_url: `${origin}/console/billing?tab=orders`,
      cancel_url: `${origin}/console/billing?tab=topup`,
    },
  });
  if (!checkoutRes.ok) return checkoutRes;
  if (!isRecord(checkoutRes.data) || typeof checkoutRes.data.checkout_url !== 'string') {
    return { ok: false, error: { kind: 'invalid-response' } };
  }
  return {
    ok: true,
    data: {
      checkoutUrl: checkoutRes.data.checkout_url,
      tradeNo: orderId,
      preview: {
        amount: input.amount,
        payUsdCents: String(amountMinor),
        expectedCredits: String(input.amount * 100),
      },
    },
  };
}

function mapStripeOrderRow(row: Record<string, unknown>, userId: string): StripeOrder {
  const minor = Number(row.payment_minor_amount ?? 0);
  const totalPointsAtoms = asText(row.total_points_atoms ?? row.base_points_atoms, '0');
  const id = asText(row.id);
  return {
    id,
    userId,
    amount: Math.round(minor / 100),
    amountUsdCents: String(minor),
    creditMicro: atomsToMicroCredits(totalPointsAtoms, 'POINTS'),
    tradeNo: id,
    paymentMethod: asText(row.payment_method, 'stripe'),
    paymentProvider: asText(row.provider, 'stripe'),
    createdAt: typeof row.created_at === 'string' ? row.created_at : new Date().toISOString(),
    completedAt: typeof row.paid_at === 'string' ? row.paid_at : null,
    status: mapOrderStatus(row.state ?? row.status),
  };
}

async function listStripeOrders(
  request: ConsoleRequest,
  input: unknown,
): Promise<AuthResult<StripeOrderPage>> {
  if (
    !isRecord(input) ||
    !isSafeIntegerInRange(input.page, 1, 1_000_000) ||
    !isSafeIntegerInRange(input.size, 1, 100) ||
    (input.keyword !== undefined && !isStripeTradeNo(input.keyword))
  ) {
    return validation();
  }
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const offset = (input.page - 1) * input.size;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/point-orders`,
    query: { limit: String(input.size), offset: String(offset) },
  });
  if (!res.ok) return res;
  const rawItems =
    isRecord(res.data) && Array.isArray(res.data.items) ? res.data.items.filter(isRecord) : [];
  const items = rawItems.map((row) => mapStripeOrderRow(row, ctx.data.userId));
  const total =
    isRecord(res.data) && res.data.total != null ? Number(res.data.total) : items.length;
  return { ok: true, data: { page: input.page, size: input.size, total, items } };
}

export function createStripeService(request: ConsoleRequest) {
  return {
    capabilities: () => readStripeCaps(request),
    create: (input: unknown) => createStripeCheckout(request, input),
    list: (input: unknown) => listStripeOrders(request, input),
  };
}

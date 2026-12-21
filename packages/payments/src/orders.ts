import { type QuotaGuard, refundOrChargebackOrder } from "@gateway/billing";
import type { PaymentOrderView } from "@gateway/contracts";
import type {
  FiatCurrency,
  PaymentOrderKind,
  PaymentOrderStatus,
  PaymentProvider,
  PaymentRefundKind,
  PlanBillingCycle,
  PlanResetInterval,
} from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { fiatCentsToCreditAtoms, readCommerceSettings } from "./currency.ts";
import * as L from "./db-locks.ts";
import * as P from "./types.ts";

export type OrderRow = L.StrRow<
  "id" | "organization_id" | "credit_atoms" | "bonus_atoms" | "refunded_credit_atoms" | "created_at"
> & {
  kind: PaymentOrderKind;
  plan_id: string | null;
  provider: PaymentProvider;
  external_id: string | null;
  fiat_currency: FiatCurrency;
  fiat_amount_cents: number;
  credit_currency: SettlementCurrency;
  refunded_fiat_cents: number;
  status: PaymentOrderStatus;
  checkout_url: string | null;
  paid_at: string | null;
};
export type PlanRow = L.StrRow<"id" | "code" | "name" | "allowance_atoms"> & {
  currency: SettlementCurrency;
  billing_cycle: PlanBillingCycle;
  price_fiat_cents: number;
  price_fiat_currency: FiatCurrency;
  reset_interval: PlanResetInterval;
  stripe_price_id: string | null;
  enabled: boolean;
};
type OrgRow = {
  id: string;
  settlement_currency: SettlementCurrency;
  disabled: boolean;
  wallet_currency: SettlementCurrency;
};

export const ORDER_SELECT_ISO = `id, organization_id, kind, plan_id, provider, external_id, fiat_currency, fiat_amount_cents, credit_currency, credit_atoms::text, bonus_atoms::text, refunded_fiat_cents, refunded_credit_atoms::text, status, checkout_url, to_char(paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS paid_at, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`;

export function addCalendarPeriodIso(startIso: string, cycle: PlanBillingCycle): string {
  const d = new Date(startIso);
  const y = d.getUTCFullYear() + (cycle === "YEARLY" ? 1 : 0);
  const m = d.getUTCMonth() + (cycle === "MONTHLY" ? 1 : 0);
  const day = Math.min(d.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate());
  return new Date(
    Date.UTC(
      y,
      m,
      day,
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds(),
    ),
  ).toISOString();
}

export function computeNextResetIso(
  startIso: string,
  endIso: string,
  interval: PlanResetInterval,
): string {
  if (interval !== "DAILY") return endIso;
  const plus1d = new Date(Date.parse(startIso) + 86_400_000).toISOString();
  return plus1d < endIso ? plus1d : endIso;
}

export function computeProportionalCreditAtoms(
  o: Pick<
    OrderRow,
    "kind" | "fiat_amount_cents" | "refunded_fiat_cents" | "credit_atoms" | "refunded_credit_atoms"
  >,
  fiatCents: number,
): bigint {
  if (o.kind === "SUBSCRIPTION") return 0n;
  const total = L.toBigInt(o.credit_atoms, "ca");
  const remCredit = total - L.toBigInt(o.refunded_credit_atoms, "rc");
  const remFiat = o.fiat_amount_cents - o.refunded_fiat_cents;
  if (remFiat <= 0 || remCredit <= 0n) return 0n;
  if (fiatCents >= remFiat) return remCredit;
  const prop = (total * BigInt(fiatCents)) / BigInt(o.fiat_amount_cents);
  return prop > remCredit ? remCredit : prop;
}

async function loadActiveOrg(db: SQL, orgId: string): Promise<OrgRow> {
  const [org]: OrgRow[] =
    await db`SELECT o.id, o.settlement_currency, o.disabled, w.currency AS wallet_currency FROM public.organizations o JOIN public.wallets w ON w.organization_id = o.id WHERE o.id = ${orgId}::uuid`;
  if (!org) P.failPayment("ORGANIZATION_NOT_FOUND", "Organization not found", 404);
  if (org.disabled) P.failPayment("ORGANIZATION_DISABLED", "Organization is disabled", 403);
  if (org.settlement_currency !== org.wallet_currency)
    P.failPayment("CURRENCY_MISMATCH", "Wallet currency mismatch", 409);
  return org;
}

async function persistAndCheckout(
  db: SQL,
  adapter: P.PaymentAdapter,
  c: P.CreateCheckoutInput,
  planId: string | null,
  creditCurrency: SettlementCurrency,
  creditAtoms: bigint,
  bonusAtoms: bigint,
): Promise<{ order: PaymentOrderView; checkoutUrl: string }> {
  await db`INSERT INTO public.payment_orders (id, organization_id, kind, plan_id, provider, fiat_currency, fiat_amount_cents, credit_currency, credit_atoms, bonus_atoms, status) VALUES (${c.orderId}::uuid, ${c.organizationId}::uuid, ${c.kind}, ${planId}::uuid, ${adapter.provider}, ${c.fiatCurrency}, ${c.fiatAmountCents}, ${creditCurrency}, ${`${creditAtoms}`}::bigint, ${`${bonusAtoms}`}::bigint, 'PENDING')`;
  try {
    const out = await adapter.createCheckout(c);
    const [row]: OrderRow[] = await db.unsafe(
      `UPDATE public.payment_orders SET external_id = $1, checkout_url = $2 WHERE id = $3::uuid RETURNING ${ORDER_SELECT_ISO}`,
      [out.externalId, out.checkoutUrl, c.orderId],
    );
    return { order: { ...row! }, checkoutUrl: out.checkoutUrl };
  } catch (e) {
    await db`UPDATE public.payment_orders SET status = 'FAILED' WHERE id = ${c.orderId}::uuid AND status = 'PENDING'`.catch(
      () => undefined,
    );
    throw e;
  }
}

export type CreateTopupOrderParams = {
  organizationId: string;
  fiatCurrency: FiatCurrency;
  fiatAmountCents: number;
  bonusAtoms?: bigint | undefined;
  description?: string | undefined;
  returnUrl?: string | undefined;
  cancelUrl?: string | undefined;
  notifyUrl?: string | undefined;
};

export async function createTopupOrder(
  db: SQL,
  adapter: P.PaymentAdapter,
  i: CreateTopupOrderParams,
) {
  if (!Number.isSafeInteger(i.fiatAmountCents) || i.fiatAmountCents <= 0)
    P.failPayment("INVALID_AMOUNT", "Invalid fiatAmountCents");
  const bonus = i.bonusAtoms ?? 0n;
  if (bonus < 0n) P.failPayment("INVALID_AMOUNT", "bonusAtoms must be nonnegative");
  const org = await loadActiveOrg(db, i.organizationId);
  const credit = fiatCentsToCreditAtoms(
    i.fiatCurrency,
    i.fiatAmountCents,
    org.settlement_currency,
    await readCommerceSettings(db),
  );
  if (credit <= 0n) P.failPayment("INVALID_AMOUNT", "Computed credit_atoms must be positive");
  L.assertLuaSafe(credit, "creditAtoms");
  L.assertLuaSafe(bonus, "bonusAtoms");
  const c: P.CreateCheckoutInput = {
    orderId: crypto.randomUUID(),
    organizationId: org.id,
    kind: "TOPUP",
    fiatCurrency: i.fiatCurrency,
    fiatAmountCents: i.fiatAmountCents,
    description: i.description ?? `Wallet Top-up (${org.settlement_currency})`,
    returnUrl: i.returnUrl,
    cancelUrl: i.cancelUrl,
    notifyUrl: i.notifyUrl,
  };
  return persistAndCheckout(db, adapter, c, null, org.settlement_currency, credit, bonus);
}

export type CreateSubscriptionOrderParams = {
  organizationId: string;
  planId: string;
  returnUrl?: string | undefined;
  cancelUrl?: string | undefined;
  notifyUrl?: string | undefined;
};

export async function createSubscriptionOrder(
  db: SQL,
  adapter: P.PaymentAdapter,
  i: CreateSubscriptionOrderParams,
) {
  const org = await loadActiveOrg(db, i.organizationId);
  const [plan]: PlanRow[] =
    await db`SELECT id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency, allowance_atoms::text, reset_interval, stripe_price_id, enabled FROM public.plans WHERE id = ${i.planId}::uuid`;
  if (!plan) P.failPayment("PLAN_NOT_FOUND", "Plan not found", 404);
  if (!plan.enabled) P.failPayment("PLAN_DISABLED", "Plan is disabled", 409);
  if (plan.currency !== org.settlement_currency)
    P.failPayment("CURRENCY_MISMATCH", "Plan currency mismatch", 409);
  if (plan.price_fiat_cents <= 0)
    P.failPayment("INVALID_AMOUNT", "Subscription price must be positive");
  L.assertLuaSafe(L.toBigInt(plan.allowance_atoms, "allowance_atoms"), "allowance_atoms");
  const c: P.CreateCheckoutInput = {
    orderId: crypto.randomUUID(),
    organizationId: org.id,
    kind: "SUBSCRIPTION",
    fiatCurrency: plan.price_fiat_currency,
    fiatAmountCents: plan.price_fiat_cents,
    description: `Subscription: ${plan.name}`,
    returnUrl: i.returnUrl,
    cancelUrl: i.cancelUrl,
    notifyUrl: i.notifyUrl,
    plan: {
      id: plan.id,
      code: plan.code,
      name: plan.name,
      billingCycle: plan.billing_cycle,
      stripePriceId: plan.stripe_price_id,
    },
  };
  return persistAndCheckout(db, adapter, c, plan.id, plan.currency, 0n, 0n);
}

export type InitiateOrderRefundParams = {
  paymentOrderId: string;
  fiatCents: number;
  kind: PaymentRefundKind;
  reason: string;
  externalRefundId?: string | undefined;
  refundRequestId?: string | undefined;
  adapter?: P.PaymentAdapter | undefined;
};

export async function initiateOrderRefund(
  db: SQL,
  qg: QuotaGuard | null,
  i: InitiateOrderRefundParams,
) {
  if (!Number.isSafeInteger(i.fiatCents) || i.fiatCents <= 0)
    P.failPayment("INVALID_AMOUNT", "Invalid fiatCents");
  const [order]: (OrderRow & { cash_atoms: string })[] = await db.unsafe(
    `SELECT o.id, o.organization_id, o.kind, o.plan_id, o.provider, o.external_id, o.fiat_currency, o.fiat_amount_cents, o.credit_currency, o.credit_atoms::text, o.bonus_atoms::text, o.refunded_fiat_cents, o.refunded_credit_atoms::text, o.status, o.checkout_url, to_char(o.paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS paid_at, to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at, w.cash_atoms::text FROM public.payment_orders o JOIN public.wallets w ON w.organization_id = o.organization_id WHERE o.id = $1::uuid`,
    [i.paymentOrderId],
  );
  if (!order) P.failPayment("ORDER_NOT_FOUND", "Payment order not found", 404);
  if (order.status !== "PAID" && order.status !== "PARTIALLY_REFUNDED")
    P.failPayment("ORDER_NOT_REFUNDABLE", "Order not refundable", 409);
  if (order.refunded_fiat_cents + i.fiatCents > order.fiat_amount_cents)
    P.failPayment("REFUND_EXCEEDS_ORDER", "Refund exceeds order", 409);
  const creditAtoms = computeProportionalCreditAtoms(order, i.fiatCents);
  if (i.kind === "REFUND" && L.toBigInt(order.cash_atoms, "cash_atoms") < creditAtoms)
    P.failPayment("INSUFFICIENT_CASH_FOR_REFUND", "Insufficient cash balance for refund", 409);

  let externalRefundId = i.externalRefundId;
  if (!externalRefundId) {
    if (!i.adapter || i.adapter.provider !== order.provider)
      P.failPayment("ADAPTER_REQUIRED", "Matching payment adapter required");
    if (!order.external_id) P.failPayment("MISSING_EXTERNAL_ID", "Order missing external_id", 409);
    const ext = await i.adapter.refund({
      orderId: order.id,
      externalOrderId: order.external_id,
      refundRequestId: i.refundRequestId ?? crypto.randomUUID(),
      fiatCurrency: order.fiat_currency,
      fiatCents: i.fiatCents,
      totalFiatCents: order.fiat_amount_cents,
      reason: i.reason,
    });
    externalRefundId = ext.externalRefundId;
  }

  const res = await refundOrChargebackOrder(db, qg, {
    paymentOrderId: order.id,
    provider: order.provider,
    externalRefundId,
    kind: i.kind,
    fiatCents: i.fiatCents,
    creditAtoms,
  });
  let invoiceVoided = false;
  if (res.orderStatus === "REFUNDED" || res.orderStatus === "CHARGEBACK") {
    const voided: L.StrRow<"id">[] =
      await db`UPDATE public.invoices SET status = 'VOID' WHERE payment_order_id = ${order.id}::uuid AND status = 'ISSUED' RETURNING id`;
    invoiceVoided = voided.length > 0;
  }
  return { ...res, externalRefundId, creditAtoms, invoiceVoided };
}

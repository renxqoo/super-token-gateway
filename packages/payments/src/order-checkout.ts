import {
  BillingError,
  assertLuaSafeAtoms,
  lockWalletsAsc,
  minBig,
  toBigInt,
} from "@gateway/billing";
import type { PaymentOrderView, PlanView } from "@gateway/contracts";
import type { FiatCurrency, PlanBillingCycle, PlanResetInterval } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { assertSafeUrl } from "./adapters/http.ts";
import { fiatCentsToCreditAtomsWithFx } from "./currency.ts";
import {
  type CreateCheckoutInput,
  type CreateCheckoutResult,
  type PaymentAdapter,
  failPayment,
} from "./types.ts";

export type OrderRow = PaymentOrderView;
export type PlanRow = Omit<PlanView, "created_at">;

export type CheckoutUrlParams = {
  returnUrl?: string | undefined;
  cancelUrl?: string | undefined;
  notifyUrl?: string | undefined;
  payerClientIp?: string | undefined;
};

type OrgWalletRow = {
  id: string;
  settlement_currency: SettlementCurrency;
  disabled: boolean;
  wallet_currency: SettlementCurrency;
};

export const ORDER_SELECT_ISO = `id, organization_id, kind, plan_id, provider, external_id, fiat_currency, fiat_amount_cents, credit_currency, credit_atoms::text, bonus_atoms::text, fx_rate_version_id, fx_rate_snapshot, refunded_fiat_cents, refunded_credit_atoms::text, status, checkout_url, to_char(paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS paid_at, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`;

export function addCalendarPeriodIso(startIso: string, cycle: PlanBillingCycle): string {
  const date = new Date(startIso);
  const year = date.getUTCFullYear() + (cycle === "YEARLY" ? 1 : 0);
  const month = date.getUTCMonth() + (cycle === "MONTHLY" ? 1 : 0);
  const lastDayOfTargetMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  date.setUTCFullYear(year, month, Math.min(date.getUTCDate(), lastDayOfTargetMonth));
  return date.toISOString();
}

export function computeNextResetIso(
  startIso: string,
  periodEndIso: string,
  interval: PlanResetInterval,
): string {
  if (interval !== "DAILY") return periodEndIso;
  const plusOneDay = new Date(Date.parse(startIso) + 86_400_000).toISOString();
  return plusOneDay < periodEndIso ? plusOneDay : periodEndIso;
}

export function computeProportionalCreditAtoms(
  order: Pick<
    OrderRow,
    "kind" | "fiat_amount_cents" | "refunded_fiat_cents" | "credit_atoms" | "refunded_credit_atoms"
  >,
  fiatCents: number,
): bigint {
  if (order.kind === "SUBSCRIPTION") return 0n;
  const totalCreditAtoms = toBigInt(order.credit_atoms, "credit_atoms");
  const remainingFiatCents = order.fiat_amount_cents - order.refunded_fiat_cents;
  const remainingCreditAtoms =
    totalCreditAtoms - toBigInt(order.refunded_credit_atoms, "refunded_credit_atoms");
  if (remainingFiatCents <= 0 || remainingCreditAtoms <= 0n) return 0n;
  if (fiatCents >= remainingFiatCents) return remainingCreditAtoms;
  const proportionalAtoms =
    (totalCreditAtoms * BigInt(fiatCents)) / BigInt(order.fiat_amount_cents);
  return minBig(proportionalAtoms, remainingCreditAtoms);
}

function validateCheckoutUrls(urls: CheckoutUrlParams): void {
  for (const url of [urls.returnUrl, urls.cancelUrl, urls.notifyUrl]) {
    if (url) assertSafeUrl(url);
  }
}

async function loadLockedActiveOrgInTx(tx: SQL, organizationId: string): Promise<OrgWalletRow> {
  const lockedWallets = await lockWalletsAsc(tx, [organizationId]).catch((error: unknown) => {
    if (error instanceof BillingError && error.code === "WALLET_NOT_FOUND") return null;
    throw error;
  });
  if (!lockedWallets) failPayment("ORGANIZATION_NOT_FOUND", "Organization not found", 404);
  const wallet = lockedWallets.get(organizationId)!;
  const [organization]: OrgWalletRow[] =
    await tx`SELECT o.id, o.settlement_currency, o.disabled, w.currency AS wallet_currency FROM public.organizations o JOIN public.wallets w ON w.organization_id = o.id WHERE o.id = ${organizationId}::uuid`;
  if (!organization) failPayment("ORGANIZATION_NOT_FOUND", "Organization not found", 404);
  if (organization.disabled) failPayment("ORGANIZATION_DISABLED", "Organization is disabled", 403);
  if (
    organization.settlement_currency !== organization.wallet_currency ||
    organization.settlement_currency !== wallet.currency
  ) {
    failPayment("CURRENCY_MISMATCH", "Wallet currency mismatch", 409);
  }
  return organization;
}

async function insertPendingOrderInTx(
  tx: SQL,
  adapter: PaymentAdapter,
  checkout: CreateCheckoutInput,
  planId: string | null,
  creditCurrency: SettlementCurrency,
  creditAtoms: bigint,
  bonusAtoms: bigint,
  fxMetadata: { fxRateVersionId: string | null; fxRateSnapshot: string | null } = {
    fxRateVersionId: null,
    fxRateSnapshot: null,
  },
): Promise<void> {
  await tx`INSERT INTO public.payment_orders (id, organization_id, kind, plan_id, provider, fiat_currency, fiat_amount_cents, credit_currency, credit_atoms, bonus_atoms, fx_rate_version_id, fx_rate_snapshot, status) VALUES (${checkout.orderId}::uuid, ${checkout.organizationId}::uuid, ${checkout.kind}, ${planId}::uuid, ${adapter.provider}, ${checkout.fiatCurrency}, ${checkout.fiatAmountCents}, ${creditCurrency}, ${`${creditAtoms}`}::bigint, ${`${bonusAtoms}`}::bigint, ${fxMetadata.fxRateVersionId}::uuid, ${fxMetadata.fxRateSnapshot}, 'PENDING')`;
}

async function finalizeCheckout(
  db: SQL,
  adapter: PaymentAdapter,
  checkout: CreateCheckoutInput,
): Promise<{ order: OrderRow; checkoutUrl: string }> {
  let providerResult: CreateCheckoutResult;
  try {
    providerResult = await adapter.createCheckout(checkout);
  } catch (error) {
    await db`UPDATE public.payment_orders SET status = 'FAILED' WHERE id = ${checkout.orderId}::uuid AND status = 'PENDING'`.catch(
      () => undefined,
    );
    throw error;
  }
  assertSafeUrl(providerResult.checkoutUrl, true);
  const query = `UPDATE public.payment_orders SET external_id = $1, checkout_url = $2 WHERE id = $3::uuid RETURNING ${ORDER_SELECT_ISO}`;
  const [orderRow]: OrderRow[] = await db.unsafe(query, [
    providerResult.externalId,
    providerResult.checkoutUrl,
    checkout.orderId,
  ]);
  if (!orderRow) failPayment("ORDER_NOT_FOUND", "Payment order not found", 404);
  return { order: { ...orderRow }, checkoutUrl: providerResult.checkoutUrl };
}

export type CreateTopupOrderParams = CheckoutUrlParams & {
  organizationId: string;
  fiatCurrency: FiatCurrency;
  fiatAmountCents: number;
  bonusAtoms?: bigint | undefined;
  description?: string | undefined;
};

export async function createTopupOrder(
  db: SQL,
  adapter: PaymentAdapter,
  input: CreateTopupOrderParams,
) {
  if (!Number.isSafeInteger(input.fiatAmountCents) || input.fiatAmountCents <= 0) {
    failPayment("INVALID_AMOUNT", "Invalid fiatAmountCents");
  }
  const bonusAtoms = input.bonusAtoms ?? 0n;
  if (bonusAtoms < 0n) failPayment("INVALID_AMOUNT", "bonusAtoms must be nonnegative");
  assertLuaSafeAtoms(bonusAtoms, "bonusAtoms");
  validateCheckoutUrls(input);
  const checkout = await db.begin("isolation level read committed", async (tx) => {
    const organization = await loadLockedActiveOrgInTx(tx, input.organizationId);
    const { creditAtoms, fxRateVersionId, fxRateSnapshot } = await fiatCentsToCreditAtomsWithFx(
      tx,
      {
        fiatCurrency: input.fiatCurrency,
        fiatAmountCents: input.fiatAmountCents,
        creditCurrency: organization.settlement_currency,
      },
    );
    if (creditAtoms <= 0n) failPayment("INVALID_AMOUNT", "Computed credit_atoms must be positive");
    assertLuaSafeAtoms(creditAtoms, "creditAtoms");
    const checkoutInput: CreateCheckoutInput = {
      ...input,
      orderId: crypto.randomUUID(),
      kind: "TOPUP",
      description: input.description ?? `Wallet Top-up (${organization.settlement_currency})`,
    };
    await insertPendingOrderInTx(
      tx,
      adapter,
      checkoutInput,
      null,
      organization.settlement_currency,
      creditAtoms,
      bonusAtoms,
      { fxRateVersionId, fxRateSnapshot },
    );
    return checkoutInput;
  });
  return finalizeCheckout(db, adapter, checkout);
}

export type CreateSubscriptionOrderParams = CheckoutUrlParams & {
  organizationId: string;
  planId: string;
};

export async function createSubscriptionOrder(
  db: SQL,
  adapter: PaymentAdapter,
  input: CreateSubscriptionOrderParams,
) {
  validateCheckoutUrls(input);
  const checkout = await db.begin("isolation level read committed", async (tx) => {
    const organization = await loadLockedActiveOrgInTx(tx, input.organizationId);
    const [planRow]: PlanRow[] =
      await tx`SELECT id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency, allowance_atoms::text, reset_interval, stripe_price_id, enabled FROM public.plans WHERE id = ${input.planId}::uuid`;
    if (!planRow) failPayment("PLAN_NOT_FOUND", "Plan not found", 404);
    if (!planRow.enabled) failPayment("PLAN_DISABLED", "Plan is disabled", 409);
    if (planRow.currency !== organization.settlement_currency) {
      failPayment("CURRENCY_MISMATCH", "Plan currency mismatch", 409);
    }
    if (planRow.price_fiat_cents <= 0) {
      failPayment("INVALID_AMOUNT", "Subscription price must be positive");
    }
    assertLuaSafeAtoms(toBigInt(planRow.allowance_atoms, "allowance_atoms"), "allowance_atoms");
    const checkoutInput: CreateCheckoutInput = {
      ...input,
      orderId: crypto.randomUUID(),
      kind: "SUBSCRIPTION",
      fiatCurrency: planRow.price_fiat_currency,
      fiatAmountCents: planRow.price_fiat_cents,
      description: `Subscription: ${planRow.name}`,
      plan: {
        id: planRow.id,
        code: planRow.code,
        name: planRow.name,
        billingCycle: planRow.billing_cycle,
        stripePriceId: planRow.stripe_price_id,
      },
    };
    await insertPendingOrderInTx(tx, adapter, checkoutInput, planRow.id, planRow.currency, 0n, 0n);
    return checkoutInput;
  });
  return finalizeCheckout(db, adapter, checkout);
}

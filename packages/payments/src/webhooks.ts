import {
  type LockedWallet,
  type QuotaGuard,
  type WalletDeltaOptions,
  applyWalletDeltaInTx,
  bumpWalletVersionInTx,
  cancelOrExpireSubscription,
  createWalletGrantInTx,
  singleGrantBreakdown,
  toBigInt,
} from "@gateway/billing";
import type {
  FiatCurrency,
  PaymentOrderStatus,
  PlanResetInterval,
  SubscriptionStatus,
} from "@gateway/db";
import type { SQL } from "bun";
import { sanitizeHttpUrl } from "./adapters/http.ts";
import { convertReferralRewardAtomsWithFx, readCommerceSettings } from "./currency.ts";
import { RelockRetryError, UUID_PATTERN, withLockedWallets } from "./db-locks.ts";
import { creditReferralRewardInTx, isEligibleReferralPairInTx } from "./growth.ts";
import { issueInvoiceInTx } from "./invoices.ts";
import {
  ORDER_SELECT_ISO,
  type OrderRow,
  type PlanRow,
  addCalendarPeriodIso,
  computeNextResetIso,
} from "./order-checkout.ts";
import { applyWebhookOrderRefund } from "./order-refund.ts";
import {
  type PaymentAdapter,
  type VerifiedWebhookEvent,
  type WebhookProcessResult,
  failPayment,
} from "./types.ts";

export type WebhookFulfillOptions = {
  bonusExpiresAt?: string | null | undefined;
  billingProfile?: Record<string, unknown> | undefined;
};

type SubscriptionPlanRow = {
  id: string;
  organization_id: string;
  plan_id: string;
  status: SubscriptionStatus;
  plan_allowance_atoms: string;
  reset_interval: PlanResetInterval;
};

type LockedRenewalSubscriptionRow = {
  id: string;
  plan_id: string;
  status: SubscriptionStatus;
  remaining_atoms: string;
  plan_allowance_atoms: string;
  reset_interval: PlanResetInterval;
  price_fiat_cents: number;
  price_fiat_currency: FiatCurrency;
};

function expireRemainingSubscriptionInTx(
  tx: SQL,
  wallet: LockedWallet,
  subscriptionId: string,
  priorRemainingAtoms: bigint,
  idempotencyKey: string,
): Promise<unknown> {
  if (priorRemainingAtoms <= 0n) return Promise.resolve();
  const deltaOptions: WalletDeltaOptions = {
    subscriptionId,
    reference: ["subscription", subscriptionId],
    skipWalletUpdate: true,
  };
  return applyWalletDeltaInTx(
    tx,
    wallet,
    idempotencyKey,
    "SUBSCRIPTION_EXPIRE",
    [-priorRemainingAtoms, 0n, 0n],
    deltaOptions,
  );
}

async function fulfillTopupInTx(
  tx: SQL,
  order: OrderRow,
  wallet: LockedWallet,
  lockedWallets: Map<string, LockedWallet>,
  referrerOrgId: string | null,
  touchedOrgIds: Set<string>,
  bonusExpiresAt?: string | null,
): Promise<string | null> {
  if (order.credit_currency !== wallet.currency) {
    failPayment("CURRENCY_MISMATCH", "Order credit currency does not match wallet currency", 409);
  }
  const creditAtoms = toBigInt(order.credit_atoms, "credit_atoms");
  const bonusAtoms = toBigInt(order.bonus_atoms, "bonus_atoms");
  const bonusGrantId =
    bonusAtoms > 0n
      ? await createWalletGrantInTx(
          tx,
          wallet,
          "TOPUP_BONUS",
          bonusAtoms,
          bonusExpiresAt ?? null,
          order.id,
        )
      : null;
  await applyWalletDeltaInTx(
    tx,
    wallet,
    `payment_order:${order.id}`,
    "TOPUP",
    [0n, bonusAtoms, creditAtoms],
    {
      grantBreakdown: bonusGrantId ? singleGrantBreakdown(bonusGrantId, bonusAtoms) : [],
      reference: ["payment_order", order.id],
    },
  );
  if (
    !referrerOrgId ||
    !(await isEligibleReferralPairInTx(tx, referrerOrgId, order.organization_id))
  ) {
    return null;
  }
  const settings = await readCommerceSettings(tx);
  const referrerWallet = lockedWallets.get(referrerOrgId)!;
  const rewardAtoms = await convertReferralRewardAtomsWithFx(tx, {
    baseAtoms: creditAtoms,
    srcCur: order.credit_currency,
    dstCur: referrerWallet.currency,
    rateBps: settings.referralRateBps,
    pointsPerUsd: settings.pointsPerUsd,
  });
  if (rewardAtoms <= 0n) return null;
  const [existingReward]: { id: string }[] =
    await tx`SELECT id FROM public.referral_rewards WHERE trigger_id = ${order.id} AND trigger_type IN ('FIRST_TOPUP', 'TOPUP') LIMIT 1`;
  if (existingReward) return null;
  const [priorTopupOrder]: { id: string }[] =
    await tx`SELECT id FROM public.payment_orders WHERE organization_id = ${order.organization_id}::uuid AND kind = 'TOPUP' AND id <> ${order.id}::uuid AND status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK') LIMIT 1`;
  const { rewardId } = await creditReferralRewardInTx(
    tx,
    referrerWallet,
    order.organization_id,
    priorTopupOrder ? "TOPUP" : "FIRST_TOPUP",
    order.id,
    rewardAtoms,
  );
  touchedOrgIds.add(referrerOrgId);
  return rewardId;
}

async function fulfillSubscriptionInTx(
  tx: SQL,
  order: OrderRow,
  wallet: LockedWallet,
  paidIso: string,
  externalSubscriptionId?: string,
): Promise<string> {
  if (!order.plan_id) failPayment("INVALID_STATE", "Subscription order missing plan_id", 500);
  const [plan]: PlanRow[] =
    await tx`SELECT id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency, allowance_atoms::text, reset_interval, stripe_price_id, enabled FROM public.plans WHERE id = ${order.plan_id}::uuid FOR UPDATE`;
  if (!plan) failPayment("PLAN_NOT_FOUND", "Plan not found", 404);
  if (order.credit_currency !== wallet.currency || plan.currency !== wallet.currency) {
    failPayment("CURRENCY_MISMATCH", "Order credit currency does not match wallet currency", 409);
  }
  const allowanceAtoms = toBigInt(plan.allowance_atoms, "allowance_atoms");
  const periodEndIso = addCalendarPeriodIso(paidIso, plan.billing_cycle);
  const nextResetIso = computeNextResetIso(paidIso, periodEndIso, plan.reset_interval);
  const [activeSubscription]: { id: string; plan_id: string; remaining_atoms: string }[] =
    await tx`SELECT id, plan_id, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ${order.organization_id}::uuid AND status = 'ACTIVE' FOR UPDATE`;
  const createSubscription = async () => {
    const [inserted]: { id: string }[] =
      await tx`INSERT INTO public.subscriptions (organization_id, plan_id, currency, status, allowance_atoms, remaining_atoms, period_start, period_end, next_allowance_reset_at, external_subscription_id) VALUES (${order.organization_id}::uuid, ${plan.id}::uuid, ${wallet.currency}, 'ACTIVE', ${`${allowanceAtoms}`}::bigint, ${`${allowanceAtoms}`}::bigint, ${paidIso}::timestamptz, ${periodEndIso}::timestamptz, ${nextResetIso}::timestamptz, ${externalSubscriptionId ?? null}) RETURNING id`;
    return inserted!.id;
  };
  let subscriptionId: string;
  let transactionKind: "SUBSCRIPTION_GRANT" | "SUBSCRIPTION_RESET" = "SUBSCRIPTION_GRANT";
  if (activeSubscription) {
    await expireRemainingSubscriptionInTx(
      tx,
      wallet,
      activeSubscription.id,
      toBigInt(activeSubscription.remaining_atoms, "remaining_atoms"),
      `payment_order:${order.id}:sub_expire`,
    );
    if (activeSubscription.plan_id === plan.id) {
      subscriptionId = activeSubscription.id;
      transactionKind = "SUBSCRIPTION_RESET";
      await tx`UPDATE public.subscriptions SET allowance_atoms = ${`${allowanceAtoms}`}::bigint, remaining_atoms = ${`${allowanceAtoms}`}::bigint, period_start = ${paidIso}::timestamptz, period_end = ${periodEndIso}::timestamptz, next_allowance_reset_at = ${nextResetIso}::timestamptz, external_subscription_id = COALESCE(${externalSubscriptionId ?? null}, external_subscription_id), updated_at = now() WHERE id = ${activeSubscription.id}::uuid`;
    } else {
      await tx`UPDATE public.subscriptions SET status = 'EXPIRED', remaining_atoms = 0, updated_at = now() WHERE id = ${activeSubscription.id}::uuid`;
      subscriptionId = await createSubscription();
    }
  } else {
    subscriptionId = await createSubscription();
  }
  await applyWalletDeltaInTx(
    tx,
    wallet,
    `payment_order:${order.id}`,
    transactionKind,
    [allowanceAtoms, 0n, 0n],
    { subscriptionId, reference: ["payment_order", order.id] },
  );
  return subscriptionId;
}

async function processOrderPaid(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  event: Extract<VerifiedWebhookEvent, { type: "order.paid" }>,
  options?: WebhookFulfillOptions,
) {
  if (!UUID_PATTERN.test(event.orderId)) {
    failPayment("ORDER_NOT_FOUND", `Order not found: ${event.orderId}`, 404);
  }
  const [probe]: { id: string; organization_id: string; referred_by_org_id: string | null }[] =
    await db`SELECT o.id, o.organization_id, org.referred_by_org_id FROM public.payment_orders o JOIN public.organizations org ON org.id = o.organization_id WHERE o.id = ${event.orderId}::uuid`;
  if (!probe) failPayment("ORDER_NOT_FOUND", `Order not found: ${event.orderId}`, 404);
  const initialOrgIds = probe.referred_by_org_id
    ? [probe.organization_id, probe.referred_by_org_id]
    : [probe.organization_id];
  const { value } = await withLockedWallets(
    db,
    quotaGuard,
    initialOrgIds,
    async (tx, lockedWallets) => {
      const [orgRow]: { referred_by_org_id: string | null }[] =
        await tx`SELECT referred_by_org_id FROM public.organizations WHERE id = ${probe.organization_id}::uuid`;
      const referrerOrgId = orgRow?.referred_by_org_id ?? null;
      if (referrerOrgId && !lockedWallets.has(referrerOrgId)) {
        throw new RelockRetryError([referrerOrgId]);
      }
      const [order]: OrderRow[] = await tx.unsafe(
        `SELECT ${ORDER_SELECT_ISO} FROM public.payment_orders WHERE id = $1::uuid FOR UPDATE`,
        [event.orderId],
      );
      if (!order) failPayment("ORDER_NOT_FOUND", "Payment order not found", 404);
      const isOrderMismatch =
        order.provider !== event.provider ||
        order.fiat_currency !== event.fiatCurrency ||
        order.fiat_amount_cents !== event.fiatAmountCents;
      if (isOrderMismatch) failPayment("ORDER_MISMATCH", "Webhook does not match order", 409);

      const buildAlreadyHandled = async (orderStatus: PaymentOrderStatus) => {
        const [invoice]: { id: string }[] =
          await tx`SELECT id FROM public.invoices WHERE payment_order_id = ${order.id}::uuid`;
        return {
          value: { applied: false, orderId: order.id, orderStatus, invoiceId: invoice?.id ?? null },
          touchedOrgIds: [] as string[],
        };
      };
      if (order.status !== "PENDING") return buildAlreadyHandled(order.status);

      const [updated]: { id: string; yyyymm: string; paid_iso: string }[] =
        await tx`UPDATE public.payment_orders SET status = 'PAID', external_id = COALESCE(${event.externalId}, external_id), paid_at = now() WHERE id = ${order.id}::uuid AND status = 'PENDING' RETURNING id, to_char(paid_at AT TIME ZONE 'UTC', 'YYYYMM') AS yyyymm, to_char(paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS paid_iso`;
      if (!updated) return buildAlreadyHandled("PAID");

      const wallet = lockedWallets.get(order.organization_id)!;
      const touchedOrgIds = new Set([order.organization_id]);
      const referralRewardId =
        order.kind === "TOPUP"
          ? await fulfillTopupInTx(
              tx,
              order,
              wallet,
              lockedWallets,
              referrerOrgId,
              touchedOrgIds,
              options?.bonusExpiresAt,
            )
          : null;
      const subscriptionId =
        order.kind === "SUBSCRIPTION"
          ? await fulfillSubscriptionInTx(
              tx,
              order,
              wallet,
              updated.paid_iso,
              event.externalSubscriptionId,
            )
          : undefined;
      const invoiceId = await issueInvoiceInTx(
        tx,
        order,
        updated.yyyymm,
        options?.billingProfile ?? {},
        event.externalInvoicePdfUrl,
      );
      const orderStatus: PaymentOrderStatus = "PAID";
      return {
        value: {
          applied: true,
          orderId: order.id,
          orderStatus,
          invoiceId,
          subscriptionId,
          referralRewardId,
        },
        touchedOrgIds: [...touchedOrgIds],
      };
    },
  );
  return value;
}

async function findSubscriptionByExternalId(
  db: SQL,
  externalSubscriptionId: string,
): Promise<SubscriptionPlanRow> {
  const [subscription]: SubscriptionPlanRow[] =
    await db`SELECT s.id, s.organization_id, s.plan_id, s.status, p.allowance_atoms::text AS plan_allowance_atoms, p.reset_interval FROM public.subscriptions s JOIN public.plans p ON p.id = s.plan_id WHERE s.external_subscription_id = ${externalSubscriptionId}`;
  return (
    subscription ??
    failPayment("SUBSCRIPTION_NOT_FOUND", `Missing sub: ${externalSubscriptionId}`, 404)
  );
}

async function processSubscriptionRenewed(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  event: Extract<VerifiedWebhookEvent, { type: "subscription.renewed" }>,
  options?: WebhookFulfillOptions,
) {
  const probe = await findSubscriptionByExternalId(db, event.externalSubscriptionId);
  const idempotencyKey = `sub_renew:${event.provider}:${event.externalInvoiceId}`;
  const { value } = await withLockedWallets(
    db,
    quotaGuard,
    [probe.organization_id],
    async (tx, lockedWallets) => {
      const wallet = lockedWallets.get(probe.organization_id)!;
      const noopOutcome = {
        value: { applied: false, subscriptionId: probe.id },
        touchedOrgIds: [] as string[],
      };
      const [existingTx]: { id: string }[] =
        await tx`SELECT id FROM public.wallet_transactions WHERE idempotency_key = ${idempotencyKey}`;
      if (existingTx) return noopOutcome;
      const [currentSub]: LockedRenewalSubscriptionRow[] =
        await tx`SELECT s.id, s.plan_id, s.status, s.remaining_atoms::text, p.allowance_atoms::text AS plan_allowance_atoms, p.reset_interval, p.price_fiat_cents, p.price_fiat_currency FROM public.subscriptions s JOIN public.plans p ON p.id = s.plan_id WHERE s.id = ${probe.id}::uuid FOR UPDATE OF s`;
      if (!currentSub || currentSub.status === "CANCELLED" || currentSub.status === "EXPIRED") {
        return noopOutcome;
      }
      if (currentSub.status === "PAST_DUE") {
        const [conflictingActive]: { id: string }[] =
          await tx`SELECT id FROM public.subscriptions WHERE organization_id = ${wallet.organizationId}::uuid AND status = 'ACTIVE' AND id <> ${currentSub.id}::uuid FOR UPDATE`;
        if (conflictingActive) return noopOutcome;
      }
      const allowanceAtoms = toBigInt(currentSub.plan_allowance_atoms, "plan_allowance_atoms");
      const nextResetIso = computeNextResetIso(
        event.periodStart,
        event.periodEnd,
        currentSub.reset_interval,
      );
      await expireRemainingSubscriptionInTx(
        tx,
        wallet,
        currentSub.id,
        toBigInt(currentSub.remaining_atoms, "remaining_atoms"),
        `${idempotencyKey}:expire`,
      );
      await tx`UPDATE public.subscriptions SET status = 'ACTIVE', allowance_atoms = ${`${allowanceAtoms}`}::bigint, remaining_atoms = ${`${allowanceAtoms}`}::bigint, period_start = ${event.periodStart}::timestamptz, period_end = ${event.periodEnd}::timestamptz, next_allowance_reset_at = ${nextResetIso}::timestamptz, updated_at = now() WHERE id = ${currentSub.id}::uuid`;
      await applyWalletDeltaInTx(
        tx,
        wallet,
        idempotencyKey,
        "SUBSCRIPTION_RESET",
        [allowanceAtoms, 0n, 0n],
        { subscriptionId: currentSub.id, reference: ["subscription", currentSub.id] },
      );
      let renewalOrderId: string | undefined;
      let invoiceId: string | null = null;
      if (currentSub.price_fiat_cents > 0) {
        const candidateOrderId = crypto.randomUUID();
        const [insertedOrder]: { id: string; yyyymm: string }[] =
          await tx`INSERT INTO public.payment_orders (id, organization_id, kind, plan_id, provider, external_id, fiat_currency, fiat_amount_cents, credit_currency, credit_atoms, bonus_atoms, status, paid_at) VALUES (${candidateOrderId}::uuid, ${wallet.organizationId}::uuid, 'SUBSCRIPTION', ${currentSub.plan_id}::uuid, ${event.provider}, ${event.externalInvoiceId}, ${currentSub.price_fiat_currency}, ${currentSub.price_fiat_cents}, ${wallet.currency}, 0, 0, 'PAID', now()) ON CONFLICT (provider, external_id) WHERE external_id IS NOT NULL DO NOTHING RETURNING id, to_char(paid_at AT TIME ZONE 'UTC', 'YYYYMM') AS yyyymm`;
        if (insertedOrder) {
          renewalOrderId = insertedOrder.id;
          invoiceId = await issueInvoiceInTx(
            tx,
            {
              id: insertedOrder.id,
              organization_id: wallet.organizationId,
              fiat_currency: currentSub.price_fiat_currency,
              fiat_amount_cents: currentSub.price_fiat_cents,
            },
            insertedOrder.yyyymm,
            options?.billingProfile ?? {},
            event.externalInvoicePdfUrl,
          );
        } else {
          const [existingOrder]: { id: string }[] =
            await tx`SELECT id FROM public.payment_orders WHERE provider = ${event.provider} AND external_id = ${event.externalInvoiceId}`;
          if (existingOrder) {
            renewalOrderId = existingOrder.id;
            const safePdfUrl = sanitizeHttpUrl(event.externalInvoicePdfUrl);
            if (safePdfUrl) {
              await tx`UPDATE public.invoices SET external_pdf_url = COALESCE(external_pdf_url, ${safePdfUrl}) WHERE payment_order_id = ${existingOrder.id}::uuid`;
            }
            const [existingInv]: { id: string }[] =
              await tx`SELECT id FROM public.invoices WHERE payment_order_id = ${existingOrder.id}::uuid`;
            invoiceId = existingInv?.id ?? null;
          }
        }
      }
      return {
        value: {
          applied: true,
          subscriptionId: currentSub.id,
          ...(renewalOrderId ? { orderId: renewalOrderId } : {}),
          invoiceId,
        },
        touchedOrgIds: [wallet.organizationId],
      };
    },
  );
  return value;
}

export async function handlePaymentWebhook(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  adapter: PaymentAdapter,
  rawBody: Uint8Array,
  headers: Headers,
  options?: WebhookFulfillOptions,
): Promise<WebhookProcessResult> {
  const event = await adapter.verifyWebhook(rawBody, headers);
  if (!event) {
    return { handled: false, applied: false, eventType: null, ack: adapter.ackResponse };
  }
  const baseResult = { handled: true, eventType: event.type, ack: adapter.ackResponse };
  switch (event.type) {
    case "order.paid":
      return { ...baseResult, ...(await processOrderPaid(db, quotaGuard, event, options)) };
    case "order.failed": {
      if (!UUID_PATTERN.test(event.orderId)) {
        return { ...baseResult, applied: false, orderId: event.orderId };
      }
      const [updated]: { id: string; status: PaymentOrderStatus }[] =
        await db`UPDATE public.payment_orders SET status = 'FAILED', external_id = COALESCE(${event.externalId ?? null}, external_id) WHERE id = ${event.orderId}::uuid AND provider = ${event.provider} AND status = 'PENDING' RETURNING id, status`;
      return {
        ...baseResult,
        applied: Boolean(updated),
        orderId: event.orderId,
        orderStatus: updated?.status,
      };
    }
    case "order.refunded":
    case "order.chargeback":
      return { ...baseResult, ...(await applyWebhookOrderRefund(db, quotaGuard, event)) };
    case "subscription.renewed":
      return {
        ...baseResult,
        ...(await processSubscriptionRenewed(db, quotaGuard, event, options)),
      };
    case "subscription.cancelled": {
      const subscription = await findSubscriptionByExternalId(db, event.externalSubscriptionId);
      const idempotencyKey = `sub_cancel:${event.provider}:${event.eventId}`;
      const cancelled = await cancelOrExpireSubscription(db, quotaGuard, {
        organizationId: subscription.organization_id,
        subscriptionId: subscription.id,
        status: "CANCELLED",
        idempotencyKey,
      });
      return {
        ...baseResult,
        applied: cancelled.applied,
        subscriptionId: cancelled.subscriptionId,
      };
    }
    case "subscription.payment_failed": {
      const subscription = await findSubscriptionByExternalId(db, event.externalSubscriptionId);
      const { value: applied } = await withLockedWallets(
        db,
        quotaGuard,
        [subscription.organization_id],
        async (tx, lockedWallets) => {
          const [updated]: { id: string }[] =
            await tx`UPDATE public.subscriptions SET status = 'PAST_DUE', updated_at = now() WHERE id = ${subscription.id}::uuid AND status = 'ACTIVE' RETURNING id`;
          if (!updated) return { value: false, touchedOrgIds: [] as string[] };
          await bumpWalletVersionInTx(tx, lockedWallets.get(subscription.organization_id)!);
          return { value: true, touchedOrgIds: [subscription.organization_id] };
        },
      );
      return { ...baseResult, applied, subscriptionId: subscription.id };
    }
  }
}

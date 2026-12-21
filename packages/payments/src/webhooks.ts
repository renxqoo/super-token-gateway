import {
  type QuotaGuard,
  activateOrResetSubscription,
  cancelOrExpireSubscription,
  refundOrChargebackOrder,
} from "@gateway/billing";
import type {
  FiatCurrency,
  PaymentOrderKind,
  PaymentOrderStatus,
  PlanResetInterval,
  SubscriptionStatus,
} from "@gateway/db";
import type { SQL } from "bun";
import { convertReferralRewardAtoms, readCommerceSettings } from "./currency.ts";
import * as L from "./db-locks.ts";
import { creditReferralRewardInTx } from "./growth.ts";
import * as O from "./orders.ts";
import * as P from "./types.ts";

class RelockRetryError extends Error {
  constructor(public readonly additionalOrgIds: readonly string[]) {
    super("RelockRetry");
  }
}

export type WebhookFulfillOptions = {
  bonusExpiresAt?: string | null | undefined;
  billingProfile?: Record<string, unknown> | undefined;
};
type RefOrd = L.StrRow<"id" | "credit_atoms" | "refunded_credit_atoms"> & {
  kind: PaymentOrderKind;
  fiat_amount_cents: number;
  refunded_fiat_cents: number;
};
type SubJoin = L.StrRow<"id" | "organization_id" | "plan_id" | "plan_allowance_atoms"> & {
  status: SubscriptionStatus;
  reset_interval: PlanResetInterval;
};

async function issueInvoiceInTx(
  tx: SQL,
  orgId: string,
  orderId: string,
  yyyymm: string,
  currency: FiatCurrency,
  amountCents: number,
  profile: Record<string, unknown>,
  pdfUrl?: string,
) {
  const hex = orderId.replace(/-/g, "").toUpperCase();
  let invNo = `INV-${yyyymm}-${hex.slice(0, 8)}`;
  const [col]: L.StrRow<"payment_order_id">[] =
    await tx`SELECT payment_order_id FROM public.invoices WHERE invoice_number = ${invNo}`;
  if (col && col.payment_order_id !== orderId) invNo = `INV-${yyyymm}-${hex.slice(-12)}`;
  const [ins]: L.StrRow<"id">[] =
    await tx`INSERT INTO public.invoices (organization_id, payment_order_id, invoice_number, currency, amount_cents, status, billing_profile, external_pdf_url) VALUES (${orgId}::uuid, ${orderId}::uuid, ${invNo}, ${currency}, ${amountCents}, 'ISSUED', ${tx.json(profile)}, ${pdfUrl ?? null}) ON CONFLICT (payment_order_id) DO NOTHING RETURNING id`;
  return (
    ins?.id ??
    (
      await tx<
        L.StrRow<"id">[]
      >`SELECT id FROM public.invoices WHERE payment_order_id = ${orderId}::uuid`
    )[0]!.id
  );
}

async function expireSubRemInTx(
  tx: SQL,
  w: L.LockedWallet,
  subId: string,
  prior: bigint,
  idem: string,
) {
  if (prior > 0n) {
    await L.applyWalletDeltaInTx(tx, w, idem, "SUBSCRIPTION_EXPIRE", [-prior, 0n, 0n], {
      subId,
      ref: ["subscription", subId],
      skipWallet: true,
    });
  }
}

async function fulfillTopupInTx(
  tx: SQL,
  order: O.OrderRow,
  w: L.LockedWallet,
  locked: Map<string, L.LockedWallet>,
  refOrgId: string | null,
  touched: Set<string>,
  bonusExp?: string | null,
) {
  const credit = L.toBigInt(order.credit_atoms, "ca");
  const bonus = L.toBigInt(order.bonus_atoms, "ba");
  const bGrant =
    bonus > 0n
      ? await L.insertWalletGrantInTx(tx, w, "TOPUP_BONUS", bonus, bonusExp ?? null, order.id)
      : null;
  await L.applyWalletDeltaInTx(tx, w, `payment_order:${order.id}`, "TOPUP", [0n, bonus, credit], {
    gb: bGrant ? L.gb1(bGrant, bonus) : [],
    ref: ["payment_order", order.id],
  });
  if (!refOrgId || refOrgId === order.organization_id) return null;
  const cfg = await readCommerceSettings(tx);
  const rw = locked.get(refOrgId)!;
  const reward = convertReferralRewardAtoms(
    credit,
    order.credit_currency,
    rw.currency,
    cfg.referralRateBps,
    cfg.pointsPerUsd,
  );
  if (reward <= 0n) return null;
  const [exRef]: L.StrRow<"id">[] =
    await tx`SELECT id FROM public.referral_rewards WHERE trigger_id = ${order.id} AND trigger_type IN ('FIRST_TOPUP', 'TOPUP') LIMIT 1`;
  if (exRef) return null;
  const [prior]: L.StrRow<"id">[] =
    await tx`SELECT id FROM public.payment_orders WHERE organization_id = ${order.organization_id}::uuid AND kind = 'TOPUP' AND id <> ${order.id}::uuid AND status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK') LIMIT 1`;
  const { rewardId } = await creditReferralRewardInTx(
    tx,
    rw,
    order.organization_id,
    prior ? "TOPUP" : "FIRST_TOPUP",
    order.id,
    reward,
  );
  touched.add(refOrgId);
  return rewardId;
}

async function fulfillSubInTx(
  tx: SQL,
  order: O.OrderRow,
  w: L.LockedWallet,
  paidIso: string,
  extSubId?: string,
) {
  if (!order.plan_id) P.failPayment("INVALID_STATE", "Subscription order missing plan_id", 500);
  const [plan]: O.PlanRow[] =
    await tx`SELECT id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency, allowance_atoms::text, reset_interval, stripe_price_id, enabled FROM public.plans WHERE id = ${order.plan_id}::uuid FOR UPDATE`;
  if (!plan) P.failPayment("PLAN_NOT_FOUND", "Plan not found", 404);
  if (plan.currency !== w.currency)
    P.failPayment("CURRENCY_MISMATCH", "Plan currency mismatch", 409);
  const allowance = L.toBigInt(plan.allowance_atoms, "al");
  const periodEnd = O.addCalendarPeriodIso(paidIso, plan.billing_cycle);
  const nextReset = O.computeNextResetIso(paidIso, periodEnd, plan.reset_interval);
  const [active]: L.StrRow<"id" | "plan_id" | "remaining_atoms">[] =
    await tx`SELECT id, plan_id, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ${order.organization_id}::uuid AND status = 'ACTIVE' FOR UPDATE`;
  const createSub = async () =>
    (
      await tx<
        L.StrRow<"id">[]
      >`INSERT INTO public.subscriptions (organization_id, plan_id, currency, status, allowance_atoms, remaining_atoms, period_start, period_end, next_allowance_reset_at, external_subscription_id) VALUES (${order.organization_id}::uuid, ${plan.id}::uuid, ${w.currency}, 'ACTIVE', ${`${allowance}`}::bigint, ${`${allowance}`}::bigint, ${paidIso}::timestamptz, ${periodEnd}::timestamptz, ${nextReset}::timestamptz, ${extSubId ?? null}) RETURNING id`
    )[0]!.id;
  let subId: string;
  let kind: "SUBSCRIPTION_GRANT" | "SUBSCRIPTION_RESET" = "SUBSCRIPTION_GRANT";
  if (active) {
    await expireSubRemInTx(
      tx,
      w,
      active.id,
      L.toBigInt(active.remaining_atoms, "rem"),
      `payment_order:${order.id}:sub_expire`,
    );
    if (active.plan_id === plan.id) {
      subId = active.id;
      kind = "SUBSCRIPTION_RESET";
      await tx`UPDATE public.subscriptions SET allowance_atoms = ${`${allowance}`}::bigint, remaining_atoms = ${`${allowance}`}::bigint, period_start = ${paidIso}::timestamptz, period_end = ${periodEnd}::timestamptz, next_allowance_reset_at = ${nextReset}::timestamptz, external_subscription_id = COALESCE(${extSubId ?? null}, external_subscription_id), updated_at = now() WHERE id = ${active.id}::uuid`;
    } else {
      await tx`UPDATE public.subscriptions SET status = 'EXPIRED', remaining_atoms = 0, updated_at = now() WHERE id = ${active.id}::uuid`;
      subId = await createSub();
    }
  } else subId = await createSub();
  await L.applyWalletDeltaInTx(tx, w, `payment_order:${order.id}`, kind, [allowance, 0n, 0n], {
    subId,
    ref: ["payment_order", order.id],
  });
  return subId;
}

async function processOrderPaid(
  db: SQL,
  qg: QuotaGuard | null,
  ev: Extract<P.VerifiedWebhookEvent, { type: "order.paid" }>,
  opts?: WebhookFulfillOptions,
) {
  const [probe]: { id: string; organization_id: string; referred_by_org_id: string | null }[] =
    await db`SELECT o.id, o.organization_id, org.referred_by_org_id FROM public.payment_orders o JOIN public.organizations org ON org.id = o.organization_id WHERE o.id = ${ev.orderId}::uuid`;
  if (!probe) P.failPayment("ORDER_NOT_FOUND", `Order not found: ${ev.orderId}`, 404);
  let lockIds = probe.referred_by_org_id
    ? [probe.organization_id, probe.referred_by_org_id]
    : [probe.organization_id];

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const txRes = await db.begin("isolation level read committed", async (tx) => {
        const locked = await L.lockWalletsAscInTx(tx, lockIds);
        const [orgR]: { referred_by_org_id: string | null }[] =
          await tx`SELECT referred_by_org_id FROM public.organizations WHERE id = ${probe.organization_id}::uuid`;
        const refOrgId = orgR?.referred_by_org_id ?? null;
        if (refOrgId && !locked.has(refOrgId)) throw new RelockRetryError([refOrgId]);
        const [order]: O.OrderRow[] = await tx.unsafe(
          `SELECT ${O.ORDER_SELECT_ISO} FROM public.payment_orders WHERE id = $1::uuid FOR UPDATE`,
          [ev.orderId],
        );
        if (!order) P.failPayment("ORDER_NOT_FOUND", "Payment order not found", 404);
        if (
          order.provider !== ev.provider ||
          order.fiat_currency !== ev.fiatCurrency ||
          order.fiat_amount_cents !== ev.fiatAmountCents
        )
          P.failPayment("ORDER_MISMATCH", "Webhook does not match order", 409);

        const noop = async (orderStatus: PaymentOrderStatus) => {
          const [inv]: L.StrRow<"id">[] =
            await tx`SELECT id FROM public.invoices WHERE payment_order_id = ${order.id}::uuid`;
          return {
            applied: false,
            orderId: order.id,
            orderStatus,
            invoiceId: inv?.id ?? null,
            snapshots: [],
          };
        };
        if (order.status !== "PENDING") return noop(order.status);
        const [upd]: L.StrRow<"id" | "yyyymm" | "paid_iso">[] =
          await tx`UPDATE public.payment_orders SET status = 'PAID', external_id = COALESCE(external_id, ${ev.externalId}), paid_at = now() WHERE id = ${order.id}::uuid AND status = 'PENDING' RETURNING id, to_char(paid_at AT TIME ZONE 'UTC', 'YYYYMM') AS yyyymm, to_char(paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS paid_iso`;
        if (!upd) return noop("PAID");

        const w = locked.get(order.organization_id)!;
        const touched = new Set<string>([order.organization_id]);
        const referralRewardId =
          order.kind === "TOPUP"
            ? await fulfillTopupInTx(tx, order, w, locked, refOrgId, touched, opts?.bonusExpiresAt)
            : null;
        const subscriptionId =
          order.kind === "SUBSCRIPTION"
            ? await fulfillSubInTx(tx, order, w, upd.paid_iso, ev.externalSubscriptionId)
            : undefined;
        const invoiceId = await issueInvoiceInTx(
          tx,
          order.organization_id,
          order.id,
          upd.yyyymm,
          order.fiat_currency,
          order.fiat_amount_cents,
          opts?.billingProfile ?? {},
          ev.externalInvoicePdfUrl,
        );
        return {
          applied: true,
          orderId: order.id,
          orderStatus: "PAID" as PaymentOrderStatus,
          invoiceId,
          subscriptionId,
          referralRewardId,
          snapshots: await L.readOrgBalancesInTx(tx, [...touched]),
        };
      });
      await L.syncQuotaSnapshots(qg, txRes.snapshots);
      return txRes;
    } catch (e) {
      if (e instanceof RelockRetryError) {
        lockIds = [...new Set([...lockIds, ...e.additionalOrgIds])];
        continue;
      }
      throw e;
    }
  }
  P.failPayment("RELOCK_EXHAUSTED", "Exceeded wallet relock retries", 409);
}

async function processOrderRefund(
  db: SQL,
  qg: QuotaGuard | null,
  ev: Extract<P.VerifiedWebhookEvent, { type: "order.refunded" | "order.chargeback" }>,
) {
  const [byId]: RefOrd[] = ev.orderId
    ? await db`SELECT id, kind, fiat_amount_cents, refunded_fiat_cents, credit_atoms::text, refunded_credit_atoms::text FROM public.payment_orders WHERE id = ${ev.orderId}::uuid AND provider = ${ev.provider}`
    : [];
  const [byExt]: RefOrd[] =
    !byId && ev.externalOrderId
      ? await db`SELECT id, kind, fiat_amount_cents, refunded_fiat_cents, credit_atoms::text, refunded_credit_atoms::text FROM public.payment_orders WHERE provider = ${ev.provider} AND external_id = ${ev.externalOrderId}`
      : [];
  const order = byId ?? byExt;
  if (!order) P.failPayment("ORDER_NOT_FOUND", "Payment order not found for refund webhook", 404);
  const res = await refundOrChargebackOrder(db, qg, {
    paymentOrderId: order.id,
    provider: ev.provider,
    externalRefundId: ev.externalRefundId,
    kind: ev.type === "order.chargeback" ? "CHARGEBACK" : "REFUND",
    fiatCents: ev.fiatCents,
    creditAtoms: O.computeProportionalCreditAtoms(order, ev.fiatCents),
  });
  if (res.orderStatus === "REFUNDED" || res.orderStatus === "CHARGEBACK") {
    await db`UPDATE public.invoices SET status = 'VOID' WHERE payment_order_id = ${order.id}::uuid AND status = 'ISSUED'`;
  }
  return {
    applied: res.applied,
    orderId: order.id,
    orderStatus: res.orderStatus,
    refundId: res.refundId,
  };
}

async function findSubByExt(db: SQL, extId: string): Promise<SubJoin> {
  const [sub]: SubJoin[] =
    await db`SELECT s.id, s.organization_id, s.plan_id, s.status, p.allowance_atoms::text AS plan_allowance_atoms, p.reset_interval FROM public.subscriptions s JOIN public.plans p ON p.id = s.plan_id WHERE s.external_subscription_id = ${extId}`;
  return sub ?? P.failPayment("SUBSCRIPTION_NOT_FOUND", `Missing sub: ${extId}`, 404);
}

async function processSubRenewed(
  db: SQL,
  qg: QuotaGuard | null,
  ev: Extract<P.VerifiedWebhookEvent, { type: "subscription.renewed" }>,
) {
  const sub = await findSubByExt(db, ev.externalSubscriptionId);
  if (sub.status === "CANCELLED" || sub.status === "EXPIRED")
    return { applied: false, subscriptionId: sub.id };
  const allowance = L.toBigInt(sub.plan_allowance_atoms, "al");
  const nextReset = O.computeNextResetIso(ev.periodStart, ev.periodEnd, sub.reset_interval);
  const idem = `sub_renew:${ev.provider}:${ev.externalInvoiceId}`;
  if (sub.status === "ACTIVE") {
    const r = await activateOrResetSubscription(db, qg, {
      organizationId: sub.organization_id,
      planId: sub.plan_id,
      allowanceAtoms: allowance,
      periodStart: ev.periodStart,
      periodEnd: ev.periodEnd,
      nextAllowanceResetAt: nextReset,
      externalSubscriptionId: ev.externalSubscriptionId,
      idempotencyKey: idem,
    });
    return { applied: r.applied, subscriptionId: r.subscriptionId };
  }
  const txRes = await db.begin("isolation level read committed", async (tx) => {
    const w = (await L.lockWalletsAscInTx(tx, [sub.organization_id])).get(sub.organization_id)!;
    const [ex]: L.StrRow<"id">[] =
      await tx`SELECT id FROM public.wallet_transactions WHERE idempotency_key = ${idem}`;
    if (ex) return { applied: false, subscriptionId: sub.id, snapshots: [] };
    const [cur]: (L.StrRow<"id" | "remaining_atoms"> & { status: SubscriptionStatus })[] =
      await tx`SELECT id, status, remaining_atoms::text FROM public.subscriptions WHERE id = ${sub.id}::uuid FOR UPDATE`;
    if (!cur || cur.status === "CANCELLED" || cur.status === "EXPIRED")
      return { applied: false, subscriptionId: sub.id, snapshots: [] };
    await expireSubRemInTx(tx, w, cur.id, L.toBigInt(cur.remaining_atoms, "rem"), `${idem}:expire`);
    await tx`UPDATE public.subscriptions SET status = 'ACTIVE', allowance_atoms = ${`${allowance}`}::bigint, remaining_atoms = ${`${allowance}`}::bigint, period_start = ${ev.periodStart}::timestamptz, period_end = ${ev.periodEnd}::timestamptz, next_allowance_reset_at = ${nextReset}::timestamptz, updated_at = now() WHERE id = ${cur.id}::uuid`;
    await L.applyWalletDeltaInTx(tx, w, idem, "SUBSCRIPTION_RESET", [allowance, 0n, 0n], {
      subId: cur.id,
      ref: ["subscription", cur.id],
    });
    return {
      applied: true,
      subscriptionId: cur.id,
      snapshots: await L.readOrgBalancesInTx(tx, [sub.organization_id]),
    };
  });
  await L.syncQuotaSnapshots(qg, txRes.snapshots);
  return { applied: txRes.applied, subscriptionId: txRes.subscriptionId };
}

export async function handlePaymentWebhook(
  db: SQL,
  qg: QuotaGuard | null,
  adapter: P.PaymentAdapter,
  rawBody: Uint8Array,
  headers: Headers,
  opts?: WebhookFulfillOptions,
): Promise<P.WebhookProcessResult> {
  const ev = await adapter.verifyWebhook(rawBody, headers);
  if (!ev) return { handled: false, applied: false, eventType: null, ack: adapter.ackResponse };
  const base = { handled: true, eventType: ev.type, ack: adapter.ackResponse };
  switch (ev.type) {
    case "order.paid":
      return { ...base, ...(await processOrderPaid(db, qg, ev, opts)) };
    case "order.failed": {
      const [row]: { id: string; status: PaymentOrderStatus }[] =
        await db`UPDATE public.payment_orders SET status = 'FAILED', external_id = COALESCE(external_id, ${ev.externalId ?? null}) WHERE id = ${ev.orderId}::uuid AND provider = ${ev.provider} AND status = 'PENDING' RETURNING id, status`;
      return { ...base, applied: Boolean(row), orderId: ev.orderId, orderStatus: row?.status };
    }
    case "order.refunded":
    case "order.chargeback":
      return { ...base, ...(await processOrderRefund(db, qg, ev)) };
    case "subscription.renewed":
      return { ...base, ...(await processSubRenewed(db, qg, ev)) };
    case "subscription.cancelled": {
      const sub = await findSubByExt(db, ev.externalSubscriptionId);
      const r = await cancelOrExpireSubscription(db, qg, {
        organizationId: sub.organization_id,
        subscriptionId: sub.id,
        status: "CANCELLED",
        idempotencyKey: `sub_cancel:${ev.provider}:${ev.eventId}`,
      });
      return { ...base, applied: r.applied, subscriptionId: r.subscriptionId };
    }
    case "subscription.payment_failed": {
      const sub = await findSubByExt(db, ev.externalSubscriptionId);
      const txRes = await db.begin("isolation level read committed", async (tx) => {
        const w = (await L.lockWalletsAscInTx(tx, [sub.organization_id])).get(sub.organization_id)!;
        const [upd]: L.StrRow<"id">[] =
          await tx`UPDATE public.subscriptions SET status = 'PAST_DUE', updated_at = now() WHERE id = ${sub.id}::uuid AND status = 'ACTIVE' RETURNING id`;
        if (!upd) return { applied: false, snapshots: [] };
        w.balanceVersion += 1n;
        await tx`UPDATE public.wallets SET balance_version = ${`${w.balanceVersion}`}::bigint, updated_at = now() WHERE organization_id = ${w.organizationId}::uuid`;
        return { applied: true, snapshots: await L.readOrgBalancesInTx(tx, [sub.organization_id]) };
      });
      await L.syncQuotaSnapshots(qg, txRes.snapshots);
      return { ...base, applied: txRes.applied, subscriptionId: sub.id };
    }
  }
}

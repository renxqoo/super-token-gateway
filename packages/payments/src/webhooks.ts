import { type QuotaGuard, cancelOrExpireSubscription } from "@gateway/billing";
import type * as DB from "@gateway/db";
import type { SQL } from "bun";
import { sanitizeHttpUrl } from "./adapters/http.ts";
import { convertReferralRewardAtomsWithFx, readCommerceSettings } from "./currency.ts";
import * as L from "./db-locks.ts";
import { creditReferralRewardInTx, isEligibleReferralPairInTx } from "./growth.ts";
import * as O from "./orders.ts";
import * as P from "./types.ts";
import { failPayment as fail } from "./types.ts";

export type WebhookFulfillOptions = {
  bonusExpiresAt?: string | null | undefined;
  billingProfile?: Record<string, unknown> | undefined;
};
type SubJoin = L.StrRow<"id" | "organization_id" | "plan_id" | "plan_allowance_atoms"> & {
  status: DB.SubscriptionStatus;
  reset_interval: DB.PlanResetInterval;
};
const [bi, dlt] = [L.toBigInt, L.applyWalletDeltaInTx];

async function issueInvoiceInTx(
  tx: SQL,
  o: O.OrderRow,
  ym: string,
  profile: Record<string, unknown>,
  pdfUrl?: string,
) {
  const hex = o.id.replace(/-/g, "").toUpperCase();
  let invNo = `INV-${ym}-${hex.slice(0, 8)}`;
  const [col]: L.StrRow<"payment_order_id">[] =
    await tx`SELECT payment_order_id FROM public.invoices WHERE invoice_number = ${invNo}`;
  if (col && col.payment_order_id !== o.id) invNo = `INV-${ym}-${hex.slice(-12)}`;
  const [ins]: L.StrRow<"id">[] =
    await tx`INSERT INTO public.invoices (organization_id, payment_order_id, invoice_number, currency, amount_cents, status, billing_profile, external_pdf_url) VALUES (${o.organization_id}::uuid, ${o.id}::uuid, ${invNo}, ${o.fiat_currency}, ${o.fiat_amount_cents}, 'ISSUED', ${tx.json(profile)}, ${sanitizeHttpUrl(pdfUrl) ?? null}) ON CONFLICT (payment_order_id) DO NOTHING RETURNING id`;
  if (ins) return ins.id;
  const [ex]: L.StrRow<"id">[] =
    await tx`SELECT id FROM public.invoices WHERE payment_order_id = ${o.id}::uuid`;
  return ex!.id;
}

const expRem = (tx: SQL, w: L.LockedWallet, subId: string, prior: bigint, idem: string) => {
  const o: L.DeltaOpt = { subId, ref: ["subscription", subId], skipWallet: true };
  return prior > 0n
    ? dlt(tx, w, idem, "SUBSCRIPTION_EXPIRE", [-prior, 0n, 0n], o)
    : Promise.resolve();
};

async function fulfillTopupInTx(
  tx: SQL,
  o: O.OrderRow,
  w: L.LockedWallet,
  lk: Map<string, L.LockedWallet>,
  refOrgId: string | null,
  touched: Set<string>,
  bonusExp?: string | null,
) {
  const [credit, bonus] = [bi(o.credit_atoms, "ca"), bi(o.bonus_atoms, "ba")];
  const bg =
    bonus > 0n
      ? await L.insertWalletGrantInTx(tx, w, "TOPUP_BONUS", bonus, bonusExp ?? null, o.id)
      : null;
  const op: L.DeltaOpt = { gb: bg ? L.gb1(bg, bonus) : [], ref: ["payment_order", o.id] };
  await dlt(tx, w, `payment_order:${o.id}`, "TOPUP", [0n, bonus, credit], op);
  if (!refOrgId || !(await isEligibleReferralPairInTx(tx, refOrgId, o.organization_id)))
    return null;
  const [cfg, rw] = [await readCommerceSettings(tx), lk.get(refOrgId)!];
  const rew = await convertReferralRewardAtomsWithFx(tx, {
    baseAtoms: credit,
    srcCur: o.credit_currency,
    dstCur: rw.currency,
    rateBps: cfg.referralRateBps,
    pointsPerUsd: cfg.pointsPerUsd,
  });
  if (rew <= 0n) return null;
  const [exRef]: L.StrRow<"id">[] =
    await tx`SELECT id FROM public.referral_rewards WHERE trigger_id = ${o.id} AND trigger_type IN ('FIRST_TOPUP', 'TOPUP') LIMIT 1`;
  if (exRef) return null;
  const [prior]: L.StrRow<"id">[] =
    await tx`SELECT id FROM public.payment_orders WHERE organization_id = ${o.organization_id}::uuid AND kind = 'TOPUP' AND id <> ${o.id}::uuid AND status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK') LIMIT 1`;
  const { rewardId } = await creditReferralRewardInTx(
    tx,
    rw,
    o.organization_id,
    prior ? "TOPUP" : "FIRST_TOPUP",
    o.id,
    rew,
  );
  touched.add(refOrgId);
  return rewardId;
}

async function fulfillSubInTx(
  tx: SQL,
  o: O.OrderRow,
  w: L.LockedWallet,
  paidIso: string,
  extSubId?: string,
) {
  if (!o.plan_id) fail("INVALID_STATE", "Subscription order missing plan_id", 500);
  const [plan]: O.PlanRow[] =
    await tx`SELECT id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency, allowance_atoms::text, reset_interval, stripe_price_id, enabled FROM public.plans WHERE id = ${o.plan_id}::uuid FOR UPDATE`;
  if (!plan) fail("PLAN_NOT_FOUND", "Plan not found", 404);
  if (plan.currency !== w.currency) fail("CURRENCY_MISMATCH", "Plan currency mismatch", 409);
  const [al, pEnd] = [
    bi(plan.allowance_atoms, "al"),
    O.addCalendarPeriodIso(paidIso, plan.billing_cycle),
  ];
  const nextR = O.computeNextResetIso(paidIso, pEnd, plan.reset_interval);
  const [active]: L.StrRow<"id" | "plan_id" | "remaining_atoms">[] =
    await tx`SELECT id, plan_id, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ${o.organization_id}::uuid AND status = 'ACTIVE' FOR UPDATE`;
  const mkSub = async () => {
    const [r]: L.StrRow<"id">[] =
      await tx`INSERT INTO public.subscriptions (organization_id, plan_id, currency, status, allowance_atoms, remaining_atoms, period_start, period_end, next_allowance_reset_at, external_subscription_id) VALUES (${o.organization_id}::uuid, ${plan.id}::uuid, ${w.currency}, 'ACTIVE', ${`${al}`}::bigint, ${`${al}`}::bigint, ${paidIso}::timestamptz, ${pEnd}::timestamptz, ${nextR}::timestamptz, ${extSubId ?? null}) RETURNING id`;
    return r!.id;
  };
  let subId: string;
  let kind: "SUBSCRIPTION_GRANT" | "SUBSCRIPTION_RESET" = "SUBSCRIPTION_GRANT";
  if (active) {
    await expRem(
      tx,
      w,
      active.id,
      bi(active.remaining_atoms, "rem"),
      `payment_order:${o.id}:sub_expire`,
    );
    if (active.plan_id === plan.id) {
      [subId, kind] = [active.id, "SUBSCRIPTION_RESET"];
      await tx`UPDATE public.subscriptions SET allowance_atoms = ${`${al}`}::bigint, remaining_atoms = ${`${al}`}::bigint, period_start = ${paidIso}::timestamptz, period_end = ${pEnd}::timestamptz, next_allowance_reset_at = ${nextR}::timestamptz, external_subscription_id = COALESCE(${extSubId ?? null}, external_subscription_id), updated_at = now() WHERE id = ${active.id}::uuid`;
    } else {
      await tx`UPDATE public.subscriptions SET status = 'EXPIRED', remaining_atoms = 0, updated_at = now() WHERE id = ${active.id}::uuid`;
      subId = await mkSub();
    }
  } else subId = await mkSub();
  await dlt(tx, w, `payment_order:${o.id}`, kind, [al, 0n, 0n], {
    subId,
    ref: ["payment_order", o.id],
  });
  return subId;
}

async function processOrderPaid(
  db: SQL,
  qg: QuotaGuard | null,
  ev: Extract<P.VerifiedWebhookEvent, { type: "order.paid" }>,
  opts?: WebhookFulfillOptions,
) {
  if (!L.UUID_RE.test(ev.orderId)) fail("ORDER_NOT_FOUND", `Order not found: ${ev.orderId}`, 404);
  const [probe]: { id: string; organization_id: string; referred_by_org_id: string | null }[] =
    await db`SELECT o.id, o.organization_id, org.referred_by_org_id FROM public.payment_orders o JOIN public.organizations org ON org.id = o.organization_id WHERE o.id = ${ev.orderId}::uuid`;
  if (!probe) fail("ORDER_NOT_FOUND", `Order not found: ${ev.orderId}`, 404);
  const ids = probe.referred_by_org_id
    ? [probe.organization_id, probe.referred_by_org_id]
    : [probe.organization_id];
  const { val } = await L.withLockedWallets(db, qg, ids, async (tx, lk) => {
    const [orgR]: { referred_by_org_id: string | null }[] =
      await tx`SELECT referred_by_org_id FROM public.organizations WHERE id = ${probe.organization_id}::uuid`;
    const refOrgId = orgR?.referred_by_org_id ?? null;
    if (refOrgId && !lk.has(refOrgId)) throw new L.RelockRetryError([refOrgId]);
    const q = `SELECT ${O.ORDER_SELECT_ISO} FROM public.payment_orders WHERE id = $1::uuid FOR UPDATE`;
    const [o]: O.OrderRow[] = await tx.unsafe(q, [ev.orderId]);
    if (!o) fail("ORDER_NOT_FOUND", "Payment order not found", 404);
    const bad =
      o.provider !== ev.provider ||
      o.fiat_currency !== ev.fiatCurrency ||
      o.fiat_amount_cents !== ev.fiatAmountCents;
    if (bad) fail("ORDER_MISMATCH", "Webhook does not match order", 409);
    const noop = async (orderStatus: DB.PaymentOrderStatus) => {
      const [inv]: L.StrRow<"id">[] =
        await tx`SELECT id FROM public.invoices WHERE payment_order_id = ${o.id}::uuid`;
      return {
        val: { applied: false, orderId: o.id, orderStatus, invoiceId: inv?.id ?? null },
        touched: [] as string[],
      };
    };
    if (o.status !== "PENDING") return noop(o.status);
    const [upd]: L.StrRow<"id" | "yyyymm" | "paid_iso">[] =
      await tx`UPDATE public.payment_orders SET status = 'PAID', external_id = COALESCE(${ev.externalId}, external_id), paid_at = now() WHERE id = ${o.id}::uuid AND status = 'PENDING' RETURNING id, to_char(paid_at AT TIME ZONE 'UTC', 'YYYYMM') AS yyyymm, to_char(paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS paid_iso`;
    if (!upd) return noop("PAID");
    const [w, touched] = [lk.get(o.organization_id)!, new Set([o.organization_id])];
    const referralRewardId =
      o.kind === "TOPUP"
        ? await fulfillTopupInTx(tx, o, w, lk, refOrgId, touched, opts?.bonusExpiresAt)
        : null;
    const subscriptionId =
      o.kind === "SUBSCRIPTION"
        ? await fulfillSubInTx(tx, o, w, upd.paid_iso, ev.externalSubscriptionId)
        : undefined;
    const invoiceId = await issueInvoiceInTx(
      tx,
      o,
      upd.yyyymm,
      opts?.billingProfile ?? {},
      ev.externalInvoicePdfUrl,
    );
    const orderStatus: DB.PaymentOrderStatus = "PAID";
    return {
      val: {
        applied: true,
        orderId: o.id,
        orderStatus,
        invoiceId,
        subscriptionId,
        referralRewardId,
      },
      touched: [...touched],
    };
  });
  return val;
}

async function findSubByExt(db: SQL, extId: string): Promise<SubJoin> {
  const [sub]: SubJoin[] =
    await db`SELECT s.id, s.organization_id, s.plan_id, s.status, p.allowance_atoms::text AS plan_allowance_atoms, p.reset_interval FROM public.subscriptions s JOIN public.plans p ON p.id = s.plan_id WHERE s.external_subscription_id = ${extId}`;
  return sub ?? fail("SUBSCRIPTION_NOT_FOUND", `Missing sub: ${extId}`, 404);
}

async function processSubRenewed(
  db: SQL,
  qg: QuotaGuard | null,
  ev: Extract<P.VerifiedWebhookEvent, { type: "subscription.renewed" }>,
) {
  const probe = await findSubByExt(db, ev.externalSubscriptionId);
  const idem = `sub_renew:${ev.provider}:${ev.externalInvoiceId}`;
  const { val } = await L.withLockedWallets(db, qg, [probe.organization_id], async (tx, lk) => {
    const w = lk.get(probe.organization_id)!;
    const no = { val: { applied: false, subscriptionId: probe.id }, touched: [] as string[] };
    const [ex]: L.StrRow<"id">[] =
      await tx`SELECT id FROM public.wallet_transactions WHERE idempotency_key = ${idem}`;
    if (ex) return no;
    type LSub = L.StrRow<"id" | "remaining_atoms" | "plan_allowance_atoms"> & {
      status: DB.SubscriptionStatus;
      reset_interval: DB.PlanResetInterval;
    };
    const [cur]: LSub[] =
      await tx`SELECT s.id, s.status, s.remaining_atoms::text, p.allowance_atoms::text AS plan_allowance_atoms, p.reset_interval FROM public.subscriptions s JOIN public.plans p ON p.id = s.plan_id WHERE s.id = ${probe.id}::uuid FOR UPDATE OF s`;
    if (!cur || cur.status === "CANCELLED" || cur.status === "EXPIRED") return no;
    if (cur.status === "PAST_DUE") {
      const [c]: L.StrRow<"id">[] =
        await tx`SELECT id FROM public.subscriptions WHERE organization_id = ${w.organizationId}::uuid AND status = 'ACTIVE' AND id <> ${cur.id}::uuid FOR UPDATE`;
      if (c) return no;
    }
    const al = bi(cur.plan_allowance_atoms, "al");
    const nextR = O.computeNextResetIso(ev.periodStart, ev.periodEnd, cur.reset_interval);
    await expRem(tx, w, cur.id, bi(cur.remaining_atoms, "rem"), `${idem}:expire`);
    await tx`UPDATE public.subscriptions SET status = 'ACTIVE', allowance_atoms = ${`${al}`}::bigint, remaining_atoms = ${`${al}`}::bigint, period_start = ${ev.periodStart}::timestamptz, period_end = ${ev.periodEnd}::timestamptz, next_allowance_reset_at = ${nextR}::timestamptz, updated_at = now() WHERE id = ${cur.id}::uuid`;
    await dlt(tx, w, idem, "SUBSCRIPTION_RESET", [al, 0n, 0n], {
      subId: cur.id,
      ref: ["subscription", cur.id],
    });
    return { val: { applied: true, subscriptionId: cur.id }, touched: [w.organizationId] };
  });
  return val;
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
      if (!L.UUID_RE.test(ev.orderId)) return { ...base, applied: false, orderId: ev.orderId };
      const [r]: { id: string; status: DB.PaymentOrderStatus }[] =
        await db`UPDATE public.payment_orders SET status = 'FAILED', external_id = COALESCE(${ev.externalId ?? null}, external_id) WHERE id = ${ev.orderId}::uuid AND provider = ${ev.provider} AND status = 'PENDING' RETURNING id, status`;
      return { ...base, applied: Boolean(r), orderId: ev.orderId, orderStatus: r?.status };
    }
    case "order.refunded":
    case "order.chargeback":
      return { ...base, ...(await O.applyWebhookOrderRefund(db, qg, ev)) };
    case "subscription.renewed":
      return { ...base, ...(await processSubRenewed(db, qg, ev)) };
    case "subscription.cancelled": {
      const sub = await findSubByExt(db, ev.externalSubscriptionId);
      const idempotencyKey = `sub_cancel:${ev.provider}:${ev.eventId}`;
      const r = await cancelOrExpireSubscription(db, qg, {
        organizationId: sub.organization_id,
        subscriptionId: sub.id,
        status: "CANCELLED",
        idempotencyKey,
      });
      return { ...base, applied: r.applied, subscriptionId: r.subscriptionId };
    }
    case "subscription.payment_failed": {
      const sub = await findSubByExt(db, ev.externalSubscriptionId);
      const { val: applied } = await L.withLockedWallets(
        db,
        qg,
        [sub.organization_id],
        async (tx, lk) => {
          const [upd]: L.StrRow<"id">[] =
            await tx`UPDATE public.subscriptions SET status = 'PAST_DUE', updated_at = now() WHERE id = ${sub.id}::uuid AND status = 'ACTIVE' RETURNING id`;
          if (!upd) return { val: false, touched: [] as string[] };
          await L.bumpWalletVersionInTx(tx, lk.get(sub.organization_id)!);
          return { val: true, touched: [sub.organization_id] };
        },
      );
      return { ...base, applied, subscriptionId: sub.id };
    }
  }
}

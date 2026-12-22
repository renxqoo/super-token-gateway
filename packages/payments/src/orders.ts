import type { QuotaGuard } from "@gateway/billing";
import type * as C from "@gateway/contracts";
import type * as DB from "@gateway/db";
import { fastUuidV7 } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { assertSafeUrl } from "./adapters/http.ts";
import { fiatCentsToCreditAtomsWithFx } from "./currency.ts";
import * as L from "./db-locks.ts";
import * as P from "./types.ts";
import { failPayment as fail } from "./types.ts";

export type OrderRow = C.PaymentOrderView;
export type PlanRow = Omit<C.PlanView, "created_at">;
type OrgR = {
  id: string;
  settlement_currency: SettlementCurrency;
  disabled: boolean;
  wallet_currency: SettlementCurrency;
};
type RefRow = Omit<C.PaymentRefundView, "provider" | "created_at">;
type RefSt = "PENDING" | "SUCCEEDED";
type SubLock = L.StrRow<"id" | "allowance_atoms" | "remaining_atoms"> & {
  status: DB.SubscriptionStatus;
};
type RefRw = L.StrRow<
  "id" | "referrer_org_id" | "reward_atoms" | "clawed_back_atoms" | "wallet_grant_id"
>;
type GrR = L.StrRow<"id" | "remaining_atoms">;
type Undo = {
  rid: string;
  o: OrderRow;
  fiat: number;
  k: DB.PaymentRefundKind;
  ik: string;
  c: bigint;
  b: bigint;
  bc: [string, bigint][];
  rcs: [string, string, string, bigint][];
  sub?: [string, DB.SubscriptionStatus, bigint] | undefined;
};
type ExecOpts = P.PR<"oid" | "eoid", string | undefined> & {
  prov?: DB.PaymentProvider | undefined;
  fiat: number;
  cur?: DB.FiatCurrency | undefined;
  kind: DB.PaymentRefundKind;
  ik: string;
  res: boolean;
  wh: boolean;
  adapter?: P.PaymentAdapter | undefined;
};
type UrlP = P.PR<"returnUrl" | "cancelUrl" | "notifyUrl", string>;

export const ORDER_SELECT_ISO = `id, organization_id, kind, plan_id, provider, external_id, fiat_currency, fiat_amount_cents, credit_currency, credit_atoms::text, bonus_atoms::text, fx_rate_version_id, fx_rate_snapshot, refunded_fiat_cents, refunded_credit_atoms::text, status, checkout_url, to_char(paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS paid_at, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`;
const REF_COLS = `id, payment_order_id, external_refund_id, kind, fiat_cents, credit_atoms::text, bonus_clawback_atoms::text, status`;
const PROBE_SQL = `SELECT o.id, o.organization_id, array_agg(DISTINCT r.referrer_org_id) FILTER (WHERE r.referrer_org_id IS NOT NULL) AS refs FROM public.payment_orders o LEFT JOIN public.referral_rewards r ON r.trigger_id = o.id::text AND r.trigger_type IN ('FIRST_TOPUP', 'TOPUP')`;
const [bi, dlt] = [L.toBigInt, L.applyWalletDeltaInTx];

export function addCalendarPeriodIso(startIso: string, cycle: DB.PlanBillingCycle): string {
  const d = new Date(startIso);
  const y = d.getUTCFullYear() + (cycle === "YEARLY" ? 1 : 0);
  const m = d.getUTCMonth() + (cycle === "MONTHLY" ? 1 : 0);
  d.setUTCFullYear(y, m, Math.min(d.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate()));
  return d.toISOString();
}

export function computeNextResetIso(s: string, end: string, interval: DB.PlanResetInterval) {
  if (interval !== "DAILY") return end;
  const p1 = new Date(Date.parse(s) + 86_400_000).toISOString();
  return p1 < end ? p1 : end;
}

export function computeProportionalCreditAtoms(
  o: Pick<
    OrderRow,
    "kind" | "fiat_amount_cents" | "refunded_fiat_cents" | "credit_atoms" | "refunded_credit_atoms"
  >,
  fiatCents: number,
): bigint {
  if (o.kind === "SUBSCRIPTION") return 0n;
  const [tot, remF] = [bi(o.credit_atoms, "ca"), o.fiat_amount_cents - o.refunded_fiat_cents];
  const remC = tot - bi(o.refunded_credit_atoms, "rc");
  if (remF <= 0 || remC <= 0n) return 0n;
  return fiatCents >= remF
    ? remC
    : L.minBig((tot * BigInt(fiatCents)) / BigInt(o.fiat_amount_cents), remC);
}

function validateCheckoutUrls(i: UrlP): void {
  for (const u of [i.returnUrl, i.cancelUrl, i.notifyUrl]) if (u) assertSafeUrl(u);
}

async function loadLockedActiveOrgInTx(tx: SQL, orgId: string): Promise<OrgR> {
  const locked = await L.lockWalletsAscInTx(tx, [orgId]).catch((err: unknown) => {
    if (err instanceof P.PaymentError && err.code === "WALLET_NOT_FOUND") return null;
    throw err;
  });
  if (!locked) fail("ORGANIZATION_NOT_FOUND", "Organization not found", 404);
  const w = locked.get(orgId)!;
  const [org]: OrgR[] =
    await tx`SELECT o.id, o.settlement_currency, o.disabled, w.currency AS wallet_currency FROM public.organizations o JOIN public.wallets w ON w.organization_id = o.id WHERE o.id = ${orgId}::uuid`;
  if (!org) fail("ORGANIZATION_NOT_FOUND", "Organization not found", 404);
  if (org.disabled) fail("ORGANIZATION_DISABLED", "Organization is disabled", 403);
  if (org.settlement_currency !== org.wallet_currency || org.settlement_currency !== w.currency)
    fail("CURRENCY_MISMATCH", "Wallet currency mismatch", 409);
  return org;
}

async function insertPendingOrderInTx(
  tx: SQL,
  ad: P.PaymentAdapter,
  c: P.CreateCheckoutInput,
  planId: string | null,
  cur: SettlementCurrency,
  credit: bigint,
  bonus: bigint,
  fx: { fxRateVersionId: string | null; fxRateSnapshot: string | null } = {
    fxRateVersionId: null,
    fxRateSnapshot: null,
  },
) {
  await tx`INSERT INTO public.payment_orders (id, organization_id, kind, plan_id, provider, fiat_currency, fiat_amount_cents, credit_currency, credit_atoms, bonus_atoms, fx_rate_version_id, fx_rate_snapshot, status) VALUES (${c.orderId}::uuid, ${c.organizationId}::uuid, ${c.kind}, ${planId}::uuid, ${ad.provider}, ${c.fiatCurrency}, ${c.fiatAmountCents}, ${cur}, ${`${credit}`}::bigint, ${`${bonus}`}::bigint, ${fx.fxRateVersionId}::uuid, ${fx.fxRateSnapshot}, 'PENDING')`;
}

async function finalizeCheckout(db: SQL, ad: P.PaymentAdapter, c: P.CreateCheckoutInput) {
  try {
    const out = await ad.createCheckout(c);
    assertSafeUrl(out.checkoutUrl, true);
    const q = `UPDATE public.payment_orders SET external_id = $1, checkout_url = $2 WHERE id = $3::uuid RETURNING ${ORDER_SELECT_ISO}`;
    const [row]: OrderRow[] = await db.unsafe(q, [out.externalId, out.checkoutUrl, c.orderId]);
    return { order: { ...row! }, checkoutUrl: out.checkoutUrl };
  } catch (e) {
    await db`UPDATE public.payment_orders SET status = 'FAILED' WHERE id = ${c.orderId}::uuid AND status = 'PENDING'`.catch(
      () => undefined,
    );
    throw e;
  }
}

export type CreateTopupOrderParams = UrlP & {
  organizationId: string;
  fiatCurrency: DB.FiatCurrency;
  fiatAmountCents: number;
  bonusAtoms?: bigint | undefined;
  description?: string | undefined;
};

export async function createTopupOrder(db: SQL, ad: P.PaymentAdapter, i: CreateTopupOrderParams) {
  if (!Number.isSafeInteger(i.fiatAmountCents) || i.fiatAmountCents <= 0)
    fail("INVALID_AMOUNT", "Invalid fiatAmountCents");
  const bonus = i.bonusAtoms ?? 0n;
  if (bonus < 0n) fail("INVALID_AMOUNT", "bonusAtoms must be nonnegative");
  L.assertLuaSafe(bonus, "bonusAtoms");
  validateCheckoutUrls(i);
  const c = await db.begin("isolation level read committed", async (tx) => {
    const org = await loadLockedActiveOrgInTx(tx, i.organizationId);
    const {
      creditAtoms: credit,
      fxRateVersionId,
      fxRateSnapshot,
    } = await fiatCentsToCreditAtomsWithFx(tx, {
      fiatCurrency: i.fiatCurrency,
      fiatAmountCents: i.fiatAmountCents,
      creditCurrency: org.settlement_currency,
    });
    if (credit <= 0n) fail("INVALID_AMOUNT", "Computed credit_atoms must be positive");
    L.assertLuaSafe(credit, "creditAtoms");
    const checkout: P.CreateCheckoutInput = {
      ...i,
      orderId: crypto.randomUUID(),
      kind: "TOPUP",
      description: i.description ?? `Wallet Top-up (${org.settlement_currency})`,
    };
    await insertPendingOrderInTx(tx, ad, checkout, null, org.settlement_currency, credit, bonus, {
      fxRateVersionId,
      fxRateSnapshot,
    });
    return checkout;
  });
  return finalizeCheckout(db, ad, c);
}

export type CreateSubscriptionOrderParams = UrlP & P.R<"organizationId" | "planId", string>;

export async function createSubscriptionOrder(
  db: SQL,
  ad: P.PaymentAdapter,
  i: CreateSubscriptionOrderParams,
) {
  validateCheckoutUrls(i);
  const c = await db.begin("isolation level read committed", async (tx) => {
    const org = await loadLockedActiveOrgInTx(tx, i.organizationId);
    const [pl]: PlanRow[] =
      await tx`SELECT id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency, allowance_atoms::text, reset_interval, stripe_price_id, enabled FROM public.plans WHERE id = ${i.planId}::uuid`;
    if (!pl) fail("PLAN_NOT_FOUND", "Plan not found", 404);
    if (!pl.enabled) fail("PLAN_DISABLED", "Plan is disabled", 409);
    if (pl.currency !== org.settlement_currency)
      fail("CURRENCY_MISMATCH", "Plan currency mismatch", 409);
    if (pl.price_fiat_cents <= 0) fail("INVALID_AMOUNT", "Subscription price must be positive");
    L.assertLuaSafe(bi(pl.allowance_atoms, "al"), "allowance_atoms");
    const plan = {
      id: pl.id,
      code: pl.code,
      name: pl.name,
      billingCycle: pl.billing_cycle,
      stripePriceId: pl.stripe_price_id,
    };
    const checkout: P.CreateCheckoutInput = {
      ...i,
      orderId: crypto.randomUUID(),
      kind: "SUBSCRIPTION",
      fiatCurrency: pl.price_fiat_currency,
      fiatAmountCents: pl.price_fiat_cents,
      description: `Subscription: ${pl.name}`,
      plan,
    };
    await insertPendingOrderInTx(tx, ad, checkout, pl.id, pl.currency, 0n, 0n);
    return checkout;
  });
  return finalizeCheckout(db, ad, c);
}

const voidInv = async (tx: SQL, oid: string, st: DB.PaymentOrderStatus) => {
  if (st !== "REFUNDED" && st !== "CHARGEBACK") return false;
  const rows: L.StrRow<"id">[] =
    await tx`UPDATE public.invoices SET status = 'VOID' WHERE payment_order_id = ${oid}::uuid AND status = 'ISSUED' RETURNING id`;
  return rows.length > 0;
};
const adjGrant = (tx: SQL, id: string, d: bigint) =>
  tx`UPDATE public.wallet_grants SET remaining_atoms = remaining_atoms + ${`${d}`}::bigint WHERE id = ${id}::uuid`;
const isLiveGrant = async (tx: SQL, id: string) => {
  const [g]: { expired_at: unknown; expired: boolean }[] =
    await tx`SELECT id, expired_at, (expires_at IS NOT NULL AND expires_at <= now()) AS expired FROM public.wallet_grants WHERE id = ${id}::uuid FOR UPDATE`;
  return Boolean(g && g.expired_at === null && !g.expired);
};

async function adjRefClaw(
  tx: SQL,
  w: L.LockedWallet,
  rrId: string,
  gid: string,
  idem: string,
  d: bigint,
) {
  await adjGrant(tx, gid, d);
  await tx`UPDATE public.referral_rewards SET clawed_back_atoms = clawed_back_atoms - ${`${d}`}::bigint WHERE id = ${rrId}::uuid`;
  const o: L.DeltaOpt = { gb: L.gb1(gid, d), ref: ["referral_reward", rrId] };
  await dlt(tx, w, idem, "REFERRAL_CLAWBACK", [0n, d, 0n], o);
}

async function executeOrderRefund(db: SQL, qg: QuotaGuard | null, o: ExecOpts) {
  if (!Number.isSafeInteger(o.fiat) || o.fiat <= 0) fail("INVALID_AMOUNT", "Invalid fiatCents");
  type Probe = { id: string; organization_id: string; refs: string[] | null };
  let probe: Probe | undefined;
  if (o.oid && L.UUID_RE.test(o.oid))
    [probe] = await db.unsafe<Probe[]>(`${PROBE_SQL} WHERE o.id = $1::uuid GROUP BY o.id`, [o.oid]);
  if (!probe && o.eoid && o.prov) {
    const q = `${PROBE_SQL} WHERE o.provider = $1 AND o.external_id = $2 GROUP BY o.id`;
    [probe] = await db.unsafe<Probe[]>(q, [o.prov, o.eoid]);
  }
  if (!probe) fail("ORDER_NOT_FOUND", "Payment order not found", 404);
  const initIds = [probe.organization_id, ...(probe.refs ?? [])];
  const { val } = await L.withLockedWallets(db, qg, initIds, async (tx, locked) => {
    const uq = <T>(s: string, a: unknown[]) => tx.unsafe<T[]>(s, a);
    const [order] = await uq<OrderRow>(
      `SELECT ${ORDER_SELECT_ISO} FROM public.payment_orders WHERE id = $1::uuid FOR UPDATE`,
      [probe.id],
    );
    if (!order) fail("ORDER_NOT_FOUND", "Payment order not found", 404);
    if (o.prov && order.provider !== o.prov) fail("PROVIDER_MISMATCH", "Provider mismatch", 409);
    if (o.cur && order.fiat_currency !== o.cur) fail("CURRENCY_MISMATCH", "Currency mismatch", 409);
    const noop = (applied: boolean, r?: RefRow, invoiceVoided = false, ext?: string) => ({
      val: {
        applied,
        refundId: r?.id ?? "",
        externalRefundId: ext ?? r?.external_refund_id ?? o.ik,
        orderId: order.id,
        orderStatus: order.status,
        refundStatus: (!applied && r?.status === "PENDING" ? "PENDING" : "SUCCEEDED") as RefSt,
        creditAtoms: r ? bi(r.credit_atoms, "c") : 0n,
        bonusClawbackAtoms: r ? bi(r.bonus_clawback_atoms, "b") : 0n,
        referralClawbackAtoms: 0n,
        invoiceVoided,
        undo: undefined as Undo | undefined,
      },
      touched: [] as string[],
    });
    const txKey = `payment_refund:${order.provider}:${o.ik}`;
    const refSel = `SELECT ${REF_COLS} FROM public.payment_refunds`;
    let [exRef] = await uq<RefRow>(
      `${refSel} WHERE provider = $1 AND external_refund_id = $2 FOR UPDATE`,
      [order.provider, o.ik],
    );
    if (!exRef && !o.wh) {
      const [exTx]: { reference_id: string | null }[] =
        await tx`SELECT reference_id FROM public.wallet_transactions WHERE idempotency_key IN (${txKey}, ${`${txKey}:sub`}) AND reference_type = 'payment_refund' LIMIT 1`;
      if (exTx?.reference_id && L.UUID_RE.test(exTx.reference_id))
        [exRef] = await uq<RefRow>(`${refSel} WHERE id = $1::uuid`, [exTx.reference_id]);
    }
    if (exRef) {
      if (exRef.payment_order_id !== order.id)
        fail("IDEMPOTENCY_KEY_CONFLICT", "Refund belongs to another order", 409);
      if (o.wh && exRef.status === "PENDING") {
        await tx`UPDATE public.payment_refunds SET status = 'SUCCEEDED' WHERE id = ${exRef.id}::uuid`;
        return noop(true, exRef, await voidInv(tx, order.id, order.status));
      }
      if (!o.wh && exRef.status === "FAILED")
        fail("REFUND_ALREADY_FAILED", "Refund already failed", 409);
      return noop(false, exRef);
    }
    const [pend] = await uq<RefRow>(
      `${refSel} WHERE payment_order_id = $1::uuid AND status = 'PENDING' LIMIT 1 FOR UPDATE`,
      [order.id],
    );
    if (pend) {
      if (o.wh && pend.kind === o.kind && pend.fiat_cents === o.fiat) {
        await tx`UPDATE public.payment_refunds SET status = 'SUCCEEDED', external_refund_id = ${o.ik} WHERE id = ${pend.id}::uuid`;
        return noop(true, pend, await voidInv(tx, order.id, order.status), o.ik);
      }
      fail("REFUND_IN_PROGRESS", "Another refund is already in progress", 409);
    }
    if (order.status !== "PAID" && order.status !== "PARTIALLY_REFUNDED")
      fail("ORDER_NOT_REFUNDABLE", "Order not refundable", 409);
    if (o.res && (!o.adapter || o.adapter.provider !== order.provider))
      fail("ADAPTER_REQUIRED", "Matching adapter required");
    if (o.res && !order.external_id) fail("MISSING_EXTERNAL_ID", "Order missing external_id", 409);
    if (order.refunded_fiat_cents + o.fiat > order.fiat_amount_cents)
      fail("REFUND_EXCEEDS_ORDER", "Refund exceeds order", 409);
    const refs: RefRw[] =
      order.kind === "TOPUP"
        ? await tx`SELECT id, referrer_org_id, reward_atoms::text, clawed_back_atoms::text, wallet_grant_id FROM public.referral_rewards WHERE trigger_id = ${order.id} AND trigger_type IN ('FIRST_TOPUP', 'TOPUP') ORDER BY referrer_org_id ASC, id ASC FOR UPDATE`
        : [];
    const missing = refs.map((r) => r.referrer_org_id).filter((id) => !locked.has(id));
    if (missing.length) throw new L.RelockRetryError(missing);
    const [w, rid, touched] = [
      locked.get(order.organization_id)!,
      fastUuidV7(),
      new Set([order.organization_id]),
    ];
    const prevC = bi(order.refunded_credit_atoms, "rc");
    let [c, b, rc, newC] = [0n, 0n, 0n, prevC];
    const [bc, rcs]: [[string, bigint][], [string, string, string, bigint][]] = [[], []];
    let subU: Undo["sub"];
    const ref: [string, string] = ["payment_refund", rid];
    if (order.kind === "TOPUP") {
      const [ordC, ordB] = [bi(order.credit_atoms, "oc"), bi(order.bonus_atoms, "ob")];
      c = computeProportionalCreditAtoms(order, o.fiat);
      if (prevC + c > ordC) fail("REFUND_EXCEEDS_ORDER", "Refund exceeds order", 409);
      if (o.kind === "REFUND" && w.cashAtoms < c)
        fail("INSUFFICIENT_CASH_FOR_REFUND", "Insufficient cash balance", 409);
      let want = L.ceilProp(ordB, c, ordC);
      const gb: DB.WalletTransactionGrantBreakdownItem[] = [];
      if (want > 0n) {
        const gs: GrR[] =
          await tx`SELECT id, remaining_atoms::text FROM public.wallet_grants WHERE organization_id = ${order.organization_id}::uuid AND source = 'TOPUP_BONUS' AND reference_id = ${order.id} AND remaining_atoms > 0 ORDER BY id ASC FOR UPDATE`;
        for (const g of gs) {
          const take = L.minBig(bi(g.remaining_atoms, "rem"), want);
          if (take <= 0n) continue;
          await adjGrant(tx, g.id, -take);
          want -= take;
          b += take;
          bc.push([g.id, take]);
          gb.push({ grant_id: g.id, delta_atoms: `${-take}` });
          if (want <= 0n) break;
        }
      }
      await dlt(tx, w, txKey, o.kind, [0n, -b, -c], { gb, ref });
      for (const rr of refs) {
        const rw = bi(rr.reward_atoms, "rw");
        const wnt = L.minBig(L.ceilProp(rw, c, ordC), rw - bi(rr.clawed_back_atoms, "cb"));
        if (wnt <= 0n) continue;
        const [rg]: GrR[] =
          await tx`SELECT id, remaining_atoms::text FROM public.wallet_grants WHERE id = ${rr.wallet_grant_id}::uuid FOR UPDATE`;
        const act = rg ? L.minBig(bi(rg.remaining_atoms, "rem"), wnt) : 0n;
        if (!rg || act <= 0n) continue;
        const rW = locked.get(rr.referrer_org_id)!;
        await adjRefClaw(tx, rW, rr.id, rg.id, `${txKey}:ref:${rr.id}`, -act);
        rc += act;
        rcs.push([rr.id, rr.referrer_org_id, rg.id, act]);
        touched.add(rr.referrer_org_id);
      }
      newC = prevC + c;
    } else {
      const [sub]: SubLock[] = order.plan_id
        ? await tx`SELECT id, status, allowance_atoms::text, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ${order.organization_id}::uuid AND plan_id = ${order.plan_id}::uuid AND status IN ('ACTIVE', 'PAST_DUE') ORDER BY (status = 'ACTIVE') DESC, updated_at DESC LIMIT 1 FOR UPDATE`
        : [];
      const prior = sub ? bi(sub.remaining_atoms, "rem") : 0n;
      const used = sub ? bi(sub.allowance_atoms, "al") - prior : 0n;
      if (o.kind === "REFUND" && w.cashAtoms < used)
        fail("INSUFFICIENT_CASH_FOR_REFUND", "Insufficient cash balance", 409);
      if (sub) {
        subU = [sub.id, sub.status, prior];
        await tx`UPDATE public.subscriptions SET status = 'CANCELLED', remaining_atoms = 0, updated_at = now() WHERE id = ${sub.id}::uuid`;
        const so: L.DeltaOpt = { subId: sub.id, ref, skipWallet: used > 0n };
        if (prior > 0n)
          await dlt(tx, w, `${txKey}:sub`, "SUBSCRIPTION_EXPIRE", [-prior, 0n, 0n], so);
      }
      if (used > 0n || prior === 0n) await dlt(tx, w, txKey, o.kind, [0n, 0n, -used], { ref });
      c = used;
    }
    const newF = order.refunded_fiat_cents + o.fiat;
    const full =
      newF === order.fiat_amount_cents &&
      (order.kind === "SUBSCRIPTION" || newC === bi(order.credit_atoms, "oc"));
    const orderStatus: DB.PaymentOrderStatus =
      o.kind === "CHARGEBACK" ? "CHARGEBACK" : full ? "REFUNDED" : "PARTIALLY_REFUNDED";
    await tx`UPDATE public.payment_orders SET refunded_fiat_cents = ${newF}, refunded_credit_atoms = ${`${newC}`}::bigint, status = ${orderStatus} WHERE id = ${order.id}::uuid`;
    const rSt: RefSt = o.res ? "PENDING" : "SUCCEEDED";
    await tx`INSERT INTO public.payment_refunds (id, payment_order_id, provider, external_refund_id, kind, fiat_cents, credit_atoms, bonus_clawback_atoms, status) VALUES (${rid}::uuid, ${order.id}::uuid, ${order.provider}, ${o.ik}, ${o.kind}, ${o.fiat}, ${`${c}`}::bigint, ${`${b}`}::bigint, ${rSt})`;
    const invoiceVoided = o.res ? false : await voidInv(tx, order.id, orderStatus);
    const undo: Undo | undefined = o.res
      ? { rid, o: order, fiat: o.fiat, k: o.kind, ik: o.ik, c, b, bc, rcs, sub: subU }
      : undefined;
    return {
      val: {
        applied: true,
        refundId: rid,
        externalRefundId: o.ik,
        orderId: order.id,
        orderStatus,
        refundStatus: rSt,
        creditAtoms: c,
        bonusClawbackAtoms: b,
        referralClawbackAtoms: rc,
        invoiceVoided,
        undo,
      },
      touched: [...touched],
    };
  });
  return val;
}

async function compensateFailedRefund(db: SQL, qg: QuotaGuard | null, u: Undo) {
  const ids = [u.o.organization_id, ...u.rcs.map((x) => x[1])];
  await L.withLockedWallets(db, qg, ids, async (tx, locked) => {
    const [cur]: { status: DB.PaymentRefundStatus }[] =
      await tx`SELECT status FROM public.payment_refunds WHERE id = ${u.rid}::uuid FOR UPDATE`;
    if (!cur || cur.status !== "PENDING") return { val: undefined, touched: [] as string[] };
    await tx`UPDATE public.payment_refunds SET status = 'FAILED' WHERE id = ${u.rid}::uuid`;
    await tx`UPDATE public.payment_orders SET refunded_fiat_cents = ${u.o.refunded_fiat_cents}, refunded_credit_atoms = ${u.o.refunded_credit_atoms}::bigint, status = ${u.o.status} WHERE id = ${u.o.id}::uuid`;
    const w = locked.get(u.o.organization_id)!;
    const [txKey, touched] = [
      `payment_refund:${u.o.provider}:${u.ik}`,
      new Set([u.o.organization_id]),
    ];
    const ref: [string, string] = ["payment_refund_revert", u.rid];
    if (u.o.kind === "TOPUP") {
      let restoredB = 0n;
      const gb: DB.WalletTransactionGrantBreakdownItem[] = [];
      for (const [gid, a] of u.bc) {
        if (!(await isLiveGrant(tx, gid))) continue;
        await adjGrant(tx, gid, a);
        restoredB += a;
        gb.push({ grant_id: gid, delta_atoms: `${a}` });
      }
      await dlt(tx, w, `${txKey}:revert`, u.k, [0n, restoredB, u.c], { gb, ref });
      for (const [rrId, orgId, gid, a] of u.rcs) {
        if (!(await isLiveGrant(tx, gid))) continue;
        await adjRefClaw(tx, locked.get(orgId)!, rrId, gid, `${txKey}:ref:${rrId}:revert`, a);
        touched.add(orgId);
      }
    } else {
      let restored = false;
      if (u.sub) {
        const [sid, prev, prior] = u.sub;
        const [other]: L.StrRow<"id">[] =
          prev === "ACTIVE"
            ? await tx`SELECT id FROM public.subscriptions WHERE organization_id = ${u.o.organization_id}::uuid AND status = 'ACTIVE' AND id <> ${sid}::uuid FOR UPDATE`
            : [];
        if (!other) {
          await tx`UPDATE public.subscriptions SET status = ${prev}, remaining_atoms = ${`${prior}`}::bigint, updated_at = now() WHERE id = ${sid}::uuid`;
          if (prior > 0n) {
            restored = true;
            const so: L.DeltaOpt = { subId: sid, ref, skipWallet: u.c > 0n };
            await dlt(tx, w, `${txKey}:sub_revert`, "SUBSCRIPTION_RESET", [prior, 0n, 0n], so);
          }
        }
      }
      if (u.c > 0n) await dlt(tx, w, `${txKey}:revert`, u.k, [0n, 0n, u.c], { ref });
      else if (!restored) await L.bumpWalletVersionInTx(tx, w);
    }
    return { val: undefined, touched: [...touched] };
  });
}

export type InitiateOrderRefundParams = P.R<"paymentOrderId" | "reason", string> &
  P.PR<"idempotencyKey" | "externalRefundId" | "refundRequestId", string> & {
    fiatCents: number;
    kind: DB.PaymentRefundKind;
    adapter?: P.PaymentAdapter | undefined;
  };

export async function initiateOrderRefund(
  db: SQL,
  qg: QuotaGuard | null,
  i: InitiateOrderRefundParams,
) {
  const rawIk = i.idempotencyKey ?? i.refundRequestId ?? i.externalRefundId;
  const ik = (rawIk ?? crypto.randomUUID()).trim();
  if (!ik) fail("INVALID_ARGUMENT", "idempotencyKey must be non-empty");
  const needsPsp = !i.externalRefundId;
  const { undo, ...res } = await executeOrderRefund(db, qg, {
    oid: i.paymentOrderId,
    fiat: i.fiatCents,
    kind: i.kind,
    ik,
    res: needsPsp,
    wh: false,
    adapter: i.adapter,
  });
  if (!res.applied || !needsPsp || !undo) return res;
  let ext: P.RefundCheckoutResult;
  try {
    ext = await i.adapter!.refund({
      orderId: undo.o.id,
      externalOrderId: undo.o.external_id!,
      refundRequestId: ik,
      fiatCurrency: undo.o.fiat_currency,
      fiatCents: undo.fiat,
      totalFiatCents: undo.o.fiat_amount_cents,
      reason: i.reason,
    });
  } catch (err) {
    await compensateFailedRefund(db, qg, undo);
    throw err;
  }
  const st: RefSt = ext.status === "SUCCEEDED" ? "SUCCEEDED" : "PENDING";
  const post = await db.begin("isolation level read committed", async (tx) => {
    const [u]: { status: RefSt }[] =
      await tx`UPDATE public.payment_refunds SET status = ${st}, external_refund_id = COALESCE(${ext.externalRefundId}, external_refund_id) WHERE id = ${res.refundId}::uuid AND status = 'PENDING' RETURNING status`;
    const refundStatus = u?.status ?? "SUCCEEDED";
    return {
      refundStatus,
      invoiceVoided:
        refundStatus === "SUCCEEDED" ? await voidInv(tx, res.orderId, res.orderStatus) : false,
    };
  });
  return { ...res, externalRefundId: ext.externalRefundId || ik, ...post };
}

export async function applyWebhookOrderRefund(
  db: SQL,
  qg: QuotaGuard | null,
  ev: Extract<P.VerifiedWebhookEvent, { type: "order.refunded" | "order.chargeback" }>,
) {
  const kind = ev.type === "order.chargeback" ? "CHARGEBACK" : "REFUND";
  const items =
    ev.type === "order.refunded" && ev.refundItems?.length
      ? ev.refundItems
      : [{ externalRefundId: ev.externalRefundId, fiatCents: ev.fiatCents }];
  const run = (it: { externalRefundId: string; fiatCents: number }) =>
    executeOrderRefund(db, qg, {
      oid: ev.orderId,
      eoid: ev.externalOrderId,
      prov: ev.provider,
      fiat: it.fiatCents,
      cur: ev.fiatCurrency,
      kind,
      ik: it.externalRefundId,
      res: false,
      wh: true,
    });
  let last = await run(items[0]!);
  let [applied, refundId] = [last.applied, last.refundId || undefined];
  for (const it of items.slice(1)) {
    last = await run(it);
    if (last.applied) [applied, refundId] = [true, last.refundId || undefined];
  }
  return { applied, orderId: last.orderId, orderStatus: last.orderStatus, refundId };
}

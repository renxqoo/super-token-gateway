import {
  NIL_UUID,
  type PaymentOrderStatus,
  type PaymentProvider,
  type SubscriptionStatus,
  type WalletGrantSource,
  type WalletTransactionGrantBreakdownItem,
  type WalletTransactionKind,
  fastUuidV7,
} from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { readOrgBalanceInTx, readOrgBalancesInTx } from "./hydration.ts";
import * as B from "./types.ts";

export type LockedWallet = {
  organizationId: string;
  currency: SettlementCurrency;
  cashAtoms: bigint;
  balanceVersion: bigint;
  frozenDebt: boolean;
};
type ExTxR = B.StrRow<"id" | "organization_id" | "cash_delta_atoms" | "grant_delta_atoms"> & {
  grant_breakdown: WalletTransactionGrantBreakdownItem[] | string;
  subscription_id: string | null;
};
type WalR = B.StrRow<"organization_id" | "cash_atoms" | "balance_version"> & {
  currency: SettlementCurrency;
  frozen_debt: boolean;
};
type ChargeR = B.StrRow<
  | "id"
  | "organization_id"
  | "model_id"
  | "customer_cost_atoms"
  | "cash_deducted_atoms"
  | "refunded_atoms"
  | "day"
  | "created_at_iso"
> & {
  api_key_id: string | null;
  channel_id: string | null;
  member_user_id: string | null;
  customer_currency: SettlementCurrency;
};
type MemberAllocSyncR = B.StrRow<
  | "organization_id"
  | "user_id"
  | "allocated_atoms"
  | "spent_atoms"
  | "allocation_version"
  | "expires_at_ms"
> & {
  currency: SettlementCurrency;
};
type OrderR = B.StrRow<
  "id" | "organization_id" | "credit_atoms" | "bonus_atoms" | "refunded_credit_atoms"
> & {
  provider: PaymentProvider;
  fiat_amount_cents: number;
  refunded_fiat_cents: number;
  credit_currency: SettlementCurrency;
  status: PaymentOrderStatus;
};
type RefR = B.StrRow<
  "id" | "referrer_org_id" | "reward_atoms" | "clawed_back_atoms" | "wallet_grant_id"
>;
type GrR = B.StrRow<"id" | "remaining_atoms">;
type DeltaOpts = {
  gb?: WalletTransactionGrantBreakdownItem[];
  subId?: string | null;
  ref?: [string, string | null];
  skipWallet?: boolean;
};
class RelockRetryError extends Error {
  constructor(public readonly additionalOrgIds: readonly string[]) {
    super("Relock");
  }
}

function fail(c: string, m: string, s = 409): never {
  throw new B.BillingError(c, m, s);
}
const firstGrant = (ex: ExTxR) =>
  (typeof ex.grant_breakdown === "string"
    ? (JSON.parse(ex.grant_breakdown) as WalletTransactionGrantBreakdownItem[])
    : ex.grant_breakdown)[0]?.grant_id ?? null;
const gb1 = (id: string, a: bigint): WalletTransactionGrantBreakdownItem[] => [
  { grant_id: id, delta_atoms: `${a}` },
];
const ceilProp = (t: bigint, p: bigint, w: bigint): bigint =>
  t <= 0n || p <= 0n ? 0n : w <= 0n || p >= w ? t : (t * p + w - 1n) / w;
const assertPos = (a: bigint, f: string) => {
  if (a <= 0n) fail("INVALID_ARGUMENT", `${f} must be positive`, 400);
  B.assertLuaSafeAtoms(a, f);
};
const syncSnaps = async (
  qg: B.QuotaGuard | null | undefined,
  snaps: readonly B.HydratedOrgBalance[],
) => {
  if (qg && snaps.length) await Promise.all(snaps.map((s) => qg.syncBalance(s)));
};
const clawGrant = async (tx: SQL, g: GrR | undefined, cap: bigint) => {
  if (!g || cap <= 0n) return 0n;
  const take = B.minBig(B.toBigInt(g.remaining_atoms, "rem"), cap);
  if (take > 0n)
    await tx`UPDATE public.wallet_grants SET remaining_atoms = remaining_atoms - ${`${take}`}::bigint WHERE id = ${g.id}::uuid`;
  return take;
};

export async function lockWalletsAsc(tx: SQL, orgIds: readonly string[]) {
  const sorted = [...new Set(orgIds)].sort(B.cmpAsc);
  const map = new Map<string, LockedWallet>();
  if (!sorted.length) return map;
  const rows: WalR[] =
    await tx`SELECT organization_id, currency, cash_atoms::text, balance_version::text, frozen_debt FROM public.wallets WHERE organization_id = ANY(${tx.array(sorted, "UUID")}) ORDER BY organization_id ASC FOR UPDATE`;
  for (const r of rows)
    map.set(r.organization_id, {
      organizationId: r.organization_id,
      currency: r.currency,
      cashAtoms: B.toBigInt(r.cash_atoms, "c"),
      balanceVersion: B.toBigInt(r.balance_version, "v"),
      frozenDebt: r.frozen_debt,
    });
  for (const id of sorted) if (!map.has(id)) fail("WALLET_NOT_FOUND", `Wallet missing: ${id}`, 404);
  return map;
}

async function createGrant(
  tx: SQL,
  w: LockedWallet,
  src: WalletGrantSource,
  amt: bigint,
  exp?: string | null,
  refId?: string | null,
) {
  const rows: B.StrRow<"id">[] =
    await tx`INSERT INTO public.wallet_grants (organization_id, currency, source, initial_atoms, remaining_atoms, expires_at, reference_id) VALUES (${w.organizationId}::uuid, ${w.currency}, ${src}, ${`${amt}`}::bigint, ${`${amt}`}::bigint, ${exp ?? null}::timestamptz, ${refId ?? null}) RETURNING id`;
  return rows[0]!.id;
}

async function applyDelta(
  tx: SQL,
  w: LockedWallet,
  idem: string,
  kind: WalletTransactionKind,
  [sub, grant, cash]: [bigint, bigint, bigint],
  o: DeltaOpts = {},
) {
  w.balanceVersion += 1n;
  w.cashAtoms += cash;
  if (!o.skipWallet)
    await tx`UPDATE public.wallets SET cash_atoms = cash_atoms + ${`${cash}`}::bigint, balance_version = ${`${w.balanceVersion}`}::bigint, updated_at = now() WHERE organization_id = ${w.organizationId}::uuid`;
  const id = fastUuidV7();
  await tx`INSERT INTO public.wallet_transactions (id, organization_id, idempotency_key, kind, currency, sub_delta_atoms, grant_delta_atoms, cash_delta_atoms, grant_breakdown, subscription_id, reference_type, reference_id, balance_version) VALUES (${id}::uuid, ${w.organizationId}::uuid, ${idem}, ${kind}, ${w.currency}, ${`${sub}`}::bigint, ${`${grant}`}::bigint, ${`${cash}`}::bigint, ${tx.json(o.gb ?? [])}, ${o.subId ?? null}::uuid, ${o.ref?.[0] ?? null}, ${o.ref?.[1] ?? null}, ${`${w.balanceVersion}`}::bigint)`;
  return id;
}

async function writeAudit(
  tx: SQL,
  ctx: { actorUserId?: string | null | undefined; ip?: string | null | undefined },
  action: string,
  tgt: [string, string],
  payload: Record<string, string>,
) {
  const id = fastUuidV7();
  await tx`INSERT INTO public.admin_audit_logs (id, actor_user_id, action, target_type, target_id, payload, ip) VALUES (${id}::uuid, ${ctx.actorUserId ?? null}::uuid, ${action}, ${tgt[0]}, ${tgt[1]}, ${tx.json(payload)}, ${ctx.ip ?? null})`;
  return id;
}

async function runOrgMut<T extends Record<string, unknown>>(
  db: SQL,
  qg: B.QuotaGuard | null,
  key: { organizationId: string; idempotencyKey: string },
  fn: (tx: SQL, w: LockedWallet, ex?: ExTxR) => Promise<T & { applied?: boolean }>,
): Promise<Omit<T, "applied"> & { applied: boolean; snapshot: B.HydratedOrgBalance }> {
  const res = await db.begin("isolation level read committed", async (tx) => {
    const w = (await lockWalletsAsc(tx, [key.organizationId])).get(key.organizationId)!;
    const [ex]: ExTxR[] =
      await tx`SELECT id, organization_id, cash_delta_atoms::text, grant_delta_atoms::text, grant_breakdown, subscription_id FROM public.wallet_transactions WHERE idempotency_key = ${key.idempotencyKey} AND kind <> 'USAGE_BATCH'`;
    if (ex && ex.organization_id !== key.organizationId) {
      fail("IDEMPOTENCY_KEY_CONFLICT", "Idempotency key belongs to another organization", 409);
    }
    const out = await fn(tx, w, ex);
    const applied = out.applied ?? !ex;
    return { ...out, applied, snapshot: await readOrgBalanceInTx(tx, key.organizationId) };
  });
  await syncSnaps(qg, [res.snapshot]);
  return res;
}

export function creditTopup(db: SQL, qg: B.QuotaGuard | null, i: B.CreditTopupInput) {
  const bonus = i.bonusAtoms ?? 0n;
  assertPos(i.cashAtoms, "cashAtoms");
  B.assertNonNegAtoms(bonus, "bonusAtoms");
  return runOrgMut(db, qg, i, async (tx, w, ex) => {
    if (ex) return { transactionId: ex.id, bonusGrantId: firstGrant(ex) };
    const bonusGrantId =
      bonus > 0n
        ? await createGrant(tx, w, "TOPUP_BONUS", bonus, i.bonusExpiresAt, i.referenceId)
        : null;
    const ref: [string, string | null] = [i.referenceType ?? "topup", i.referenceId ?? null];
    const gb = bonusGrantId ? gb1(bonusGrantId, bonus) : [];
    const transactionId = await applyDelta(
      tx,
      w,
      i.idempotencyKey,
      "TOPUP",
      [0n, bonus, i.cashAtoms],
      { gb, ref },
    );
    return { transactionId, bonusGrantId };
  });
}

export function grantCredit(db: SQL, qg: B.QuotaGuard | null, i: B.GrantCreditInput) {
  assertPos(i.amountAtoms, "amountAtoms");
  const kind =
    i.txKind ??
    (i.source === "REDEEM_CODE"
      ? "REDEEM"
      : i.source === "REFERRAL_REWARD"
        ? "REFERRAL_REWARD"
        : "GRANT_CREDIT");
  return runOrgMut(db, qg, i, async (tx, w, ex) => {
    if (ex) return { transactionId: ex.id, grantId: firstGrant(ex) };
    const grantId = await createGrant(tx, w, i.source, i.amountAtoms, i.expiresAt, i.referenceId);
    const ref: [string, string | null] = [
      i.referenceType ?? i.source.toLowerCase(),
      i.referenceId ?? null,
    ];
    const transactionId = await applyDelta(tx, w, i.idempotencyKey, kind, [0n, i.amountAtoms, 0n], {
      gb: gb1(grantId, i.amountAtoms),
      ref,
    });
    return { transactionId, grantId };
  });
}

export async function expireDueGrants(db: SQL, qg: B.QuotaGuard | null, nowMs = Date.now()) {
  const cutoff = new Date(nowMs).toISOString();
  type DueR = B.StrRow<"id" | "organization_id" | "remaining_atoms">;
  const orgRows: B.StrRow<"organization_id">[] =
    await db`SELECT DISTINCT organization_id FROM public.wallet_grants WHERE remaining_atoms > 0 AND expires_at IS NOT NULL AND expires_at <= ${cutoff}::timestamptz ORDER BY organization_id ASC`;
  let [expiredGrantCount, orgsAffected, expiredAtomsTotal] = [0, 0, 0n];
  for (let off = 0; off < orgRows.length; off += 64) {
    const ids = orgRows.slice(off, off + 64).map((r) => r.organization_id);
    const snaps = await db.begin("isolation level read committed", async (tx) => {
      const wallets = await lockWalletsAsc(tx, ids);
      const due: DueR[] =
        await tx`SELECT id, organization_id, remaining_atoms::text FROM public.wallet_grants WHERE organization_id = ANY(${tx.array(ids, "UUID")}) AND remaining_atoms > 0 AND expires_at IS NOT NULL AND expires_at <= ${cutoff}::timestamptz ORDER BY organization_id ASC, id ASC FOR UPDATE`;
      if (!due.length) return [] as B.HydratedOrgBalance[];
      const dIds = due.map((g) => g.id);
      await tx`UPDATE public.wallet_grants SET remaining_atoms = 0, expired_at = ${cutoff}::timestamptz WHERE id = ANY(${tx.array(dIds, "UUID")})`;
      const byOrg = new Map<string, { id: string; rem: bigint }[]>();
      for (const g of due) {
        const l = byOrg.get(g.organization_id) ?? [];
        l.push({ id: g.id, rem: B.toBigInt(g.remaining_atoms, "rem") });
        byOrg.set(g.organization_id, l);
      }
      for (const [orgId, list] of byOrg) {
        const expAtoms = list.reduce((s, g) => s + g.rem, 0n);
        const gb = list.map((g) => ({ grant_id: g.id, delta_atoms: `${-g.rem}` }));
        const key = `grant_expire:${orgId}:${B.sha256Hex(list.map((g) => g.id).join(","))}`;
        await applyDelta(tx, wallets.get(orgId)!, key, "GRANT_EXPIRE", [0n, -expAtoms, 0n], {
          gb,
          ref: ["grant_expire", list[0]!.id],
        });
        expiredGrantCount += list.length;
        expiredAtomsTotal += expAtoms;
        orgsAffected += 1;
      }
      return readOrgBalancesInTx(tx, [...byOrg.keys()], nowMs);
    });
    await syncSnaps(qg, snaps);
  }
  return { expiredGrantCount, expiredAtomsTotal, orgsAffected };
}

export function activateOrResetSubscription(
  db: SQL,
  qg: B.QuotaGuard | null,
  i: B.ActivateOrResetSubscriptionInput,
) {
  const guarded = i.mode === "RESET" && Boolean(i.expectedSubscriptionId || i.expectedResetAt);
  if (!guarded) assertPos(i.allowanceAtoms, "allowanceAtoms");
  return runOrgMut(db, qg, i, async (tx, w, ex) => {
    if (ex)
      return { subscriptionId: ex.subscription_id ?? "", transactionId: ex.id, expiredAtoms: 0n };
    type SubR = B.StrRow<"id" | "plan_id" | "allowance_atoms" | "remaining_atoms">;
    const checkPlan = async () => {
      const [plan]: { currency: SettlementCurrency }[] =
        await tx`SELECT currency FROM public.plans WHERE id = ${i.planId}::uuid`;
      if (!plan) fail("PLAN_NOT_FOUND", "Plan not found", 404);
      if (plan.currency !== w.currency) fail("CURRENCY_MISMATCH", "Plan currency mismatch");
    };
    const expSubId = i.expectedSubscriptionId ?? null;
    const expResetAt = i.expectedResetAt ?? null;
    const [active]: SubR[] =
      i.mode === "RESET"
        ? await tx`SELECT id, plan_id, allowance_atoms::text, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ${w.organizationId}::uuid AND status = 'ACTIVE' AND period_end > now() AND (${expSubId}::uuid IS NULL OR id = ${expSubId}::uuid) AND (${expResetAt}::timestamptz IS NULL OR next_allowance_reset_at = ${expResetAt}::timestamptz) FOR UPDATE`
        : await tx`SELECT id, plan_id, allowance_atoms::text, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ${w.organizationId}::uuid AND status = 'ACTIVE' FOR UPDATE`;
    if (i.mode === "RESET" && !active) {
      return {
        applied: false,
        subscriptionId: expSubId ?? "",
        transactionId: "",
        expiredAtoms: 0n,
      };
    }
    if (!guarded) await checkPlan();
    const allowance = guarded ? B.toBigInt(active!.allowance_atoms, "al") : i.allowanceAtoms;
    const amt = `${allowance}`;
    const createSub = async () => {
      const rows: B.StrRow<"id">[] =
        await tx`INSERT INTO public.subscriptions (organization_id, plan_id, currency, status, allowance_atoms, remaining_atoms, period_start, period_end, next_allowance_reset_at, external_subscription_id) VALUES (${w.organizationId}::uuid, ${i.planId}::uuid, ${w.currency}, 'ACTIVE', ${amt}::bigint, ${amt}::bigint, ${i.periodStart}::timestamptz, ${i.periodEnd}::timestamptz, ${i.nextAllowanceResetAt}::timestamptz, ${i.externalSubscriptionId ?? null}) RETURNING id`;
      return rows[0]!.id;
    };
    let [expiredAtoms, subscriptionId] = [0n, ""];
    let kind: "SUBSCRIPTION_GRANT" | "SUBSCRIPTION_RESET" = "SUBSCRIPTION_GRANT";
    if (active) {
      const prior = B.toBigInt(active.remaining_atoms, "rem");
      if (prior > 0n) {
        expiredAtoms = prior;
        await applyDelta(
          tx,
          w,
          `${i.idempotencyKey}:expire`,
          "SUBSCRIPTION_EXPIRE",
          [-prior, 0n, 0n],
          { subId: active.id, ref: ["subscription", active.id], skipWallet: true },
        );
      }
      if (i.mode === "RESET" || (i.mode === undefined && active.plan_id === i.planId)) {
        subscriptionId = active.id;
        kind = "SUBSCRIPTION_RESET";
        if (guarded) {
          await tx`UPDATE public.subscriptions SET remaining_atoms = allowance_atoms, next_allowance_reset_at = LEAST(${i.nextAllowanceResetAt}::timestamptz, period_end), updated_at = now() WHERE id = ${active.id}::uuid`;
        } else {
          await tx`UPDATE public.subscriptions SET plan_id = ${i.planId}::uuid, allowance_atoms = ${amt}::bigint, remaining_atoms = ${amt}::bigint, period_start = ${i.periodStart}::timestamptz, period_end = ${i.periodEnd}::timestamptz, next_allowance_reset_at = ${i.nextAllowanceResetAt}::timestamptz, updated_at = now() WHERE id = ${active.id}::uuid`;
        }
      } else {
        await tx`UPDATE public.subscriptions SET status = 'EXPIRED', remaining_atoms = 0, updated_at = now() WHERE id = ${active.id}::uuid`;
        subscriptionId = await createSub();
      }
    } else subscriptionId = await createSub();
    const transactionId = await applyDelta(tx, w, i.idempotencyKey, kind, [allowance, 0n, 0n], {
      subId: subscriptionId,
      ref: ["subscription", subscriptionId],
    });
    return { subscriptionId, transactionId, expiredAtoms };
  });
}

export function cancelOrExpireSubscription(
  db: SQL,
  qg: B.QuotaGuard | null,
  i: B.CancelOrExpireSubscriptionInput,
) {
  return runOrgMut(db, qg, i, async (tx, w, ex) => {
    if (ex)
      return {
        subscriptionId: ex.subscription_id ?? i.subscriptionId,
        transactionId: ex.id,
        expiredAtoms: 0n,
      };
    type SubR = B.StrRow<"id" | "remaining_atoms"> & { status: SubscriptionStatus };
    const [sub]: SubR[] =
      await tx`SELECT id, status, remaining_atoms::text FROM public.subscriptions WHERE id = ${i.subscriptionId}::uuid AND organization_id = ${w.organizationId}::uuid FOR UPDATE`;
    if (!sub) fail("SUBSCRIPTION_NOT_FOUND", "Subscription not found", 404);
    const prior = B.toBigInt(sub.remaining_atoms, "rem");
    if ((sub.status === "CANCELLED" || sub.status === "EXPIRED") && prior === 0n)
      return { applied: false, subscriptionId: sub.id, transactionId: "", expiredAtoms: 0n };
    await tx`UPDATE public.subscriptions SET status = ${i.status}, remaining_atoms = 0, updated_at = now() WHERE id = ${sub.id}::uuid`;
    const transactionId = await applyDelta(
      tx,
      w,
      i.idempotencyKey,
      "SUBSCRIPTION_EXPIRE",
      [-prior, 0n, 0n],
      {
        subId: sub.id,
        ref: ["subscription", sub.id],
      },
    );
    return { subscriptionId: sub.id, transactionId, expiredAtoms: prior };
  });
}

export function adminAdjustWallet(db: SQL, qg: B.QuotaGuard | null, i: B.AdminAdjustWalletInput) {
  if (i.cashDeltaAtoms === 0n || !i.reason.trim())
    fail("INVALID_ARGUMENT", "Non-zero delta and reason required", 400);
  B.assertLuaSafeAtoms(i.cashDeltaAtoms, "cashDeltaAtoms");
  return runOrgMut<{ transactionId: string; auditLogId: string | null }>(
    db,
    qg,
    i,
    async (tx, w, ex) => {
      if (ex) return { transactionId: ex.id, auditLogId: null };
      const reason = i.reason.trim();
      const transactionId = await applyDelta(
        tx,
        w,
        i.idempotencyKey,
        "ADMIN_ADJUST",
        [0n, 0n, i.cashDeltaAtoms],
        {
          ref: ["admin_adjust", reason],
        },
      );
      const auditLogId = await writeAudit(
        tx,
        i,
        "wallet.admin_adjust",
        ["organization", w.organizationId],
        {
          cash_delta_atoms: `${i.cashDeltaAtoms}`,
          reason,
          idempotency_key: i.idempotencyKey,
          transaction_id: transactionId,
        },
      );
      return { transactionId, auditLogId };
    },
  );
}

export type ChargeRefundInTxInput = {
  readonly chargeId: string;
  readonly chargeCreatedAt?: string | undefined;
  readonly amountAtoms?: bigint | undefined;
  readonly idempotencyKey: string;
  readonly reason: string;
  readonly actorUserId?: string | null | undefined;
  readonly ip?: string | null | undefined;
};

export type ChargeRefundInTxResult = {
  readonly applied: boolean;
  readonly alreadyFullyRefunded: boolean;
  readonly transactionId: string | null;
  readonly refundedAtoms: bigint;
  readonly cashRefundAtoms: bigint;
  readonly grantRefundAtoms: bigint;
  readonly refundGrantId: string | null;
  readonly memberAllocationSnapshot: B.HydratedMemberAllocation | null;
};

export async function refundUsageChargeInTx(
  tx: SQL,
  w: LockedWallet,
  i: ChargeRefundInTxInput,
): Promise<ChargeRefundInTxResult> {
  const [ex]: ExTxR[] =
    await tx`SELECT id, organization_id, cash_delta_atoms::text, grant_delta_atoms::text, grant_breakdown, subscription_id FROM public.wallet_transactions WHERE idempotency_key = ${i.idempotencyKey} AND kind <> 'USAGE_BATCH'`;
  if (ex) {
    if (ex.organization_id !== w.organizationId) {
      fail("IDEMPOTENCY_KEY_CONFLICT", "Idempotency key belongs to another organization", 409);
    }
    const cashRefundAtoms = B.toBigInt(ex.cash_delta_atoms, "cd");
    const grantRefundAtoms = B.toBigInt(ex.grant_delta_atoms, "gd");
    return {
      applied: false,
      alreadyFullyRefunded: false,
      transactionId: ex.id,
      refundedAtoms: cashRefundAtoms + grantRefundAtoms,
      cashRefundAtoms,
      grantRefundAtoms,
      refundGrantId: firstGrant(ex),
      memberAllocationSnapshot: null,
    };
  }
  const [c]: ChargeR[] = i.chargeCreatedAt
    ? await tx`SELECT id, organization_id, api_key_id, model_id, channel_id, member_user_id, customer_currency, customer_cost_atoms::text, cash_deducted_atoms::text, refunded_atoms::text, to_char((created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso FROM public.usage_charges WHERE id = ${i.chargeId}::uuid AND created_at = ${i.chargeCreatedAt}::timestamptz FOR UPDATE`
    : await tx`SELECT id, organization_id, api_key_id, model_id, channel_id, member_user_id, customer_currency, customer_cost_atoms::text, cash_deducted_atoms::text, refunded_atoms::text, to_char((created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso FROM public.usage_charges WHERE id = ${i.chargeId}::uuid FOR UPDATE`;
  if (!c || c.organization_id !== w.organizationId) {
    fail("CHARGE_NOT_FOUND", "Usage charge not found", 404);
  }
  const cost = B.toBigInt(c.customer_cost_atoms, "cost");
  const cashDed = B.toBigInt(c.cash_deducted_atoms, "cash");
  const refunded = B.toBigInt(c.refunded_atoms, "ref");
  const remaining = cost - refunded;
  let amountAtoms: bigint;
  if (i.amountAtoms !== undefined) {
    assertPos(i.amountAtoms, "amountAtoms");
    if (refunded + i.amountAtoms > cost) fail("REFUND_EXCEEDS_CHARGE", "Refund exceeds charge");
    amountAtoms = i.amountAtoms;
  } else {
    if (remaining <= 0n) {
      return {
        applied: false,
        alreadyFullyRefunded: true,
        transactionId: null,
        refundedAtoms: 0n,
        cashRefundAtoms: 0n,
        grantRefundAtoms: 0n,
        refundGrantId: null,
        memberAllocationSnapshot: null,
      };
    }
    B.assertLuaSafeAtoms(remaining, "amountAtoms");
    amountAtoms = remaining;
  }
  const cashRefundAtoms = B.minBig(amountAtoms, cashDed - B.minBig(refunded, cashDed));
  const grantRefundAtoms = amountAtoms - cashRefundAtoms;
  const refundGrantId =
    grantRefundAtoms > 0n
      ? await createGrant(tx, w, "ADMIN_GRANT", grantRefundAtoms, null, c.id)
      : null;
  await tx`UPDATE public.usage_charges SET refunded_atoms = refunded_atoms + ${`${amountAtoms}`}::bigint WHERE id = ${c.id}::uuid AND created_at = ${c.created_at_iso}::timestamptz`;
  let memberAllocationSnapshot: B.HydratedMemberAllocation | null = null;
  if (c.member_user_id) {
    const [mRow]: MemberAllocSyncR[] = await tx`
      UPDATE public.enterprise_member_allocations
      SET
        spent_atoms = GREATEST(0, spent_atoms - ${`${amountAtoms}`}::bigint),
        allocation_version = allocation_version + 1
      WHERE organization_id = ${c.organization_id}::uuid
        AND user_id = ${c.member_user_id}::uuid
        AND revoked_at IS NULL
      RETURNING
        organization_id,
        user_id,
        currency,
        allocated_atoms::text,
        spent_atoms::text,
        allocation_version::text,
        CASE
          WHEN expires_at IS NULL THEN '0'
          ELSE CEIL(EXTRACT(EPOCH FROM expires_at) * 1000)::bigint::text
        END AS expires_at_ms
    `;
    if (mRow) {
      memberAllocationSnapshot = {
        organizationId: mRow.organization_id,
        userId: mRow.user_id,
        currency: mRow.currency,
        allocatedAtoms: B.toBigInt(mRow.allocated_atoms, "al"),
        spentAtoms: B.toBigInt(mRow.spent_atoms, "sp"),
        allocationVersion: B.toBigInt(mRow.allocation_version, "av"),
        expiresAtMs: B.toNum(mRow.expires_at_ms, "exp"),
        revoked: false,
      };
    }
  }
  const gb = refundGrantId ? gb1(refundGrantId, grantRefundAtoms) : [];
  const transactionId = await applyDelta(
    tx,
    w,
    i.idempotencyKey,
    "CHARGE_REFUND",
    [0n, grantRefundAtoms, cashRefundAtoms],
    {
      gb,
      ref: ["usage_charge", c.id],
    },
  );
  await tx`INSERT INTO public.usage_daily_rollups (day, organization_id, api_key_id, model_id, channel_id, customer_currency, refunded_atoms) VALUES (${c.day}::date, ${c.organization_id}::uuid, ${c.api_key_id ?? NIL_UUID}::uuid, ${c.model_id}::uuid, ${c.channel_id ?? NIL_UUID}::uuid, ${c.customer_currency}, ${`${amountAtoms}`}::bigint) ON CONFLICT (day, organization_id, api_key_id, model_id, channel_id) DO UPDATE SET refunded_atoms = public.usage_daily_rollups.refunded_atoms + EXCLUDED.refunded_atoms`;
  await writeAudit(tx, i, "billing.charge_refund", ["usage_charge", c.id], {
    organization_id: c.organization_id,
    amount_atoms: `${amountAtoms}`,
    cash_refund_atoms: `${cashRefundAtoms}`,
    grant_refund_atoms: `${grantRefundAtoms}`,
    reason: i.reason.trim(),
    idempotency_key: i.idempotencyKey,
    transaction_id: transactionId,
  });
  return {
    applied: true,
    alreadyFullyRefunded: false,
    transactionId,
    refundedAtoms: amountAtoms,
    cashRefundAtoms,
    grantRefundAtoms,
    refundGrantId,
    memberAllocationSnapshot,
  };
}

export async function refundUsageCharge(
  db: SQL,
  qg: B.QuotaGuard | null,
  i: B.RefundUsageChargeInput,
) {
  assertPos(i.amountAtoms, "amountAtoms");
  const [probe]: B.StrRow<"id" | "organization_id" | "created_at">[] =
    await db`SELECT id, organization_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at FROM public.usage_charges WHERE id = ${i.chargeId}::uuid`;
  if (!probe) fail("CHARGE_NOT_FOUND", "Usage charge not found", 404);
  const key = { organizationId: probe.organization_id, idempotencyKey: i.idempotencyKey };
  let memberAllocationSnapshot: B.HydratedMemberAllocation | null = null;
  const result = await runOrgMut(db, qg, key, async (tx, w) => {
    const out = await refundUsageChargeInTx(tx, w, {
      chargeId: probe.id,
      chargeCreatedAt: probe.created_at,
      amountAtoms: i.amountAtoms,
      idempotencyKey: i.idempotencyKey,
      reason: i.reason,
      actorUserId: i.actorUserId,
      ip: i.ip,
    });
    memberAllocationSnapshot = out.memberAllocationSnapshot;
    return {
      applied: out.applied,
      transactionId: out.transactionId!,
      cashRefundAtoms: out.cashRefundAtoms,
      grantRefundAtoms: out.grantRefundAtoms,
      refundGrantId: out.refundGrantId,
    };
  });
  if (qg && memberAllocationSnapshot) {
    await qg.syncMemberAllocation(memberAllocationSnapshot);
  }
  return result;
}

export async function refundOrChargebackOrder(
  db: SQL,
  qg: B.QuotaGuard | null,
  i: B.RefundOrChargebackOrderInput,
) {
  if (!Number.isInteger(i.fiatCents) || i.fiatCents <= 0)
    fail("INVALID_ARGUMENT", "Invalid fiatCents", 400);
  B.assertNonNegAtoms(i.creditAtoms, "creditAtoms");
  const [probe]: { organization_id: string; refs: string[] | null }[] =
    await db`SELECT o.organization_id, array_agg(DISTINCT r.referrer_org_id) FILTER (WHERE r.referrer_org_id IS NOT NULL) AS refs FROM public.payment_orders o LEFT JOIN public.referral_rewards r ON r.trigger_id = o.id::text AND r.trigger_type IN ('FIRST_TOPUP', 'TOPUP') WHERE o.id = ${i.paymentOrderId}::uuid GROUP BY o.organization_id`;
  if (!probe) fail("ORDER_NOT_FOUND", "Payment order not found", 404);
  let lockIds = [probe.organization_id, ...(probe.refs ?? [])];
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await db.begin("isolation level read committed", async (tx) => {
        const locked = await lockWalletsAsc(tx, lockIds);
        const [exRef]: B.StrRow<"id" | "payment_order_id" | "bonus_clawback_atoms">[] =
          await tx`SELECT id, payment_order_id, bonus_clawback_atoms::text FROM public.payment_refunds WHERE provider = ${i.provider} AND external_refund_id = ${i.externalRefundId}`;
        if (exRef) {
          if (exRef.payment_order_id !== i.paymentOrderId) {
            fail("IDEMPOTENCY_KEY_CONFLICT", "Refund belongs to another payment order", 409);
          }
          const [ord]: { status: PaymentOrderStatus; provider: PaymentProvider }[] =
            await tx`SELECT status, provider FROM public.payment_orders WHERE id = ${i.paymentOrderId}::uuid`;
          if (!ord || ord.provider !== i.provider) {
            fail("PROVIDER_MISMATCH", "Payment provider mismatch", 409);
          }
          return {
            applied: false,
            refundId: exRef.id,
            orderStatus: ord.status,
            bonusClawbackAtoms: B.toBigInt(exRef.bonus_clawback_atoms, "bc"),
            referralClawbackAtoms: 0n,
            snapshots: await readOrgBalancesInTx(tx, [...locked.keys()]),
          };
        }
        const [order]: OrderR[] =
          await tx`SELECT id, organization_id, provider, fiat_amount_cents, credit_currency, credit_atoms::text, bonus_atoms::text, refunded_fiat_cents, refunded_credit_atoms::text, status FROM public.payment_orders WHERE id = ${i.paymentOrderId}::uuid FOR UPDATE`;
        if (!order) fail("ORDER_NOT_FOUND", "Order not found", 404);
        if (order.provider !== i.provider) {
          fail("PROVIDER_MISMATCH", "Payment provider mismatch", 409);
        }
        if (order.status !== "PAID" && order.status !== "PARTIALLY_REFUNDED")
          fail("ORDER_NOT_REFUNDABLE", "Order not refundable");
        const ordCredit = B.toBigInt(order.credit_atoms, "oc");
        const ordBonus = B.toBigInt(order.bonus_atoms, "ob");
        const refCredit = B.toBigInt(order.refunded_credit_atoms, "rc");
        if (
          order.refunded_fiat_cents + i.fiatCents > order.fiat_amount_cents ||
          refCredit + i.creditAtoms > ordCredit
        )
          fail("REFUND_EXCEEDS_ORDER", "Refund exceeds order");
        const refs: RefR[] =
          await tx`SELECT id, referrer_org_id, reward_atoms::text, clawed_back_atoms::text, wallet_grant_id FROM public.referral_rewards WHERE trigger_id = ${order.id} AND trigger_type IN ('FIRST_TOPUP', 'TOPUP') ORDER BY referrer_org_id ASC, id ASC FOR UPDATE`;
        const missing = refs.map((r) => r.referrer_org_id).filter((id) => !locked.has(id));
        if (missing.length) throw new RelockRetryError(missing);
        const refereeW = locked.get(order.organization_id)!;
        if (i.kind === "REFUND" && refereeW.cashAtoms < i.creditAtoms)
          fail("INSUFFICIENT_CASH_FOR_REFUND", "Insufficient cash");

        let [bonusClawback, targetBonus] = [0n, ceilProp(ordBonus, i.creditAtoms, ordCredit)];
        const refereeGb: WalletTransactionGrantBreakdownItem[] = [];
        if (targetBonus > 0n) {
          const bGrants: GrR[] =
            await tx`SELECT id, remaining_atoms::text FROM public.wallet_grants WHERE organization_id = ${order.organization_id}::uuid AND source = 'TOPUP_BONUS' AND reference_id = ${order.id} AND remaining_atoms > 0 ORDER BY id ASC FOR UPDATE`;
          for (const g of bGrants) {
            const take = await clawGrant(tx, g, targetBonus);
            if (take <= 0n) continue;
            targetBonus -= take;
            bonusClawback += take;
            refereeGb.push({ grant_id: g.id, delta_atoms: `${-take}` });
            if (targetBonus <= 0n) break;
          }
        }
        const txKey = i.idempotencyKey ?? `payment_refund:${i.provider}:${i.externalRefundId}`;
        await applyDelta(tx, refereeW, txKey, i.kind, [0n, -bonusClawback, -i.creditAtoms], {
          gb: refereeGb,
          ref: ["payment_order", order.id],
        });

        let referralClawback = 0n;
        const touched = new Set<string>([order.organization_id]);
        for (const rr of refs) {
          const reward = B.toBigInt(rr.reward_atoms, "rw");
          const wanted = B.minBig(
            ceilProp(reward, i.creditAtoms, ordCredit),
            reward - B.toBigInt(rr.clawed_back_atoms, "cb"),
          );
          if (wanted <= 0n) continue;
          const [rg]: GrR[] =
            await tx`SELECT id, remaining_atoms::text FROM public.wallet_grants WHERE id = ${rr.wallet_grant_id}::uuid FOR UPDATE`;
          const actual = await clawGrant(tx, rg, wanted);
          if (!rg || actual <= 0n) continue;
          await tx`UPDATE public.referral_rewards SET clawed_back_atoms = clawed_back_atoms + ${`${actual}`}::bigint WHERE id = ${rr.id}::uuid`;
          await applyDelta(
            tx,
            locked.get(rr.referrer_org_id)!,
            `${txKey}:ref:${rr.id}`,
            "REFERRAL_CLAWBACK",
            [0n, -actual, 0n],
            {
              gb: gb1(rg.id, -actual),
              ref: ["referral_reward", rr.id],
            },
          );
          referralClawback += actual;
          touched.add(rr.referrer_org_id);
        }

        const [newFiat, newCredit] = [
          order.refunded_fiat_cents + i.fiatCents,
          refCredit + i.creditAtoms,
        ];
        const orderStatus: PaymentOrderStatus =
          i.kind === "CHARGEBACK"
            ? "CHARGEBACK"
            : newFiat === order.fiat_amount_cents && newCredit === ordCredit
              ? "REFUNDED"
              : "PARTIALLY_REFUNDED";
        await tx`UPDATE public.payment_orders SET refunded_fiat_cents = ${newFiat}, refunded_credit_atoms = ${`${newCredit}`}::bigint, status = ${orderStatus} WHERE id = ${order.id}::uuid`;
        const refundId = fastUuidV7();
        await tx`INSERT INTO public.payment_refunds (id, payment_order_id, provider, external_refund_id, kind, fiat_cents, credit_atoms, bonus_clawback_atoms, status) VALUES (${refundId}::uuid, ${order.id}::uuid, ${i.provider}, ${i.externalRefundId}, ${i.kind}, ${i.fiatCents}, ${`${i.creditAtoms}`}::bigint, ${`${bonusClawback}`}::bigint, 'SUCCEEDED')`;
        return {
          applied: true,
          refundId,
          orderStatus,
          bonusClawbackAtoms: bonusClawback,
          referralClawbackAtoms: referralClawback,
          snapshots: await readOrgBalancesInTx(tx, [...touched]),
        };
      });
      await syncSnaps(qg, res.snapshots);
      return res;
    } catch (error) {
      if (error instanceof RelockRetryError) {
        lockIds = [...new Set([...lockIds, ...error.additionalOrgIds])];
        continue;
      }
      throw error;
    }
  }
  fail("RELOCK_EXHAUSTED", "Exceeded referral relock retries");
}

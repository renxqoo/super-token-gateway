import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { readOrgBalancesInTx } from "./hydration.ts";
import * as B from "./types.ts";

const abs = (v: bigint) => (v < 0n ? -v : v);
type SumR = B.StrRow<"i1" | "i2" | "i3" | "i4_dup" | "i5_bounds">;
type CurR = B.StrRow<"lc" | "ac" | "tu" | "lr" | "ar" | "tr"> & { currency: SettlementCurrency };
type KRow = B.StrRow<"api_key_id" | "window_key" | "spent_atoms" | "spend_version">;
type MRow = B.StrRow<
  "organization_id" | "user_id" | "allocated_atoms" | "spent_atoms" | "allocation_version"
> & {
  is_revoked: boolean;
};

export async function auditBillingConservation(
  db: SQL,
  quotaGuard?: B.QuotaGuard | null,
): Promise<B.ConservationReport> {
  const violations: string[] = [];
  const flag = (cond: boolean, msg: string) => {
    if (cond) violations.push(msg);
  };
  const pg = await db.begin("isolation level repeatable read read only", async (tx) => {
    const [s] = await tx<SumR[]>`
      SELECT
        coalesce((SELECT sum(abs(coalesce(w.cash_atoms, 0) - coalesce(t.s, 0)))::bigint FROM public.wallets w FULL OUTER JOIN (SELECT organization_id, coalesce(sum(cash_delta_atoms), 0)::bigint AS s FROM public.wallet_transactions GROUP BY organization_id) t ON t.organization_id = w.organization_id), 0)::text AS i1,
        coalesce((SELECT sum(abs(coalesce(g.s, 0) - coalesce(t.s, 0)))::bigint FROM (SELECT organization_id, coalesce(sum(remaining_atoms), 0)::bigint AS s FROM public.wallet_grants GROUP BY organization_id) g FULL OUTER JOIN (SELECT organization_id, coalesce(sum(grant_delta_atoms), 0)::bigint AS s FROM public.wallet_transactions GROUP BY organization_id) t ON t.organization_id = g.organization_id), 0)::text AS i2,
        (coalesce((SELECT sum(abs(coalesce(sub.remaining_atoms, 0) - coalesce(t.s, 0)))::bigint FROM public.subscriptions sub FULL OUTER JOIN (SELECT subscription_id, coalesce(sum(sub_delta_atoms), 0)::bigint AS s FROM public.wallet_transactions WHERE subscription_id IS NOT NULL GROUP BY subscription_id) t ON t.subscription_id = sub.id), 0) + coalesce((SELECT sum(abs(sub_delta_atoms))::bigint FROM public.wallet_transactions WHERE subscription_id IS NULL AND sub_delta_atoms <> 0), 0))::text AS i3,
        coalesce((SELECT count(*)::bigint FROM (SELECT request_id FROM public.usage_charges GROUP BY request_id HAVING count(*) > 1) d), 0)::text AS i4_dup,
        ((SELECT count(*) FROM public.wallet_grants WHERE remaining_atoms < 0 OR remaining_atoms > initial_atoms) + (SELECT count(*) FROM public.subscriptions WHERE remaining_atoms < 0 OR remaining_atoms > allowance_atoms) + (SELECT count(*) FROM public.usage_charges WHERE customer_cost_atoms <> sub_deducted_atoms + grant_deducted_atoms + cash_deducted_atoms OR refunded_atoms < 0 OR refunded_atoms > customer_cost_atoms) + (SELECT count(*) FROM public.payment_orders WHERE refunded_credit_atoms < 0 OR refunded_credit_atoms > credit_atoms OR refunded_fiat_cents < 0 OR refunded_fiat_cents > fiat_amount_cents) + (SELECT count(*) FROM public.referral_rewards WHERE clawed_back_atoms < 0 OR clawed_back_atoms > reward_atoms OR referrer_org_id = referee_org_id) + (SELECT count(*) FROM public.enterprise_member_allocations WHERE allocated_atoms <= 0 OR spent_atoms < 0))::text AS i5_bounds
    `;
    const i4Cur = await tx<CurR[]>`
      WITH cur(currency) AS (SELECT code AS currency FROM public.currencies),
        lc AS (SELECT customer_currency AS currency, coalesce(sum(customer_cost_atoms), 0)::bigint AS c, coalesce(sum(refunded_atoms), 0)::bigint AS r FROM public.usage_charges GROUP BY customer_currency),
        ac AS (SELECT currency, coalesce(sum(total_customer_cost_atoms), 0)::bigint AS c, coalesce(sum(total_refunded_atoms), 0)::bigint AS r FROM public.usage_charges_archived_months GROUP BY currency),
        tu AS (SELECT currency, coalesce(sum(-(sub_delta_atoms + grant_delta_atoms + cash_delta_atoms)), 0)::bigint AS u FROM public.wallet_transactions WHERE kind = 'USAGE_BATCH' GROUP BY currency),
        tr AS (SELECT currency, coalesce(sum(sub_delta_atoms + grant_delta_atoms + cash_delta_atoms), 0)::bigint AS r FROM public.wallet_transactions WHERE kind = 'CHARGE_REFUND' GROUP BY currency)
      SELECT cur.currency, coalesce(lc.c, 0)::text AS lc, coalesce(ac.c, 0)::text AS ac, coalesce(tu.u, 0)::text AS tu, coalesce(lc.r, 0)::text AS lr, coalesce(ac.r, 0)::text AS ar, coalesce(tr.r, 0)::text AS tr
      FROM cur LEFT JOIN lc ON lc.currency = cur.currency LEFT JOIN ac ON ac.currency = cur.currency LEFT JOIN tu ON tu.currency = cur.currency LEFT JOIN tr ON tr.currency = cur.currency
    `;
    const orgs = quotaGuard ? await readOrgBalancesInTx(tx) : [];
    const keys: KRow[] = quotaGuard
      ? await tx`SELECT api_key_id, window_key, spent_atoms::text, spend_version::text FROM public.api_key_spend_buckets ORDER BY api_key_id ASC, window_key ASC`
      : [];
    const members: MRow[] = quotaGuard
      ? await tx`
          SELECT DISTINCT ON (organization_id, user_id)
            organization_id,
            user_id,
            allocated_atoms::text,
            spent_atoms::text,
            allocation_version::text,
            (revoked_at IS NOT NULL) AS is_revoked
          FROM public.enterprise_member_allocations
          ORDER BY organization_id ASC, user_id ASC, (revoked_at IS NULL) DESC, allocation_version DESC, created_at DESC
        `
      : [];
    return { s: s!, i4Cur, orgs, keys, members };
  });

  const [i1CashDriftAtoms, i2GrantDriftAtoms, i3SubscriptionDriftAtoms] = [
    B.toBigInt(pg.s.i1, "i1"),
    B.toBigInt(pg.s.i2, "i2"),
    B.toBigInt(pg.s.i3, "i3"),
  ];
  const [i4DuplicateRequestIds, i5BoundsViolations] = [Number(pg.s.i4_dup), Number(pg.s.i5_bounds)];
  flag(i1CashDriftAtoms > 0n, `I1 cash=${i1CashDriftAtoms}`);
  flag(i2GrantDriftAtoms > 0n, `I2 grant=${i2GrantDriftAtoms}`);
  flag(i3SubscriptionDriftAtoms > 0n, `I3 sub=${i3SubscriptionDriftAtoms}`);
  flag(i4DuplicateRequestIds > 0, `I4 dups=${i4DuplicateRequestIds}`);
  flag(i5BoundsViolations > 0, `I5 bounds=${i5BoundsViolations}`);

  let [
    i4ChargeDriftAtoms,
    i4RefundDriftAtoms,
    i6RedisDriftAtoms,
    i6RedisReservedAtoms,
    i6KeySpendDriftAtoms,
    i6MemberAllocationDriftAtoms,
  ] = [0n, 0n, 0n, 0n, 0n, 0n];
  let i6RedisHoldsCount = 0;
  for (const r of pg.i4Cur) {
    const chgDiff = abs(B.toBigInt(r.lc, "lc") + B.toBigInt(r.ac, "ac") - B.toBigInt(r.tu, "tu"));
    const refDiff = abs(B.toBigInt(r.lr, "lr") + B.toBigInt(r.ar, "ar") - B.toBigInt(r.tr, "tr"));
    i4ChargeDriftAtoms += chgDiff;
    i4RefundDriftAtoms += refDiff;
    flag(chgDiff > 0n, `I4 ${r.currency} chg=${chgDiff}`);
    flag(refDiff > 0n, `I4 ${r.currency} ref=${refDiff}`);
  }
  if (quotaGuard) {
    for (const pgOrg of pg.orgs) {
      const rOrg = await quotaGuard.inspectOrgState(pgOrg.organizationId);
      if (!rOrg) {
        if (pgOrg.balanceVersion > 0n || pgOrg.exactAvailAtoms !== 0n) {
          i6RedisDriftAtoms += abs(pgOrg.exactAvailAtoms);
          violations.push(`I6 missing org=${pgOrg.organizationId}`);
        }
        continue;
      }
      const d = abs(rOrg.availAtoms - pgOrg.exactAvailAtoms);
      i6RedisDriftAtoms += d;
      i6RedisReservedAtoms += abs(rOrg.reservedAtoms);
      flag(d > 0n, `I6 avail org=${pgOrg.organizationId}`);
      flag(rOrg.balanceVersion !== pgOrg.balanceVersion, `I6 ver org=${pgOrg.organizationId}`);
      flag(rOrg.frozenDebt !== pgOrg.frozenDebt, `I6 frozen org=${pgOrg.organizationId}`);
      flag(rOrg.reservedAtoms !== 0n, `I6 res org=${pgOrg.organizationId}`);
      if (rOrg.holdsCount !== 0 || rOrg.inflight !== 0) {
        i6RedisHoldsCount += Math.max(rOrg.holdsCount, rOrg.inflight);
        violations.push(`I6 holds org=${pgOrg.organizationId}`);
      }
    }
    const active = await quotaGuard.listActiveHoldOrgs();
    i6RedisHoldsCount += active.length;
    flag(active.length > 0, `I6 active=${active.join(",")}`);
    const nowSec = Math.floor(Date.now() / 1000);
    for (const b of pg.keys) {
      const [spent, ver] = [B.toBigInt(b.spent_atoms, "s"), B.toBigInt(b.spend_version, "v")];
      const rKey = await quotaGuard.inspectKeySpend(b.api_key_id, b.window_key);
      const expSec = B.resolveWindowExpireSec(b.window_key);
      if (!rKey) {
        if (!(expSec > 0 && expSec <= nowSec) && spent > 0n) {
          i6KeySpendDriftAtoms += spent;
          violations.push(`I6 missing key=${b.api_key_id}:${b.window_key}`);
        }
        continue;
      }
      const d = abs(rKey.spentAtoms - spent);
      i6KeySpendDriftAtoms += d;
      i6RedisReservedAtoms += abs(rKey.reservedAtoms);
      flag(d > 0n, `I6 key=${b.api_key_id}:${b.window_key}`);
      flag(rKey.spendVersion !== ver, `I6 keyver=${b.api_key_id}:${b.window_key}`);
      flag(rKey.reservedAtoms !== 0n, `I6 keyres=${b.api_key_id}:${b.window_key}`);
    }
    for (const m of pg.members) {
      const rMem = await quotaGuard.inspectMemberAllocation(m.organization_id, m.user_id);
      if (m.is_revoked) {
        if (!rMem) continue;
        i6RedisReservedAtoms += abs(rMem.reservedAtoms);
        if (!rMem.revoked) {
          i6MemberAllocationDriftAtoms += 1n;
          violations.push(`I6 member stale_revoked=${m.organization_id}:${m.user_id}`);
        }
        flag(rMem.reservedAtoms !== 0n, `I6 member revoked_res=${m.organization_id}:${m.user_id}`);
        continue;
      }
      const [allocated, spent, ver] = [
        B.toBigInt(m.allocated_atoms, "al"),
        B.toBigInt(m.spent_atoms, "sp"),
        B.toBigInt(m.allocation_version, "av"),
      ];
      if (!rMem) {
        if (spent > 0n || ver > 0n) {
          i6MemberAllocationDriftAtoms += spent > 0n ? spent : 1n;
          violations.push(`I6 missing member=${m.organization_id}:${m.user_id}`);
        }
        continue;
      }
      const d = abs(rMem.spentAtoms - spent);
      i6MemberAllocationDriftAtoms += d;
      i6RedisReservedAtoms += abs(rMem.reservedAtoms);
      flag(d > 0n, `I6 member spent=${m.organization_id}:${m.user_id}`);
      flag(rMem.allocatedAtoms !== allocated, `I6 member alloc=${m.organization_id}:${m.user_id}`);
      flag(rMem.allocationVersion !== ver, `I6 member ver=${m.organization_id}:${m.user_id}`);
      flag(rMem.reservedAtoms !== 0n, `I6 member res=${m.organization_id}:${m.user_id}`);
      flag(rMem.revoked, `I6 member revoked=${m.organization_id}:${m.user_id}`);
    }
  }
  return {
    ok: violations.length === 0,
    i1CashDriftAtoms,
    i2GrantDriftAtoms,
    i3SubscriptionDriftAtoms,
    i4ChargeDriftAtoms,
    i4RefundDriftAtoms,
    i4DuplicateRequestIds,
    i5BoundsViolations,
    i6RedisDriftAtoms,
    i6RedisReservedAtoms,
    i6RedisHoldsCount,
    i6KeySpendDriftAtoms,
    i6MemberAllocationDriftAtoms,
    violations,
  };
}

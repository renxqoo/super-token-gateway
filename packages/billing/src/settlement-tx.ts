import { fastUuidV7, type WalletTransactionGrantBreakdownItem } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { readMemberAllocationInTx } from "./hydration.ts";
import {
  commitPricingSnapshotCache,
  preparePricingSnapshots,
  resolveMissingPricingSnapshotsInTx,
} from "./pricing-snapshot-cache.ts";
import * as B from "./types.ts";
import type { LockedWallet } from "./wallet-mutations.ts";

export class BatchConflictRetryError extends Error {
  constructor() {
    super("Concurrent usage_charges duplicate");
  }
}

export type ExR = B.StrRow<
  "request_id" | "id" | "sub_deducted_atoms" | "grant_deducted_atoms" | "cash_deducted_atoms"
>;
type LockedWalletClkR = B.StrRow<
  "organization_id" | "cash_atoms" | "balance_version" | "now_iso" | "now_ms" | "epoch_min"
> & {
  currency: SettlementCurrency;
  frozen_debt: boolean;
};
type SubBuckR = B.StrRow<"id" | "organization_id" | "remaining_atoms" | "period_end_ms">;
type GrantBuckR = B.StrRow<"id" | "organization_id" | "remaining_atoms" | "expires_at_ms">;
type KeyR = B.StrRow<"api_key_id" | "window_key" | "spent_atoms" | "spend_version"> & {
  currency: SettlementCurrency;
};
type MemberR = B.StrRow<
  | "organization_id"
  | "user_id"
  | "allocated_atoms"
  | "spent_atoms"
  | "allocation_version"
  | "expires_at_ms"
> & {
  currency: SettlementCurrency;
};
type Buck = { id: string; rem: bigint; init: bigint; expiresAtMs: number };
type OrgCtx = {
  w: LockedWallet;
  initCash: bigint;
  initVer: bigint;
  sub?: Buck;
  grants: Buck[];
  subId: string | null;
  ded: [bigint, bigint, bigint];
  gDeltas: Map<string, bigint>;
  reqIds: string[];
};

export const ksId = (k: string, w: string) => `${k}:${w}`;
export const maId = (orgId: string, userId: string) => `${orgId}:${userId}`;
const z = (v?: bigint) => (v ?? 0n).toString();
const uuids = (tx: SQL, xs: string[]) => tx.array(xs, "UUID");
const bigs = (tx: SQL, xs: bigint[]) => tx.array(xs.map(String), "BIGINT");

export const exRes = (i: B.SettlementItem, ex: ExR): B.SettlementItemResult => ({
  requestId: i.requestId,
  chargeId: ex.id,
  organizationId: i.organizationId,
  status: "ALREADY_SETTLED",
  subDeductedAtoms: B.toBigInt(ex.sub_deducted_atoms, "s"),
  grantDeductedAtoms: B.toBigInt(ex.grant_deducted_atoms, "g"),
  cashDeductedAtoms: B.toBigInt(ex.cash_deducted_atoms, "c"),
});

function buildOrgSnapshot(ctx: OrgCtx, txNowMs: number, useInitial: boolean): B.HydratedOrgBalance {
  const cashAtoms = useInitial ? ctx.initCash : ctx.w.cashAtoms;
  const balanceVersion = useInitial ? ctx.initVer : ctx.w.balanceVersion;
  const subRem = ctx.sub ? (useInitial ? ctx.sub.init : ctx.sub.rem) : 0n;
  const subscriptionAtoms = subRem > 0n ? subRem : 0n;
  const ns = ctx.sub && subRem > 0n && ctx.sub.expiresAtMs > 0 ? ctx.sub.expiresAtMs : 0;
  let grantAtoms = 0n;
  let ng = 0;
  for (const g of ctx.grants) {
    const r = useInitial ? g.init : g.rem;
    if (r <= 0n) continue;
    grantAtoms += r;
    if (g.expiresAtMs > 0 && (ng === 0 || g.expiresAtMs < ng)) ng = g.expiresAtMs;
  }
  const nextExpiryMs = ng > 0 && ns > 0 ? Math.min(ng, ns) : ng > 0 ? ng : ns;
  const frozenDebt = cashAtoms < 0n;
  const exactAvailAtoms = frozenDebt ? 0n : cashAtoms + grantAtoms + subscriptionAtoms;
  B.assertLuaSafeAtoms(exactAvailAtoms, "exactAvailAtoms");
  return {
    organizationId: ctx.w.organizationId,
    currency: ctx.w.currency,
    cashAtoms,
    grantAtoms,
    subscriptionAtoms,
    exactAvailAtoms,
    balanceVersion,
    hydratedAsOfMs: txNowMs,
    frozenDebt,
    nextExpiryMs,
  };
}

export async function settleChunkInTx(
  db: SQL,
  chunk: readonly B.SettlementItem[],
): Promise<B.SettlementResult> {
  const snapPrep = preparePricingSnapshots(db, chunk);
  let newlyResolvedSnaps: [string, number][] = [];

  const result = await db.begin("isolation level read committed", async (tx) => {
    for (const i of chunk)
      if (
        i.customerCostAtoms < 0n ||
        (i.supplierCostUsdAtoms ?? 0n) < 0n ||
        (i.supplierCostAtoms ?? 0n) < 0n ||
        (i.subsidyAtoms ?? 0n) < 0n ||
        (i.latencyMs ?? 0) < 0
      )
        throw new B.BillingError("INVALID_CHARGE", "Negative charge amount or latency");

    const sortedOrgIds = [...new Set(chunk.map((i) => i.organizationId))].sort(B.cmpAsc);
    const orgIdArr = uuids(tx, sortedOrgIds);
    const wRows: LockedWalletClkR[] = await tx`
      SELECT
        organization_id,
        currency,
        cash_atoms::text,
        balance_version::text,
        frozen_debt,
        to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now_iso,
        CEIL(EXTRACT(EPOCH FROM now()) * 1000)::bigint::text AS now_ms,
        FLOOR(EXTRACT(EPOCH FROM now()) / 60)::bigint::text AS epoch_min
      FROM public.wallets
      WHERE organization_id = ANY(${orgIdArr})
      ORDER BY organization_id ASC
      FOR UPDATE
    `;
    const orgCtxs = new Map<string, OrgCtx>();
    for (const r of wRows) {
      const cashAtoms = B.toBigInt(r.cash_atoms, "c");
      const balanceVersion = B.toBigInt(r.balance_version, "v");
      orgCtxs.set(r.organization_id, {
        w: {
          organizationId: r.organization_id,
          currency: r.currency,
          cashAtoms,
          balanceVersion,
          frozenDebt: r.frozen_debt,
        },
        initCash: cashAtoms,
        initVer: balanceVersion,
        grants: [],
        subId: null,
        ded: [0n, 0n, 0n],
        gDeltas: new Map(),
        reqIds: [],
      });
    }
    for (const id of sortedOrgIds) {
      if (!orgCtxs.has(id))
        throw new B.BillingError("WALLET_NOT_FOUND", `Wallet missing: ${id}`, 404);
    }
    const firstWal = wRows[0]!;
    const txNowIso = firstWal.now_iso;
    const txNowMs = B.toNum(firstWal.now_ms, "now_ms");
    const txEpochMin = firstWal.epoch_min;

    for (const i of chunk)
      if (orgCtxs.get(i.organizationId)!.w.currency !== i.customerCurrency)
        throw new B.BillingError("CURRENCY_MISMATCH", "Currency mismatch", 409);

    const subRows: SubBuckR[] = await tx`
      SELECT
        id,
        organization_id,
        remaining_atoms::text,
        CEIL(EXTRACT(EPOCH FROM period_end) * 1000)::bigint::text AS period_end_ms
      FROM public.subscriptions
      WHERE organization_id = ANY(${orgIdArr})
        AND status = 'ACTIVE'
        AND remaining_atoms > 0
        AND period_end > now()
      ORDER BY organization_id ASC, id ASC
      FOR UPDATE
    `;
    for (const r of subRows) {
      const rem = B.toBigInt(r.remaining_atoms, "sr");
      orgCtxs.get(r.organization_id)!.sub = {
        id: r.id,
        rem,
        init: rem,
        expiresAtMs: B.toNum(r.period_end_ms, "pe"),
      };
    }

    const grRows: GrantBuckR[] = await tx`
      SELECT
        id,
        organization_id,
        remaining_atoms::text,
        CASE
          WHEN expires_at IS NULL THEN '0'
          ELSE CEIL(EXTRACT(EPOCH FROM expires_at) * 1000)::bigint::text
        END AS expires_at_ms
      FROM public.wallet_grants
      WHERE organization_id = ANY(${orgIdArr})
        AND remaining_atoms > 0
        AND (expires_at IS NULL OR expires_at > now())
      ORDER BY organization_id ASC, expires_at ASC NULLS LAST, id ASC
      FOR UPDATE
    `;
    for (const r of grRows) {
      const rem = B.toBigInt(r.remaining_atoms, "gr");
      orgCtxs.get(r.organization_id)!.grants.push({
        id: r.id,
        rem,
        init: rem,
        expiresAtMs: B.toNum(r.expires_at_ms, "ge"),
      });
    }

    if (snapPrep.missing.size > 0) {
      newlyResolvedSnaps = await resolveMissingPricingSnapshotsInTx(
        tx,
        snapPrep.missing,
        snapPrep.resolved,
      );
    }

    const itemResults: B.SettlementItemResult[] = Array.from({ length: chunk.length });
    const chargeRows: Record<string, unknown>[] = [];
    const keyDeltas = new Map<
      string,
      { apiKeyId: string; windowKey: string; currency: SettlementCurrency; delta: bigint }
    >();
    const memberDeltas = new Map<
      string,
      { organizationId: string; userId: string; delta: bigint }
    >();

    for (let i = 0; i < chunk.length; i++) {
      const it = chunk[i]!;
      const ctx = orgCtxs.get(it.organizationId)!;
      let [rem, subDed, grantDed] = [it.customerCostAtoms, 0n, 0n];
      if (rem > 0n && ctx.sub && ctx.sub.rem > 0n) {
        subDed = B.minBig(rem, ctx.sub.rem);
        ctx.sub.rem -= subDed;
        rem -= subDed;
        ctx.subId = ctx.sub.id;
        ctx.ded[0] += subDed;
      }
      for (const g of ctx.grants) {
        if (rem === 0n) break;
        const take = B.minBig(rem, g.rem);
        if (take <= 0n) continue;
        g.rem -= take;
        rem -= take;
        grantDed += take;
        ctx.gDeltas.set(g.id, (ctx.gDeltas.get(g.id) ?? 0n) + take);
      }
      ctx.ded[1] += grantDed;
      const cashDed = rem;
      if (cashDed > 0n) {
        ctx.w.cashAtoms -= cashDed;
        ctx.ded[2] += cashDed;
      }
      ctx.reqIds.push(it.requestId);
      if (it.apiKeyId && it.spendWindowKey && it.customerCostAtoms > 0n) {
        const k = ksId(it.apiKeyId, it.spendWindowKey);
        const cur = keyDeltas.get(k);
        if (cur) cur.delta += it.customerCostAtoms;
        else
          keyDeltas.set(k, {
            apiKeyId: it.apiKeyId,
            windowKey: it.spendWindowKey,
            currency: it.customerCurrency,
            delta: it.customerCostAtoms,
          });
      }
      if (it.memberUserId && it.customerCostAtoms > 0n) {
        const mk = maId(it.organizationId, it.memberUserId);
        const cur = memberDeltas.get(mk);
        if (cur) cur.delta += it.customerCostAtoms;
        else
          memberDeltas.set(mk, {
            organizationId: it.organizationId,
            userId: it.memberUserId,
            delta: it.customerCostAtoms,
          });
      }
      const chargeId = it.id ?? fastUuidV7();
      const supplierCurrency = it.supplierCurrency ?? "USD";
      const supplierCostUsdAtoms = it.supplierCostUsdAtoms ?? 0n;
      const supplierCostAtoms =
        it.supplierCostAtoms ?? (supplierCurrency === "USD" ? supplierCostUsdAtoms : 0n);
      const digestHex = snapPrep.itemDigests[i];
      const pricingSnapshotId = digestHex ? (snapPrep.resolved.get(digestHex) ?? null) : null;
      chargeRows.push({
        id: chargeId,
        request_id: it.requestId,
        created_at: it.createdAt ?? txNowIso,
        organization_id: it.organizationId,
        api_key_id: it.apiKeyId ?? null,
        model_id: it.modelId,
        channel_id: it.channelId ?? null,
        channel_key_id: it.channelKeyId ?? null,
        operation: it.operation,
        status: it.status,
        input_tokens: z(it.inputTokens),
        output_tokens: z(it.outputTokens),
        cache_read_tokens: z(it.cacheReadTokens),
        cache_write_5m_tokens: z(it.cacheWrite5mTokens),
        cache_write_1h_tokens: z(it.cacheWrite1hTokens),
        reasoning_tokens: z(it.reasoningTokens),
        media_units: z(it.mediaUnits),
        customer_currency: it.customerCurrency,
        customer_cost_atoms: `${it.customerCostAtoms}`,
        sub_deducted_atoms: `${subDed}`,
        grant_deducted_atoms: `${grantDed}`,
        cash_deducted_atoms: `${cashDed}`,
        supplier_currency: supplierCurrency,
        supplier_cost_atoms: `${supplierCostAtoms}`,
        supplier_cost_usd_atoms: `${supplierCostUsdAtoms}`,
        subsidy_atoms: z(it.subsidyAtoms),
        fx_rate_snapshot: it.fxRateSnapshot ?? null,
        pricing_snapshot: pricingSnapshotId !== null ? null : (it.pricingSnapshot ?? null),
        pricing_snapshot_id: pricingSnapshotId,
        member_user_id: it.memberUserId ?? null,
        response_id: it.responseId ?? null,
        latency_ms: Math.trunc(it.latencyMs ?? 0),
        ttft_ms: it.ttftMs !== null && it.ttftMs !== undefined ? Math.trunc(it.ttftMs) : null,
        error_code: it.errorCode ?? null,
      });
      itemResults[i] = {
        requestId: it.requestId,
        chargeId,
        organizationId: it.organizationId,
        status: "COMMITTED",
        subDeductedAtoms: subDed,
        grantDeductedAtoms: grantDed,
        cashDeductedAtoms: cashDed,
      };
    }

    const inserted: B.StrRow<"id">[] =
      await tx`INSERT INTO public.usage_charges ${tx(chargeRows)} ON CONFLICT DO NOTHING RETURNING id`;
    if (inserted.length !== chargeRows.length) {
      if (inserted.length === 0) {
        const reqIdArr = uuids(
          tx,
          chunk.map((i) => i.requestId),
        );
        const exRows: ExR[] =
          await tx`SELECT request_id, id, sub_deducted_atoms::text, grant_deducted_atoms::text, cash_deducted_atoms::text FROM public.usage_charges WHERE request_id = ANY(${reqIdArr})`;
        const existingByReq = new Map(exRows.map((r) => [r.request_id, r]));
        if (existingByReq.size === chunk.length) {
          const orgSnapshots = new Map<string, B.HydratedOrgBalance>();
          for (const orgId of sortedOrgIds) {
            orgSnapshots.set(orgId, buildOrgSnapshot(orgCtxs.get(orgId)!, txNowMs, true));
          }
          return {
            items: chunk.map((it) => exRes(it, existingByReq.get(it.requestId)!)),
            orgSnapshots,
            keySpendSnapshots: new Map<string, B.HydratedKeySpend>(),
            memberAllocationSnapshots: new Map<string, B.HydratedMemberAllocation>(),
          };
        }
      }
      throw new BatchConflictRetryError();
    }

    const dSubs = [...orgCtxs.values()].flatMap((c) =>
      c.sub && c.sub.rem !== c.sub.init ? [c.sub] : [],
    );
    const dGrants = [...orgCtxs.values()].flatMap((c) => c.grants.filter((g) => g.rem !== g.init));
    const [wIds, wCash, wVers]: [string[], bigint[], bigint[]] = [[], [], []];
    const [
      tIds,
      tOrgIds,
      tIdems,
      tCurs,
      tSubD,
      tGrantD,
      tCashD,
      tGbJson,
      tSubIdTxt,
      tRefId,
      tBatchCount,
      tBatchReqIdsJson,
      tVers,
    ]: [
      string[],
      string[],
      string[],
      string[],
      bigint[],
      bigint[],
      bigint[],
      string[],
      string[],
      string[],
      number[],
      string[],
      bigint[],
    ] = [[], [], [], [], [], [], [], [], [], [], [], [], []];

    for (const orgId of sortedOrgIds) {
      const c = orgCtxs.get(orgId)!;
      if (c.ded[0] + c.ded[1] + c.ded[2] === 0n) continue;
      c.w.balanceVersion += 1n;
      wIds.push(orgId);
      wCash.push(c.w.cashAtoms);
      wVers.push(c.w.balanceVersion);
      const gb: WalletTransactionGrantBreakdownItem[] = [...c.gDeltas.entries()]
        .sort(([a], [b]) => B.cmpAsc(a, b))
        .map(([grant_id, d]) => ({ grant_id, delta_atoms: `${-d}` }));
      const txId = fastUuidV7();
      tIds.push(txId);
      tOrgIds.push(orgId);
      tIdems.push(`ub:${txEpochMin}:${c.subId ?? "0"}`);
      tCurs.push(c.w.currency);
      tSubD.push(-c.ded[0]);
      tGrantD.push(-c.ded[1]);
      tCashD.push(-c.ded[2]);
      tGbJson.push(JSON.stringify(gb));
      tSubIdTxt.push(c.subId ?? "");
      tRefId.push(c.reqIds[0] ?? txId);
      tBatchCount.push(Math.max(1, c.reqIds.length));
      tBatchReqIdsJson.push(JSON.stringify(c.reqIds.slice(0, 50)));
      tVers.push(c.w.balanceVersion);
    }

    if (tIds.length > 0) {
      const sIds = dSubs.map((s) => s.id);
      const sRem = dSubs.map((s) => s.rem);
      const gIds = dGrants.map((g) => g.id);
      const gRem = dGrants.map((g) => g.rem);
      await tx`
        WITH
        upd_sub AS (
          UPDATE public.subscriptions AS s
          SET remaining_atoms = v.rem, updated_at = now()
          FROM UNNEST(${uuids(tx, sIds)}, ${bigs(tx, sRem)}) AS v(id, rem)
          WHERE s.id = v.id
        ),
        upd_grant AS (
          UPDATE public.wallet_grants AS g
          SET remaining_atoms = v.rem
          FROM UNNEST(${uuids(tx, gIds)}, ${bigs(tx, gRem)}) AS v(id, rem)
          WHERE g.id = v.id
        ),
        upd_wal AS (
          UPDATE public.wallets AS w
          SET cash_atoms = v.cash, balance_version = v.ver, updated_at = now()
          FROM UNNEST(${uuids(tx, wIds)}, ${bigs(tx, wCash)}, ${bigs(tx, wVers)}) AS v(id, cash, ver)
          WHERE w.organization_id = v.id
        )
        INSERT INTO public.wallet_transactions (
          id, organization_id, idempotency_key, kind, currency,
          sub_delta_atoms, grant_delta_atoms, cash_delta_atoms,
          grant_breakdown, subscription_id, reference_type, reference_id,
          batch_count, batch_request_ids, balance_version
        )
        SELECT
          v.id, v.org_id, v.idem, 'USAGE_BATCH', v.cur,
          v.sub_d, v.grant_d, v.cash_d,
          v.gb_txt::jsonb, NULLIF(v.sub_id_txt, '')::uuid, 'usage_batch', v.ref_id,
          v.batch_cnt,
          ARRAY(SELECT jsonb_array_elements_text(v.req_ids_json::jsonb)),
          v.ver
        FROM UNNEST(
          ${uuids(tx, tIds)},
          ${uuids(tx, tOrgIds)},
          ${tx.array(tIdems, "TEXT")},
          ${tx.array(tCurs, "TEXT")},
          ${bigs(tx, tSubD)},
          ${bigs(tx, tGrantD)},
          ${bigs(tx, tCashD)},
          ${tx.array(tGbJson, "TEXT")},
          ${tx.array(tSubIdTxt, "TEXT")},
          ${tx.array(tRefId, "TEXT")},
          ${tx.array(tBatchCount, "INTEGER")},
          ${tx.array(tBatchReqIdsJson, "TEXT")},
          ${bigs(tx, tVers)}
        ) AS v(id, org_id, idem, cur, sub_d, grant_d, cash_d, gb_txt, sub_id_txt, ref_id, batch_cnt, req_ids_json, ver)
        ON CONFLICT (organization_id, idempotency_key) WHERE kind = 'USAGE_BATCH'
        DO UPDATE SET
          sub_delta_atoms = public.wallet_transactions.sub_delta_atoms + EXCLUDED.sub_delta_atoms,
          grant_delta_atoms = public.wallet_transactions.grant_delta_atoms + EXCLUDED.grant_delta_atoms,
          cash_delta_atoms = public.wallet_transactions.cash_delta_atoms + EXCLUDED.cash_delta_atoms,
          batch_count = public.wallet_transactions.batch_count + EXCLUDED.batch_count,
          batch_request_ids = (public.wallet_transactions.batch_request_ids || EXCLUDED.batch_request_ids)[1:50],
          grant_breakdown = CASE
            WHEN public.wallet_transactions.grant_breakdown = '[]'::jsonb THEN EXCLUDED.grant_breakdown
            WHEN EXCLUDED.grant_breakdown = '[]'::jsonb THEN public.wallet_transactions.grant_breakdown
            ELSE (
              SELECT coalesce(
                jsonb_agg(
                  jsonb_build_object('grant_id', merged.gid, 'delta_atoms', merged.total::text)
                  ORDER BY merged.gid
                ),
                '[]'::jsonb
              )
              FROM (
                SELECT
                  e->>'grant_id' AS gid,
                  sum((e->>'delta_atoms')::bigint) AS total
                FROM jsonb_array_elements(
                  public.wallet_transactions.grant_breakdown || EXCLUDED.grant_breakdown
                ) AS e
                GROUP BY e->>'grant_id'
              ) AS merged
            )
          END,
          balance_version = GREATEST(public.wallet_transactions.balance_version, EXCLUDED.balance_version)
      `;
    }

    const keySpendSnapshots = new Map<string, B.HydratedKeySpend>();
    if (keyDeltas.size) {
      const ds = [...keyDeltas.values()].sort(
        (a, b) => B.cmpAsc(a.apiKeyId, b.apiKeyId) || B.cmpAsc(a.windowKey, b.windowKey),
      );
      const kIds = ds.map((d) => d.apiKeyId);
      const kWks = ds.map((d) => d.windowKey);
      const kCurs = ds.map((d) => d.currency);
      const kDels = ds.map((d) => d.delta);
      const kRows: KeyR[] =
        await tx`INSERT INTO public.api_key_spend_buckets (api_key_id, window_key, currency, spent_atoms, spend_version) SELECT v.kid, v.wk, v.cur, v.del, 1 FROM UNNEST(${uuids(tx, kIds)}, ${tx.array(kWks, "TEXT")}, ${tx.array(kCurs, "TEXT")}, ${bigs(tx, kDels)}) AS v(kid, wk, cur, del) ON CONFLICT (api_key_id, window_key) DO UPDATE SET spent_atoms = public.api_key_spend_buckets.spent_atoms + EXCLUDED.spent_atoms, spend_version = public.api_key_spend_buckets.spend_version + 1, updated_at = now() RETURNING api_key_id, window_key, currency, spent_atoms::text, spend_version::text`;
      for (const b of kRows) {
        const snap: B.HydratedKeySpend = {
          apiKeyId: b.api_key_id,
          windowKey: b.window_key,
          currency: b.currency,
          spentAtoms: B.toBigInt(b.spent_atoms, "s"),
          spendVersion: B.toBigInt(b.spend_version, "v"),
        };
        B.assertLuaSafeAtoms(snap.spentAtoms, "spentAtoms");
        keySpendSnapshots.set(ksId(snap.apiKeyId, snap.windowKey), snap);
      }
    }
    const memberAllocationSnapshots = new Map<string, B.HydratedMemberAllocation>();
    if (memberDeltas.size) {
      const mds = [...memberDeltas.values()].sort(
        (a, b) => B.cmpAsc(a.organizationId, b.organizationId) || B.cmpAsc(a.userId, b.userId),
      );
      const mOrgIds = mds.map((d) => d.organizationId);
      const mUserIds = mds.map((d) => d.userId);
      const mDels = mds.map((d) => d.delta);
      const mRows: MemberR[] = await tx`
        UPDATE public.enterprise_member_allocations AS a
        SET
          spent_atoms = a.spent_atoms + v.del,
          allocation_version = a.allocation_version + 1
        FROM UNNEST(${uuids(tx, mOrgIds)}, ${uuids(tx, mUserIds)}, ${bigs(tx, mDels)}) AS v(org_id, user_id, del)
        WHERE a.organization_id = v.org_id
          AND a.user_id = v.user_id
          AND a.revoked_at IS NULL
        RETURNING
          a.organization_id,
          a.user_id,
          a.currency,
          a.allocated_atoms::text,
          a.spent_atoms::text,
          a.allocation_version::text,
          CASE
            WHEN a.expires_at IS NULL THEN '0'
            ELSE CEIL(EXTRACT(EPOCH FROM a.expires_at) * 1000)::bigint::text
          END AS expires_at_ms
      `;
      for (const m of mRows) {
        const snap: B.HydratedMemberAllocation = {
          organizationId: m.organization_id,
          userId: m.user_id,
          currency: m.currency,
          allocatedAtoms: B.toBigInt(m.allocated_atoms, "al"),
          spentAtoms: B.toBigInt(m.spent_atoms, "sp"),
          allocationVersion: B.toBigInt(m.allocation_version, "av"),
          expiresAtMs: B.toNum(m.expires_at_ms, "exp"),
          revoked: false,
        };
        B.assertMemberAllocation(snap);
        memberAllocationSnapshots.set(maId(snap.organizationId, snap.userId), snap);
      }
      for (const md of mds) {
        const mk = maId(md.organizationId, md.userId);
        if (!memberAllocationSnapshots.has(mk)) {
          const snap = await readMemberAllocationInTx(tx, md.organizationId, md.userId);
          memberAllocationSnapshots.set(mk, snap);
        }
      }
    }

    const orgSnapshots = new Map<string, B.HydratedOrgBalance>();
    for (const orgId of sortedOrgIds) {
      orgSnapshots.set(orgId, buildOrgSnapshot(orgCtxs.get(orgId)!, txNowMs, false));
    }
    return { items: itemResults, orgSnapshots, keySpendSnapshots, memberAllocationSnapshots };
  });

  commitPricingSnapshotCache(db, newlyResolvedSnaps);
  return result;
}

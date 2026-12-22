import { fastUuidV7, type WalletTransactionGrantBreakdownItem } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import {
  hydrateKeySpend,
  hydrateMemberAllocation,
  hydrateOrgBalance,
  readMemberAllocationInTx,
  readOrgBalancesInTx,
} from "./hydration.ts";
import * as B from "./types.ts";
import { type LockedWallet, lockWalletsAsc } from "./wallet-mutations.ts";

class BatchConflictRetryError extends Error {
  constructor() {
    super("Concurrent usage_charges duplicate");
  }
}

type ExR = B.StrRow<
  "request_id" | "id" | "sub_deducted_atoms" | "grant_deducted_atoms" | "cash_deducted_atoms"
>;
type BuckR = B.StrRow<"id" | "organization_id" | "remaining_atoms">;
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
type Buck = { id: string; rem: bigint; init: bigint };
type OrgCtx = {
  w: LockedWallet;
  sub?: Buck;
  grants: Buck[];
  subId: string | null;
  ded: [bigint, bigint, bigint];
  gDeltas: Map<string, bigint>;
  reqIds: string[];
};

const ksId = (k: string, w: string) => `${k}:${w}`;
const maId = (orgId: string, userId: string) => `${orgId}:${userId}`;
const z = (v?: bigint) => (v ?? 0n).toString();
const uuids = (tx: SQL, xs: string[]) => tx.array(xs, "UUID");
const bigs = (tx: SQL, xs: bigint[]) => tx.array(xs.map(String), "BIGINT");
const mergeOrg = (m: Map<string, B.HydratedOrgBalance>, s: B.HydratedOrgBalance) => {
  const c = m.get(s.organizationId);
  if (
    !c ||
    s.balanceVersion > c.balanceVersion ||
    (s.balanceVersion === c.balanceVersion && s.hydratedAsOfMs > c.hydratedAsOfMs)
  )
    m.set(s.organizationId, s);
};
const exRes = (i: B.SettlementItem, ex: ExR): B.SettlementItemResult => ({
  requestId: i.requestId,
  chargeId: ex.id,
  organizationId: i.organizationId,
  status: "ALREADY_SETTLED",
  subDeductedAtoms: B.toBigInt(ex.sub_deducted_atoms, "s"),
  grantDeductedAtoms: B.toBigInt(ex.grant_deducted_atoms, "g"),
  cashDeductedAtoms: B.toBigInt(ex.cash_deducted_atoms, "c"),
});

async function settleChunkInTx(
  db: SQL,
  chunk: readonly B.SettlementItem[],
): Promise<B.SettlementResult> {
  return db.begin("isolation level read committed", async (tx) => {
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
    const [clk]: B.StrRow<"now_iso">[] =
      await tx`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now_iso`;
    const txNowIso = clk!.now_iso;

    const orgCtxs = new Map<string, OrgCtx>();
    for (const [orgId, w] of await lockWalletsAsc(tx, sortedOrgIds))
      orgCtxs.set(orgId, {
        w,
        grants: [],
        subId: null,
        ded: [0n, 0n, 0n],
        gDeltas: new Map(),
        reqIds: [],
      });
    for (const i of chunk)
      if (orgCtxs.get(i.organizationId)!.w.currency !== i.customerCurrency)
        throw new B.BillingError("CURRENCY_MISMATCH", "Currency mismatch", 409);

    const reqIdArr = uuids(
      tx,
      chunk.map((i) => i.requestId),
    );
    const exRows: ExR[] =
      await tx`SELECT request_id, id, sub_deducted_atoms::text, grant_deducted_atoms::text, cash_deducted_atoms::text FROM public.usage_charges WHERE request_id = ANY(${reqIdArr})`;
    const existingByReq = new Map(exRows.map((r) => [r.request_id, r]));
    const subRows: BuckR[] =
      await tx`SELECT id, organization_id, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ANY(${orgIdArr}) AND status = 'ACTIVE' AND period_end > now() ORDER BY organization_id ASC, id ASC FOR UPDATE`;
    for (const r of subRows) {
      const rem = B.toBigInt(r.remaining_atoms, "sr");
      orgCtxs.get(r.organization_id)!.sub = { id: r.id, rem, init: rem };
    }
    const grRows: BuckR[] =
      await tx`SELECT id, organization_id, remaining_atoms::text FROM public.wallet_grants WHERE organization_id = ANY(${orgIdArr}) AND remaining_atoms > 0 AND (expires_at IS NULL OR expires_at > now()) ORDER BY organization_id ASC, expires_at ASC NULLS LAST, id ASC FOR UPDATE`;
    for (const r of grRows) {
      const rem = B.toBigInt(r.remaining_atoms, "gr");
      orgCtxs.get(r.organization_id)!.grants.push({ id: r.id, rem, init: rem });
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
      const ex = existingByReq.get(it.requestId);
      if (ex) {
        itemResults[i] = exRes(it, ex);
        continue;
      }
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
        pricing_snapshot: it.pricingSnapshot ?? null,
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

    if (chargeRows.length > 0) {
      const inserted: B.StrRow<"id">[] =
        await tx`INSERT INTO public.usage_charges ${tx(chargeRows)} ON CONFLICT DO NOTHING RETURNING id`;
      if (inserted.length !== chargeRows.length) throw new BatchConflictRetryError();
      const dSubs = [...orgCtxs.values()].flatMap((c) =>
        c.sub && c.sub.rem !== c.sub.init ? [c.sub] : [],
      );
      if (dSubs.length) {
        const sIds = dSubs.map((s) => s.id);
        const sRem = dSubs.map((s) => s.rem);
        await tx`UPDATE public.subscriptions AS s SET remaining_atoms = v.rem, updated_at = now() FROM UNNEST(${uuids(tx, sIds)}, ${bigs(tx, sRem)}) AS v(id, rem) WHERE s.id = v.id`;
      }
      const dGrants = [...orgCtxs.values()].flatMap((c) =>
        c.grants.filter((g) => g.rem !== g.init),
      );
      if (dGrants.length) {
        const gIds = dGrants.map((g) => g.id);
        const gRem = dGrants.map((g) => g.rem);
        await tx`UPDATE public.wallet_grants AS g SET remaining_atoms = v.rem FROM UNNEST(${uuids(tx, gIds)}, ${bigs(tx, gRem)}) AS v(id, rem) WHERE g.id = v.id`;
      }
      const [wIds, wCash, wVers]: [string[], bigint[], bigint[]] = [[], [], []];
      const txRows: Record<string, unknown>[] = [];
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
        txRows.push({
          id: txId,
          organization_id: orgId,
          idempotency_key: `usage_batch:${orgId}:${B.sha256Hex([...c.reqIds].sort().join(","))}`,
          kind: "USAGE_BATCH",
          currency: c.w.currency,
          sub_delta_atoms: `${-c.ded[0]}`,
          grant_delta_atoms: `${-c.ded[1]}`,
          cash_delta_atoms: `${-c.ded[2]}`,
          grant_breakdown: gb,
          subscription_id: c.subId,
          reference_type: "usage_batch",
          reference_id: c.reqIds[0] ?? txId,
          balance_version: `${c.w.balanceVersion}`,
        });
      }
      if (txRows.length) {
        await tx`UPDATE public.wallets AS w SET cash_atoms = v.cash, balance_version = v.ver, updated_at = now() FROM UNNEST(${uuids(tx, wIds)}, ${bigs(tx, wCash)}, ${bigs(tx, wVers)}) AS v(id, cash, ver) WHERE w.organization_id = v.id`;
        await tx`INSERT INTO public.wallet_transactions ${tx(txRows)}`;
      }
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
    const orgSnapshots = new Map(
      (await readOrgBalancesInTx(tx, sortedOrgIds)).map((s) => [s.organizationId, s]),
    );
    return { items: itemResults, orgSnapshots, keySpendSnapshots, memberAllocationSnapshots };
  });
}

async function resolveSingleError(
  db: SQL,
  item: B.SettlementItem,
  error: unknown,
): Promise<B.SettlementResult> {
  const [orgSnapshots, keySpendSnapshots, memberAllocationSnapshots] = [
    new Map<string, B.HydratedOrgBalance>(),
    new Map<string, B.HydratedKeySpend>(),
    new Map<string, B.HydratedMemberAllocation>(),
  ];
  const [pgCode, pgCon] = [B.extractPgCode(error), B.extractPgProp(error, "constraint")];
  const orgSnap = await hydrateOrgBalance(db, item.organizationId).catch(() => null);
  if (orgSnap) orgSnapshots.set(orgSnap.organizationId, orgSnap);
  if (
    error instanceof BatchConflictRetryError ||
    (pgCode === "23505" && (!pgCon || pgCon.includes("request_id")))
  ) {
    const [ex]: ExR[] =
      await db`SELECT request_id, id, sub_deducted_atoms::text, grant_deducted_atoms::text, cash_deducted_atoms::text FROM public.usage_charges WHERE request_id = ${item.requestId}::uuid`;
    if (ex) {
      const ks =
        item.apiKeyId && item.spendWindowKey
          ? await hydrateKeySpend(db, item.apiKeyId, item.spendWindowKey).catch(() => null)
          : null;
      if (ks) keySpendSnapshots.set(ksId(ks.apiKeyId, ks.windowKey), ks);
      const ma = item.memberUserId
        ? await hydrateMemberAllocation(db, item.organizationId, item.memberUserId).catch(
            () => null,
          )
        : null;
      if (ma) memberAllocationSnapshots.set(maId(ma.organizationId, ma.userId), ma);
      return {
        items: [exRes(item, ex)],
        orgSnapshots,
        keySpendSnapshots,
        memberAllocationSnapshots,
      };
    }
  }
  return {
    items: [
      {
        requestId: item.requestId,
        chargeId: null,
        organizationId: item.organizationId,
        status: "ERROR",
        subDeductedAtoms: 0n,
        grantDeductedAtoms: 0n,
        cashDeductedAtoms: 0n,
        errorCode: pgCode ?? (error instanceof B.BillingError ? error.code : "SETTLEMENT_ERROR"),
        error: error instanceof Error ? error.message : String(error),
      },
    ],
    orgSnapshots,
    keySpendSnapshots,
    memberAllocationSnapshots,
  };
}

async function settleRecursive(
  db: SQL,
  chunk: readonly B.SettlementItem[],
  retries = 0,
): Promise<B.SettlementResult> {
  try {
    return await settleChunkInTx(db, chunk);
  } catch (error) {
    if (B.extractPgCode(error) === "40001" && retries < 3)
      return settleRecursive(db, chunk, retries + 1);
    if (chunk.length === 1) return resolveSingleError(db, chunk[0]!, error);
    const mid = Math.floor(chunk.length / 2);
    const [left, right] = [
      await settleRecursive(db, chunk.slice(0, mid)),
      await settleRecursive(db, chunk.slice(mid)),
    ];
    for (const s of right.orgSnapshots.values()) mergeOrg(left.orgSnapshots, s);
    for (const [k, s] of right.keySpendSnapshots) {
      const c = left.keySpendSnapshots.get(k);
      if (!c || s.spendVersion > c.spendVersion) left.keySpendSnapshots.set(k, s);
    }
    for (const [k, s] of right.memberAllocationSnapshots) {
      const c = left.memberAllocationSnapshots.get(k);
      if (
        !c ||
        s.allocationVersion > c.allocationVersion ||
        (s.allocationVersion === c.allocationVersion && s.revoked && !c.revoked)
      )
        left.memberAllocationSnapshots.set(k, s);
    }
    return {
      items: [...left.items, ...right.items],
      orgSnapshots: left.orgSnapshots,
      keySpendSnapshots: left.keySpendSnapshots,
      memberAllocationSnapshots: left.memberAllocationSnapshots,
    };
  }
}

export async function settleChargeBatch(
  db: SQL,
  items: readonly B.SettlementItem[],
): Promise<B.SettlementResult> {
  if (!items.length)
    return {
      items: [],
      orgSnapshots: new Map(),
      keySpendSnapshots: new Map(),
      memberAllocationSnapshots: new Map(),
    };
  const seen = new Set<string>();
  const unique = items.filter((i) => !seen.has(i.requestId) && (seen.add(i.requestId), true));
  const res = await settleRecursive(db, unique);
  if (unique.length === items.length) return res;
  const firstUsed = new Set<string>();
  const byReq = new Map(unique.map((u, idx) => [u.requestId, res.items[idx]!]));
  return {
    ...res,
    items: items.map((it) => {
      const r = byReq.get(it.requestId)!;
      if (!firstUsed.has(it.requestId)) {
        firstUsed.add(it.requestId);
        return r;
      }
      return {
        ...r,
        status: r.status === "ERROR" ? ("ERROR" as const) : ("ALREADY_SETTLED" as const),
      };
    }),
  };
}

function hashLane(orgId: string, lanes: number): number {
  let h = 2166136261;
  for (let i = 0; i < orgId.length; i++) h = Math.imul(h ^ orgId.charCodeAt(i), 16777619);
  return (h >>> 0) % lanes;
}

export function createSettlementBatcher(
  db: SQL,
  qg: B.QuotaGuard | null,
  opts?: B.SettlementBatcherOptions,
): B.SettlementBatcher {
  const laneCount = Math.max(1, Math.trunc(opts?.lanes ?? 4));
  const lowMs = Math.max(0, Math.trunc(opts?.lowLoadFlushMs ?? 1));
  const highMs = Math.max(lowMs, Math.trunc(opts?.highLoadFlushMs ?? 3));
  const highThr = Math.max(2, Math.trunc(opts?.highLoadThreshold ?? 16));
  const maxBatch = Math.max(1, Math.trunc(opts?.maxBatchSize ?? 256));
  type Ent = {
    item: B.SettlementItem;
    resolve: (r: B.SettlementItemResult) => void;
    reject: (e: unknown) => void;
  };
  type Lane = { q: Ent[]; t: ReturnType<typeof setTimeout> | null; run: Promise<void> | null };
  const lanes: Lane[] = Array.from({ length: laneCount }, () => ({ q: [], t: null, run: null }));

  const stopT = (l: Lane) => {
    if (l.t) {
      clearTimeout(l.t);
      l.t = null;
    }
  };
  const schedule = (l: Lane) => {
    if (l.run || !l.q.length) return;
    if (l.q.length >= maxBatch) {
      stopT(l);
      start(l);
    } else if (!l.t)
      l.t = setTimeout(
        () => {
          l.t = null;
          start(l);
        },
        l.q.length >= highThr ? highMs : lowMs,
      );
  };
  const start = (l: Lane) => {
    if (l.run || !l.q.length) return;
    l.run = (async () => {
      while (l.q.length) {
        const batch = l.q.splice(0, maxBatch);
        try {
          const items = batch.map((e) => e.item);
          const res = await settleChargeBatch(db, items);
          if (qg) {
            const syncs: B.SyncSettleRequest[] = [];
            const tasks: Promise<unknown>[] = [];
            for (const it of items) {
              const orgBalance = res.orgSnapshots.get(it.organizationId);
              if (!orgBalance)
                tasks.push(
                  Promise.resolve().then(() => qg.releaseHold(it.organizationId, it.requestId)),
                );
              else {
                const k =
                  it.apiKeyId && it.spendWindowKey ? ksId(it.apiKeyId, it.spendWindowKey) : "";
                const m = it.memberUserId
                  ? (res.memberAllocationSnapshots.get(maId(it.organizationId, it.memberUserId)) ??
                    null)
                  : null;
                syncs.push({
                  organizationId: it.organizationId,
                  requestId: it.requestId,
                  orgBalance,
                  keySpend: k ? (res.keySpendSnapshots.get(k) ?? null) : null,
                  ...(m ? { memberAllocation: m } : {}),
                });
              }
            }
            if (syncs.length) tasks.push(Promise.resolve().then(() => qg.syncSettleBatch(syncs)));
            for (const s of await Promise.allSettled(tasks))
              if (s.status === "rejected")
                console.error(
                  JSON.stringify({
                    service: "billing",
                    event: "redis_sync_failed",
                    error: s.reason instanceof Error ? s.reason.message : String(s.reason),
                  }),
                );
          }
          batch.forEach((e, i) => e.resolve(res.items[i]!));
        } catch (e) {
          batch.forEach((ent) => ent.reject(e));
        }
      }
    })().finally(() => {
      l.run = null;
      schedule(l);
    });
  };
  return {
    submit: (item) =>
      new Promise((resolve, reject) => {
        const l = lanes[hashLane(item.organizationId, laneCount)]!;
        l.q.push({ item, resolve, reject });
        schedule(l);
      }),
    async drain() {
      for (;;) {
        const wait: Promise<void>[] = [];
        for (const l of lanes) {
          stopT(l);
          start(l);
          if (l.run) wait.push(l.run);
        }
        if (!wait.length) return;
        await Promise.all(wait);
      }
    },
  };
}

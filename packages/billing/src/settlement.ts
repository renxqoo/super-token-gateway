import type { SQL } from "bun";
import { hydrateKeySpend, hydrateMemberAllocation, hydrateOrgBalance } from "./hydration.ts";
import {
  BatchConflictRetryError,
  type ExR,
  exRes,
  ksId,
  maId,
  settleChunkInTx,
} from "./settlement-tx.ts";
import * as B from "./types.ts";

const mergeOrg = (m: Map<string, B.HydratedOrgBalance>, s: B.HydratedOrgBalance) => {
  const c = m.get(s.organizationId);
  if (
    !c ||
    s.balanceVersion > c.balanceVersion ||
    (s.balanceVersion === c.balanceVersion && s.hydratedAsOfMs > c.hydratedAsOfMs)
  )
    m.set(s.organizationId, s);
};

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
  type Lane = {
    q: Ent[];
    t: ReturnType<typeof setTimeout> | null;
    highArmed: boolean;
    armedAtMs: number;
    run: Promise<void> | null;
  };
  const lanes: Lane[] = Array.from({ length: laneCount }, () => ({
    q: [],
    t: null,
    highArmed: false,
    armedAtMs: 0,
    run: null,
  }));

  const stopT = (l: Lane) => {
    if (l.t) {
      clearTimeout(l.t);
      l.t = null;
    }
    l.highArmed = false;
  };
  const armTimer = (l: Lane, delayMs: number, highArmed: boolean) => {
    l.highArmed = highArmed;
    l.t = setTimeout(() => {
      l.t = null;
      l.highArmed = false;
      start(l);
    }, delayMs);
  };
  const schedule = (l: Lane) => {
    if (l.run || !l.q.length) return;
    if (l.q.length >= maxBatch) {
      stopT(l);
      start(l);
    } else if (!l.t) {
      const high = l.q.length >= highThr;
      l.armedAtMs = Date.now();
      armTimer(l, high ? highMs : lowMs, high);
    } else if (!l.highArmed && highMs > lowMs && l.q.length >= highThr) {
      clearTimeout(l.t);
      const elapsed = Date.now() - l.armedAtMs;
      const remaining = Math.max(1, highMs - elapsed);
      armTimer(l, remaining, true);
    }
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
            for (let i = 0; i < items.length; i++) {
              const it = items[i]!;
              const itemRes = res.items[i];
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
                const actualCostAtoms = itemRes?.status === "COMMITTED" ? it.customerCostAtoms : 0n;
                const actualTokens =
                  itemRes?.status === "COMMITTED"
                    ? (it.inputTokens ?? 0n) +
                      (it.outputTokens ?? 0n) +
                      (it.cacheReadTokens ?? 0n) +
                      (it.cacheWrite5mTokens ?? 0n) +
                      (it.cacheWrite1hTokens ?? 0n) +
                      (it.reasoningTokens ?? 0n)
                    : 0n;
                syncs.push({
                  organizationId: it.organizationId,
                  requestId: it.requestId,
                  orgBalance,
                  keySpend: k ? (res.keySpendSnapshots.get(k) ?? null) : null,
                  actualCostAtoms,
                  actualTokens,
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
        if (!wait.length) {
          await qg?.releaseIdleEscrowLeases?.().catch(() => undefined);
          return;
        }
        await Promise.all(wait);
      }
    },
  };
}

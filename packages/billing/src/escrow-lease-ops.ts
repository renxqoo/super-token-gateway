import type { BillingLuaScriptName } from "./lua-scripts.ts";
import {
  type LuaRunner,
  type NormalizedReserve,
  type OrgKeysFn,
  type SyncSettleEntry,
  parseOrgSyncSettleReply,
  prepareOrgSyncSettlePayload,
  runRenewHoldBatch,
} from "./quota-redis-batch.ts";
import * as B from "./types.ts";

export const MAX_LEASE_TARGET = 1_000_000_000_000_000n;
export const LEASE_SAFETY_MARGIN_MS = 500;
export const LEASE_RENEW_THRESHOLD_MS = 4_000;
export const LEASE_TARGET_MULTIPLIER = 512n;

export type EscrowLease = {
  readonly leaseId: string;
  readonly leaseKey: string;
  readonly orgId: string;
  readonly apiKeyId: string;
  readonly windowKey: string;
  readonly windowEndMs: number;
  readonly gwId: string;
  readonly minBal: bigint;
  readonly orgMaxConc: number;
  readonly localMaxConc: number;
  readonly spendLimitAtoms: bigint | null;
  readonly targetAtoms: bigint;
  readonly keyHashes: Set<string>;
  readonly pendingOps: Set<Promise<unknown>>;
  redisReservedAtoms: bigint;
  remainingAtoms: bigint;
  inFlightAtoms: bigint;
  inFlightCount: number;
  balanceVersion: bigint;
  configEpoch: number;
  orgNextExpiryMs: number;
  localExpiresAtMs: number;
  lastActivityMs: number;
  invalidated: boolean;
  releasing: boolean;
  gone: boolean;
  releasePromise: Promise<void> | null;
};

export type LocalHold = {
  readonly lease: EscrowLease;
  readonly orgId: string;
  readonly requestId: string;
  holdAtoms: bigint;
  expiresAtMs: number;
};

export type EscrowOpsCtx = {
  readonly prefix: string;
  readonly leaseTtlMs: number;
  readonly settleRunLua: LuaRunner;
  readonly settleLuaFlag: (
    name: BillingLuaScriptName,
    keys: readonly string[],
    args: readonly (string | number)[],
  ) => Promise<boolean>;
  readonly orgKeys: OrgKeysFn;
  readonly activeLeases: Map<string, EscrowLease>;
  readonly drainingLeases: Set<EscrowLease>;
  readonly localHolds: Map<string, LocalHold>;
  readonly trackPendingOp: <T>(lease: EscrowLease, p: Promise<T>) => Promise<T>;
  readonly releaseLeaseInRedis: (lease: EscrowLease) => Promise<void>;
  readonly shrinkUnusedLeaseAtoms: (lease: EscrowLease) => Promise<void>;
  readonly ensureIdleTimer: () => void;
  readonly maybeStopIdleTimer: () => void;
};

export function isReserveEscrowEligible(
  req: B.ReserveRequest,
  n: NormalizedReserve,
  revokedHashes: ReadonlyMap<string, number> | ReadonlySet<string>,
): boolean {
  if (
    n.orgRpmLimit > 0 ||
    n.orgTpmLimit > 0n ||
    n.rpmLimit > 0 ||
    n.tpmLimit > 0n ||
    n.keyMaxConc > 0 ||
    n.orgModelMaxConc > 0 ||
    n.orgModelRpmLimit > 0 ||
    n.orgModelTpmLimit > 0n ||
    n.keyModelMaxConc > 0 ||
    n.keyModelRpmLimit > 0 ||
    n.keyModelTpmLimit > 0n ||
    n.memberUserId !== ""
  ) {
    return false;
  }
  if ((n.orgMaxConc > 0 && n.orgMaxConc < 128) || n.maxEst <= 0n) return false;
  return !(req.keyHash && revokedHashes.has(req.keyHash));
}

export function isLeaseParamsCompatible(
  lease: EscrowLease,
  n: NormalizedReserve,
  nowMs: number,
): boolean {
  if (lease.invalidated || lease.gone || lease.releasing) return false;
  if (nowMs + LEASE_SAFETY_MARGIN_MS >= lease.localExpiresAtMs) return false;
  if (n.minBal > lease.minBal) return false;
  if (
    n.spendLimit !== null &&
    (lease.spendLimitAtoms === null || n.spendLimit < lease.spendLimitAtoms)
  ) {
    return false;
  }
  return n.orgMaxConc === 0 || (lease.localMaxConc > 0 && n.orgMaxConc >= lease.orgMaxConc);
}

export function canUseEscrowLease(
  lease: EscrowLease,
  req: B.ReserveRequest,
  n: NormalizedReserve,
  nowMs: number,
  subReady: boolean,
  verifiedKeyHashes: ReadonlySet<string>,
): boolean {
  if (!isLeaseParamsCompatible(lease, n, nowMs)) return false;
  if (lease.remainingAtoms < n.maxEst) return false;
  if (lease.localMaxConc > 0 && lease.inFlightCount + 1 > lease.localMaxConc) return false;
  return !(req.keyHash && (!subReady || !verifiedKeyHashes.has(req.keyHash)));
}

export function computeWindowEndMs(windowKey: string): number {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(windowKey);
  if (dm) return Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]) + 1);
  const mm = /^(\d{4})-(\d{2})$/.exec(windowKey);
  if (mm) return Date.UTC(Number(mm[1]), Number(mm[2]), 1);
  return 0;
}

export function makeLeaseKey(n: NormalizedReserve): string {
  return n.spendLimit !== null && n.apiKeyId
    ? `${n.orgId}\0${n.apiKeyId}\0${n.windowKey}`
    : `${n.orgId}\0\0`;
}

export function computeTargetAtoms(maxEst: bigint): bigint {
  const raw = maxEst * LEASE_TARGET_MULTIPLIER;
  return raw > MAX_LEASE_TARGET ? MAX_LEASE_TARGET : raw;
}

export function buildAcquireLeaseArgs(
  prefix: string,
  n: NormalizedReserve,
  lid: string,
  gwId: string,
  target: bigint,
  leaseTtlMs: number,
  isTopUp: boolean,
): string[] {
  return [
    prefix,
    n.orgId,
    lid,
    gwId,
    `${target}`,
    `${n.maxEst}`,
    `${n.minBal}`,
    `${n.orgMaxConc}`,
    `${leaseTtlMs}`,
    n.spendLimit !== null ? n.apiKeyId : "",
    `${n.spendLimit ?? -1n}`,
    n.explicitWindowKey ? n.windowKey : "",
    `${n.explicitWindowKey ? n.winExpSec : 0}`,
    n.spendWindow ?? "",
    isTopUp ? "1" : "0",
  ];
}

export function buildEscrowLeaseRecord(input: {
  readonly leaseId: string;
  readonly leaseKey: string;
  readonly n: NormalizedReserve;
  readonly gwId: string;
  readonly targetAtoms: bigint;
  readonly granted: bigint;
  readonly windowKey: string;
  readonly localMaxConc: number;
  readonly balanceVersion: bigint;
  readonly configEpoch: number;
  readonly localExpiresAtMs: number;
  readonly localNow: number;
  readonly initialKeyHash: string;
}): EscrowLease {
  return {
    leaseId: input.leaseId,
    leaseKey: input.leaseKey,
    orgId: input.n.orgId,
    apiKeyId: input.windowKey !== "" ? input.n.apiKeyId : "",
    windowKey: input.windowKey,
    windowEndMs: input.windowKey !== "" ? computeWindowEndMs(input.windowKey) : 0,
    gwId: input.gwId,
    minBal: input.n.minBal,
    orgMaxConc: input.n.orgMaxConc,
    localMaxConc: input.localMaxConc,
    spendLimitAtoms: input.n.spendLimit,
    targetAtoms: input.targetAtoms,
    keyHashes: new Set(input.initialKeyHash ? [input.initialKeyHash] : []),
    pendingOps: new Set(),
    redisReservedAtoms: input.granted,
    remainingAtoms: input.granted,
    inFlightAtoms: 0n,
    inFlightCount: 0,
    balanceVersion: input.balanceVersion,
    configEpoch: input.configEpoch,
    orgNextExpiryMs: 0,
    localExpiresAtMs: input.localExpiresAtMs,
    lastActivityMs: input.localNow,
    invalidated: false,
    releasing: false,
    gone: false,
    releasePromise: null,
  };
}

export function pruneBoundedMap<K, V>(
  map: Map<K, V>,
  maxEntries: number,
  isExpired: (value: V) => boolean,
): void {
  if (map.size < maxEntries) return;
  for (const [k, v] of map) if (isExpired(v)) map.delete(k);
  while (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function computeClampedTtl(lease: EscrowLease, desiredTtl: number, orgNextExp = 0): number {
  let ttl = Math.trunc(desiredTtl);
  const now = Date.now();
  const effOrgExp =
    orgNextExp > 0 && lease.orgNextExpiryMs > 0
      ? Math.min(orgNextExp, lease.orgNextExpiryMs)
      : orgNextExp > 0
        ? orgNextExp
        : lease.orgNextExpiryMs;
  if (effOrgExp > 0) ttl = Math.min(ttl, Math.max(0, effOrgExp - now));
  if (lease.windowEndMs > 0) ttl = Math.min(ttl, Math.max(0, lease.windowEndMs - now));
  return ttl;
}

export function execTopUpLocalHold(
  ctx: EscrowOpsCtx,
  orgId: string,
  requestId: string,
  deltaAtoms: bigint,
  topUpOpts?: B.TopUpHoldOptions,
): Promise<B.TopUpHoldResult> | null {
  const h = ctx.localHolds.get(requestId);
  if (!h || h.orgId !== orgId) return null;
  if (deltaAtoms === 0n) return Promise.resolve({ status: "OK", newHoldAtoms: h.holdAtoms });
  const lease = h.lease;
  const minBal = topUpOpts?.minBalanceAtoms ?? 0n;
  const spendLimit = topUpOpts?.spendLimitAtoms ?? null;
  const nowMs = Date.now();
  const spendOk =
    spendLimit === null ||
    (lease.windowKey !== "" &&
      lease.spendLimitAtoms !== null &&
      spendLimit >= lease.spendLimitAtoms);
  if (
    !lease.invalidated &&
    !lease.gone &&
    !lease.releasing &&
    nowMs + LEASE_SAFETY_MARGIN_MS < lease.localExpiresAtMs &&
    lease.remainingAtoms >= deltaAtoms &&
    minBal <= lease.minBal &&
    spendOk
  ) {
    lease.remainingAtoms -= deltaAtoms;
    lease.inFlightAtoms += deltaAtoms;
    h.holdAtoms += deltaAtoms;
    lease.lastActivityMs = nowMs;
    return Promise.resolve({ status: "OK", newHoldAtoms: h.holdAtoms });
  }
  if (lease.gone || lease.releasing) {
    return Promise.resolve({ status: "REJECT", reason: "HOLD_NOT_FOUND" });
  }
  return ctx.trackPendingOp(
    lease,
    ctx
      .settleRunLua("SHRINK_ESCROW_LEASE", ctx.orgKeys(orgId), [
        ctx.prefix,
        orgId,
        lease.leaseId,
        `${-deltaAtoms}`,
        `${minBal}`,
        spendLimit !== null ? `${spendLimit}` : "-1",
      ])
      .then((reply): B.TopUpHoldResult => {
        if (!Array.isArray(reply) || reply.length < 2) {
          throw new B.QuotaUnavailableError("Bad SHRINK_ESCROW_LEASE top-up reply");
        }
        const [st, det] = [String(reply[0]), String(reply[1] ?? "")];
        if (st === "OK") {
          lease.redisReservedAtoms += deltaAtoms;
          lease.inFlightAtoms += deltaAtoms;
          h.holdAtoms += deltaAtoms;
          lease.lastActivityMs = Date.now();
          return { status: "OK", newHoldAtoms: h.holdAtoms };
        }
        if (det === "HOLD_NOT_FOUND") {
          lease.gone = true;
          lease.invalidated = true;
          lease.remainingAtoms = 0n;
          lease.redisReservedAtoms = 0n;
          if (ctx.activeLeases.get(lease.leaseKey) === lease)
            ctx.activeLeases.delete(lease.leaseKey);
          ctx.drainingLeases.delete(lease);
          ctx.maybeStopIdleTimer();
        }
        return { status: "REJECT", reason: det as B.TopUpHoldRejectReason };
      }),
  );
}

export function execRenewLocalHold(
  ctx: EscrowOpsCtx,
  orgId: string,
  requestId: string,
  ttlMs: number,
): Promise<boolean> | null {
  const h = ctx.localHolds.get(requestId);
  if (!h || h.orgId !== orgId) return null;
  const lease = h.lease;
  if (lease.gone) return Promise.resolve(false);
  const nowMs = Date.now();
  h.expiresAtMs = nowMs + ttlMs;
  lease.lastActivityMs = nowMs;
  if (lease.invalidated || nowMs + LEASE_RENEW_THRESHOLD_MS < lease.localExpiresAtMs) {
    return Promise.resolve(true);
  }
  const effTtl = computeClampedTtl(lease, Math.max(ctx.leaseTtlMs, ttlMs));
  if (effTtl < 1_000) return Promise.resolve(true);
  return ctx.trackPendingOp(
    lease,
    ctx
      .settleLuaFlag(
        "RENEW_HOLD",
        [`${ctx.prefix}:holds:meta:${orgId}`, `${ctx.prefix}:holds:exp:${orgId}`],
        [lease.leaseId, `${effTtl}`],
      )
      .then((ok) => {
        if (ok) lease.localExpiresAtMs = Date.now() + effTtl;
        else {
          lease.gone = true;
          lease.invalidated = true;
          lease.remainingAtoms = 0n;
        }
        return ok;
      }),
  );
}

export async function execRenewHoldBatch(
  ctx: EscrowOpsCtx,
  items: readonly B.RenewHoldItem[],
  defTtl: number,
): Promise<boolean[]> {
  if (!items.length) return [];
  const nowMs = Date.now();
  const results = Array.from<boolean>({ length: items.length }).fill(false);
  const directItems: B.RenewHoldItem[] = [];
  const directIndices: number[] = [];
  const dueLeases = new Map<string, { lease: EscrowLease; ttlMs: number }>();

  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    const h = ctx.localHolds.get(it.requestId);
    if (!h || h.orgId !== it.orgId) {
      directItems.push(it);
      directIndices.push(i);
      continue;
    }
    const lease = h.lease;
    if (lease.gone) continue;
    const itemTtl = Math.trunc(it.ttlMs ?? defTtl);
    h.expiresAtMs = nowMs + itemTtl;
    lease.lastActivityMs = nowMs;
    results[i] = true;
    if (!lease.invalidated && nowMs + LEASE_RENEW_THRESHOLD_MS >= lease.localExpiresAtMs) {
      const effTtl = computeClampedTtl(lease, Math.max(ctx.leaseTtlMs, itemTtl));
      if (effTtl >= 1_000) {
        const prev = dueLeases.get(lease.leaseId);
        if (!prev || effTtl > prev.ttlMs) dueLeases.set(lease.leaseId, { lease, ttlMs: effTtl });
      }
    }
  }

  const leaseEntries = [...dueLeases.values()];
  const batchItems: B.RenewHoldItem[] = [
    ...directItems,
    ...leaseEntries.map(({ lease, ttlMs }) => ({
      orgId: lease.orgId,
      requestId: lease.leaseId,
      ttlMs,
    })),
  ];
  if (!batchItems.length) return results;

  const batchRes = await runRenewHoldBatch(ctx.settleRunLua, ctx.prefix, batchItems, defTtl);
  for (let j = 0; j < directIndices.length; j++) {
    results[directIndices[j]!] = batchRes[j] ?? false;
  }
  const base = directIndices.length;
  for (let j = 0; j < leaseEntries.length; j++) {
    const entry = leaseEntries[j]!;
    if (batchRes[base + j]) {
      entry.lease.localExpiresAtMs = Date.now() + entry.ttlMs;
    } else {
      entry.lease.gone = true;
      entry.lease.invalidated = true;
      entry.lease.remainingAtoms = 0n;
    }
  }
  return results;
}

export function execSyncSettleEscrow(
  ctx: EscrowOpsCtx,
  orgId: string,
  entries: readonly SyncSettleEntry[],
): Promise<Map<number, B.SyncSettleResult>> | null {
  const escrowedPos = new Set<number>();
  const leaseShrinks = new Map<EscrowLease, bigint>();
  const nowMs = Date.now();

  for (let i = 0; i < entries.length; i++) {
    const { req } = entries[i]!;
    const h = ctx.localHolds.get(req.requestId);
    if (!h || h.orgId !== orgId) continue;
    ctx.localHolds.delete(req.requestId);
    escrowedPos.add(i);
    const lease = h.lease;
    lease.inFlightAtoms -= h.holdAtoms;
    lease.inFlightCount -= 1;
    lease.lastActivityMs = nowMs;
    const cost = req.actualCostAtoms !== undefined ? req.actualCostAtoms : h.holdAtoms;
    let shrink: bigint;
    if (cost <= h.holdAtoms) {
      const refund = h.holdAtoms - cost;
      if (!lease.gone && !lease.releasing) lease.remainingAtoms += refund;
      shrink = cost;
    } else {
      const overrun = cost - h.holdAtoms;
      const take =
        !lease.gone && !lease.releasing
          ? overrun < lease.remainingAtoms
            ? overrun
            : lease.remainingAtoms
          : 0n;
      lease.remainingAtoms -= take;
      shrink = h.holdAtoms + take;
    }
    leaseShrinks.set(lease, (leaseShrinks.get(lease) ?? 0n) + shrink);
  }

  if (escrowedPos.size === 0) return null;

  const { bestOrg, keyIndex, memIndex, args } = prepareOrgSyncSettlePayload(
    ctx.prefix,
    orgId,
    entries,
    escrowedPos,
  );
  if (bestOrg.frozenDebt) {
    for (const lease of [...ctx.activeLeases.values(), ...ctx.drainingLeases]) {
      if (lease.orgId === orgId) {
        lease.invalidated = true;
        if (ctx.activeLeases.get(lease.leaseKey) === lease) ctx.activeLeases.delete(lease.leaseKey);
      }
    }
  }

  const leaseList = [...leaseShrinks.entries()];
  args.push(`${leaseList.length}`);
  for (const [lease, shrink] of leaseList) {
    if (bestOrg.nextExpiryMs > 0) {
      lease.orgNextExpiryMs = bestOrg.nextExpiryMs;
      if (bestOrg.nextExpiryMs < lease.localExpiresAtMs) {
        lease.localExpiresAtMs = bestOrg.nextExpiryMs;
      }
    }
    const overReserved = bestOrg.exactAvailAtoms < lease.remainingAtoms + lease.inFlightAtoms;
    let effShrink = shrink;
    if (overReserved) {
      lease.invalidated = true;
      if (ctx.activeLeases.get(lease.leaseKey) === lease) ctx.activeLeases.delete(lease.leaseKey);
    }
    if (lease.invalidated && lease.remainingAtoms > 0n) {
      effShrink += lease.remainingAtoms;
      lease.remainingAtoms = 0n;
    }
    const drop = (lease.invalidated && lease.inFlightCount === 0) || lease.releasing;
    if (drop) {
      lease.remainingAtoms = 0n;
      lease.redisReservedAtoms = 0n;
      lease.invalidated = true;
      if (ctx.activeLeases.get(lease.leaseKey) === lease) ctx.activeLeases.delete(lease.leaseKey);
      ctx.drainingLeases.delete(lease);
    } else {
      lease.redisReservedAtoms =
        lease.redisReservedAtoms > effShrink ? lease.redisReservedAtoms - effShrink : 0n;
    }
    const totalHeld = lease.remainingAtoms + lease.inFlightAtoms;
    const wantTopUp =
      !drop &&
      !lease.invalidated &&
      !bestOrg.frozenDebt &&
      lease.remainingAtoms < lease.targetAtoms / 2n &&
      totalHeld < lease.targetAtoms
        ? lease.targetAtoms - totalHeld
        : 0n;
    const renewTtl =
      !drop &&
      !lease.invalidated &&
      !bestOrg.frozenDebt &&
      nowMs + LEASE_RENEW_THRESHOLD_MS >= lease.localExpiresAtMs
        ? Math.max(0, computeClampedTtl(lease, ctx.leaseTtlMs, bestOrg.nextExpiryMs))
        : 0;
    args.push(
      lease.leaseId,
      `${effShrink}`,
      drop ? "1" : "0",
      `${wantTopUp}`,
      `${lease.minBal}`,
      `${lease.spendLimitAtoms ?? -1n}`,
      `${renewTtl >= 1_000 ? renewTtl : 0}`,
    );
  }

  const p = ctx
    .settleRunLua("SYNC_SETTLE_ESCROW", ctx.orgKeys(orgId), args)
    .then((reply) => {
      if (!Array.isArray(reply) || reply.length < 7) {
        throw new B.QuotaUnavailableError("Bad SYNC_SETTLE_ESCROW reply");
      }
      const leaseOut = Array.isArray(reply[6]) ? reply[6] : [];
      for (let j = 0; j < leaseList.length; j++) {
        const [lease] = leaseList[j]!;
        const lo = Array.isArray(leaseOut[j]) ? leaseOut[j] : [];
        const st = B.toNum(lo[0] ?? 0, "ls");
        if (st === 0 || st === 2) {
          lease.gone = true;
          lease.invalidated = true;
          lease.remainingAtoms = 0n;
          lease.redisReservedAtoms = 0n;
          if (ctx.activeLeases.get(lease.leaseKey) === lease)
            ctx.activeLeases.delete(lease.leaseKey);
          ctx.drainingLeases.delete(lease);
        } else if (st === 1) {
          const grantedTop = B.toBigInt(lo[1] ?? "0", "gt");
          const newExp = B.toNum(lo[2] ?? "0", "ne");
          const rNow = B.toNum(lo[3] ?? "0", "rn");
          if (!lease.gone && !lease.releasing) {
            if (grantedTop > 0n) {
              lease.redisReservedAtoms += grantedTop;
              lease.remainingAtoms += grantedTop;
            }
            if (newExp > 0 && rNow > 0) {
              lease.localExpiresAtMs = Date.now() + Math.max(0, newExp - rNow);
            }
            if (bestOrg.balanceVersion > lease.balanceVersion) {
              lease.balanceVersion = bestOrg.balanceVersion;
            }
            if (lease.invalidated) {
              if (lease.inFlightCount === 0) void ctx.releaseLeaseInRedis(lease);
              else if (lease.remainingAtoms > 0n) void ctx.shrinkUnusedLeaseAtoms(lease);
            }
          }
        }
      }
      ctx.maybeStopIdleTimer();
      return parseOrgSyncSettleReply(entries, keyIndex, memIndex, reply, escrowedPos);
    })
    .catch((err) => {
      for (const [lease] of leaseList) {
        lease.invalidated = true;
        if (ctx.activeLeases.get(lease.leaseKey) === lease) ctx.activeLeases.delete(lease.leaseKey);
        ctx.drainingLeases.add(lease);
      }
      ctx.ensureIdleTimer();
      throw err;
    });

  for (const [lease] of leaseList) ctx.trackPendingOp(lease, p);
  return p;
}

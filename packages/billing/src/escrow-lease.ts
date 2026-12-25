import type { RedisClient } from "bun";
import { type AcquireOutcome, createEscrowLifecycle } from "./escrow-lease-lifecycle.ts";
import {
  type EscrowLease,
  type EscrowOpsCtx,
  type LocalHold,
  canUseEscrowLease,
  execRenewHoldBatch,
  execRenewLocalHold,
  execSyncSettleEscrow,
  execTopUpLocalHold,
  isLeaseParamsCompatible,
  isReserveEscrowEligible,
  makeLeaseKey,
} from "./escrow-lease-ops.ts";
import { createEscrowPubSub } from "./escrow-pubsub.ts";
import type { BillingLuaScriptName } from "./lua-scripts.ts";
import type {
  LuaRunner,
  NormalizedReserve,
  OrgKeysFn,
  SyncSettleEntry,
} from "./quota-redis-batch.ts";
import * as B from "./types.ts";

export type EscrowLeaseManagerOptions = {
  readonly prefix: string;
  readonly redisUrl: string | null;
  readonly duplicateSubClient?: (() => Promise<RedisClient>) | undefined;
  readonly defaultGwId: string;
  readonly warmupCount: number;
  readonly idleReleaseMs: number;
  readonly leaseTtlMs: number;
  readonly connectionTimeoutMs: number;
  readonly admitRunLua: LuaRunner;
  readonly settleRunLua: LuaRunner;
  readonly settleLuaFlag: (
    name: BillingLuaScriptName,
    keys: readonly string[],
    args: readonly (string | number)[],
  ) => Promise<boolean>;
  readonly orgKeys: OrgKeysFn;
  readonly epochKey: string;
  readonly isClosed: () => boolean;
};

export type EscrowLeaseManager = {
  isEligible(req: B.ReserveRequest, n: NormalizedReserve, nowMs: number): boolean;
  tryReserveSync(
    req: B.ReserveRequest,
    n: NormalizedReserve,
    nowMs: number,
  ): B.ReserveResult | null;
  acquireAndReserve(req: B.ReserveRequest, n: NormalizedReserve): Promise<B.ReserveResult | null>;
  getKeyRevocationGen(): number;
  noteDirectReserveResult(req: B.ReserveRequest, res: B.ReserveResult, revGen?: number): void;
  releaseLocalHold(orgId: string, requestId: string): Promise<boolean> | null;
  topUpLocalHold(
    orgId: string,
    requestId: string,
    deltaAtoms: bigint,
    topUpOpts?: B.TopUpHoldOptions,
  ): Promise<B.TopUpHoldResult> | null;
  renewLocalHold(orgId: string, requestId: string, ttlMs: number): Promise<boolean> | null;
  renewHoldBatch(items: readonly B.RenewHoldItem[], defTtl: number): Promise<boolean[]>;
  recordCompleted(orgId: string, count: number, nowMs?: number): void;
  syncSettleOrg(
    orgId: string,
    entries: readonly SyncSettleEntry[],
  ): Promise<Map<number, B.SyncSettleResult>> | null;
  onOrgSnapshot(s: B.HydratedOrgBalance): Promise<void>;
  onKeyRevoked(keyHash: string): void;
  onKeyUnrevoked(keyHash: string): void;
  onOrgInvalidate(orgId: string): void;
  onConfigInvalidate(epoch?: number): void;
  releaseIdleLeases(): Promise<void>;
  releaseAllLeases(): Promise<void>;
  close(): Promise<void>;
};

export function createEscrowLeaseManager(opts: EscrowLeaseManagerOptions): EscrowLeaseManager {
  const warmupCount = Math.max(1, Math.trunc(opts.warmupCount));
  const idleReleaseMs = Math.max(20, Math.trunc(opts.idleReleaseMs));
  const leaseTtlMs = Math.max(2_000, Math.trunc(opts.leaseTtlMs));
  const procNonce = crypto.randomUUID().replaceAll("-", "").slice(0, 8);

  const localHolds = new Map<string, LocalHold>();
  const acquireInFlight = new Map<string, Promise<AcquireOutcome>>();
  let closing = false;

  const pubsub = createEscrowPubSub({
    prefix: opts.prefix,
    redisUrl: opts.redisUrl,
    duplicateSubClient: opts.duplicateSubClient,
    warmupCount,
    connectionTimeoutMs: opts.connectionTimeoutMs,
    isClosed: opts.isClosed,
    callbacks: {
      onInvalidateAll: (releaseIdleNow) => lifecycle.invalidateAllLeases(releaseIdleNow),
      onKeyRevokedLeases: (keyHash) => lifecycle.invalidateKeyLeases(keyHash),
      onOrgInvalidateLeases: (orgId) => lifecycle.invalidateOrgLeases(orgId),
      onBumpGlobalGen: () => lifecycle.bumpInvalidationGen(),
    },
  });

  const lifecycle = createEscrowLifecycle({
    prefix: opts.prefix,
    defaultGwId: opts.defaultGwId,
    idleReleaseMs,
    leaseTtlMs,
    procNonce,
    admitRunLua: opts.admitRunLua,
    settleRunLua: opts.settleRunLua,
    settleLuaFlag: opts.settleLuaFlag,
    orgKeys: opts.orgKeys,
    epochKey: opts.epochKey,
    isClosed: opts.isClosed,
    isClosing: () => closing,
    pubsub,
  });

  const isEligible = (req: B.ReserveRequest, n: NormalizedReserve, nowMs: number): boolean => {
    if (closing || opts.isClosed() || !pubsub.isWarm(n.orgId, nowMs)) return false;
    return isReserveEscrowEligible(req, n, pubsub.revokedHashes);
  };

  const canUseLease = (
    lease: EscrowLease,
    req: B.ReserveRequest,
    n: NormalizedReserve,
    nowMs: number,
  ): boolean =>
    canUseEscrowLease(lease, req, n, nowMs, pubsub.isSubReady(), pubsub.verifiedKeyHashes);

  const tryReserveSync = (
    req: B.ReserveRequest,
    n: NormalizedReserve,
    nowMs: number,
  ): B.ReserveResult | null => {
    const dup = localHolds.get(n.requestId);
    if (dup && dup.orgId === n.orgId) {
      return {
        status: "REJECT",
        reason: "DUPLICATE_REQUEST",
        nowMs,
        configEpoch: pubsub.getLastConfigEpoch(),
      };
    }
    if (!isEligible(req, n, nowMs)) return null;
    const lease = lifecycle.activeLeases.get(makeLeaseKey(n));
    if (!lease || !canUseLease(lease, req, n, nowMs)) return null;
    lease.remainingAtoms -= n.maxEst;
    lease.inFlightAtoms += n.maxEst;
    lease.inFlightCount += 1;
    lease.lastActivityMs = nowMs;
    if (req.keyHash) lease.keyHashes.add(req.keyHash);
    localHolds.set(n.requestId, {
      lease,
      orgId: n.orgId,
      requestId: n.requestId,
      holdAtoms: n.maxEst,
      expiresAtMs: nowMs + n.ttlMs,
    });
    return {
      status: "OK",
      nowMs,
      configEpoch: lease.configEpoch,
      lease: n.toLease(lease.windowKey || null, nowMs, lease.configEpoch, lease.balanceVersion),
    };
  };

  const acquireAndReserve = async (
    req: B.ReserveRequest,
    n: NormalizedReserve,
  ): Promise<B.ReserveResult | null> => {
    const nowMs = Date.now();
    if (!isEligible(req, n, nowMs)) return null;
    const leaseKey = makeLeaseKey(n);
    const cd = pubsub.getFallbackCooldown(leaseKey);
    if (cd !== undefined) {
      if (cd > nowMs) return null;
      pubsub.deleteFallbackCooldown(leaseKey);
    }
    const cur = lifecycle.activeLeases.get(leaseKey);
    if (cur && isLeaseParamsCompatible(cur, n, nowMs)) {
      if (cur.localMaxConc > 0 && cur.inFlightCount + 1 > cur.localMaxConc) return null;
      if (
        cur.remainingAtoms >= n.maxEst &&
        req.keyHash &&
        (!pubsub.isSubReady() || !pubsub.hasVerifiedKey(req.keyHash))
      ) {
        return null;
      }
    }
    let p = acquireInFlight.get(leaseKey);
    if (!p) {
      p = lifecycle.doAcquireLease(leaseKey, req, n).finally(() => {
        if (acquireInFlight.get(leaseKey) === p) acquireInFlight.delete(leaseKey);
      });
      acquireInFlight.set(leaseKey, p);
    }
    const outcome = await p;
    if (outcome.kind === "RESULT") {
      if (
        outcome.result.status === "REJECT" &&
        outcome.result.reason === "KEY_REVOKED" &&
        outcome.keyHash !== (req.keyHash ?? "")
      ) {
        return null;
      }
      return outcome.result;
    }
    if (outcome.kind !== "LEASE") return null;
    const admitted = tryReserveSync(req, n, Date.now());
    if (admitted) return admitted;
    if (
      outcome.lease.remainingAtoms > 0n &&
      outcome.lease.remainingAtoms < n.maxEst &&
      !outcome.lease.gone &&
      !outcome.lease.releasing
    ) {
      await lifecycle.shrinkUnusedLeaseAtoms(outcome.lease);
    }
    return null;
  };

  const opsCtx: EscrowOpsCtx = {
    prefix: opts.prefix,
    leaseTtlMs,
    settleRunLua: opts.settleRunLua,
    settleLuaFlag: opts.settleLuaFlag,
    orgKeys: opts.orgKeys,
    activeLeases: lifecycle.activeLeases,
    drainingLeases: lifecycle.drainingLeases,
    localHolds,
    trackPendingOp: lifecycle.trackPendingOp,
    releaseLeaseInRedis: lifecycle.releaseLeaseInRedis,
    shrinkUnusedLeaseAtoms: lifecycle.shrinkUnusedLeaseAtoms,
    ensureIdleTimer: lifecycle.ensureIdleTimer,
    maybeStopIdleTimer: lifecycle.maybeStopIdleTimer,
  };

  return {
    isEligible,
    tryReserveSync,
    acquireAndReserve,
    getKeyRevocationGen: () => pubsub.getKeyRevocationGen(),
    noteDirectReserveResult(req, res, revGen) {
      pubsub.noteConfigEpoch(res.configEpoch);
      if (res.status === "OK" && req.keyHash) pubsub.rememberVerifiedKey(req.keyHash, revGen);
      else if (res.status === "REJECT" && res.reason === "KEY_REVOKED" && req.keyHash) {
        pubsub.onKeyRevoked(req.keyHash);
      }
    },
    releaseLocalHold(orgId, requestId) {
      const h = localHolds.get(requestId);
      if (!h || h.orgId !== orgId) return null;
      localHolds.delete(requestId);
      const lease = h.lease;
      lease.inFlightAtoms -= h.holdAtoms;
      lease.inFlightCount -= 1;
      lease.lastActivityMs = Date.now();
      if (!lease.gone && !lease.releasing) lease.remainingAtoms += h.holdAtoms;
      if (lease.invalidated) {
        if (lease.inFlightCount === 0) return lifecycle.releaseLeaseInRedis(lease).then(() => true);
        if (lease.remainingAtoms > 0n) void lifecycle.shrinkUnusedLeaseAtoms(lease);
      }
      return Promise.resolve(true);
    },
    topUpLocalHold: (orgId, reqId, delta, topUpOpts) =>
      execTopUpLocalHold(opsCtx, orgId, reqId, delta, topUpOpts),
    renewLocalHold: (orgId, reqId, ttlMs) => execRenewLocalHold(opsCtx, orgId, reqId, ttlMs),
    renewHoldBatch: (items, defTtl) => execRenewHoldBatch(opsCtx, items, defTtl),
    recordCompleted: pubsub.recordCompleted,
    syncSettleOrg: (orgId, entries) => execSyncSettleEscrow(opsCtx, orgId, entries),
    async onOrgSnapshot(s) {
      pubsub.clearOrgCooldowns(s.organizationId);
      const releases: Promise<void>[] = [];
      for (const lease of [...lifecycle.activeLeases.values(), ...lifecycle.drainingLeases]) {
        if (lease.orgId !== s.organizationId) continue;
        if (s.balanceVersion > lease.balanceVersion) lease.balanceVersion = s.balanceVersion;
        if (s.nextExpiryMs > 0) {
          lease.orgNextExpiryMs = s.nextExpiryMs;
          if (s.nextExpiryMs < lease.localExpiresAtMs) lease.localExpiresAtMs = s.nextExpiryMs;
        }
        if (s.frozenDebt || s.exactAvailAtoms < lease.redisReservedAtoms) {
          releases.push(lifecycle.detachAndDrainLease(lease, true));
        }
      }
      if (releases.length > 0) await Promise.allSettled(releases);
    },
    onKeyRevoked: pubsub.onKeyRevoked,
    onKeyUnrevoked: pubsub.onKeyUnrevoked,
    onOrgInvalidate: pubsub.onOrgInvalidate,
    onConfigInvalidate: pubsub.onConfigInvalidate,
    releaseIdleLeases: lifecycle.releaseIdleLeases,
    releaseAllLeases: lifecycle.releaseAllLeases,
    async close() {
      closing = true;
      lifecycle.bumpInvalidationGen();
      lifecycle.stopIdleTimer();
      const pendingAcquires = [...acquireInFlight.values()];
      if (pendingAcquires.length > 0) await Promise.allSettled(pendingAcquires);
      await lifecycle.closeLeases();
      localHolds.clear();
      pubsub.close();
    },
  };
}

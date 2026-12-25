import {
  type EscrowLease,
  LEASE_SAFETY_MARGIN_MS,
  buildAcquireLeaseArgs,
  buildEscrowLeaseRecord,
  computeTargetAtoms,
  isLeaseParamsCompatible,
} from "./escrow-lease-ops.ts";
import type { EscrowPubSubState } from "./escrow-pubsub.ts";
import type { BillingLuaScriptName } from "./lua-scripts.ts";
import type { LuaRunner, NormalizedReserve, OrgKeysFn } from "./quota-redis-batch.ts";
import * as B from "./types.ts";

export type AcquireOutcome =
  | { readonly kind: "LEASE"; readonly lease: EscrowLease }
  | { readonly kind: "RESULT"; readonly result: B.ReserveResult; readonly keyHash: string }
  | { readonly kind: "FALLBACK" };

export type EscrowLifecycleOptions = {
  readonly prefix: string;
  readonly defaultGwId: string;
  readonly idleReleaseMs: number;
  readonly leaseTtlMs: number;
  readonly procNonce: string;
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
  readonly isClosing: () => boolean;
  readonly pubsub: EscrowPubSubState;
};

export function createEscrowLifecycle(opts: EscrowLifecycleOptions) {
  const activeLeases = new Map<string, EscrowLease>();
  const drainingLeases = new Set<EscrowLease>();
  let leaseSeq = 0;
  let invalidationGen = 0;
  let idleTimer: ReturnType<typeof setInterval> | null = null;

  const detachActive = (lease: EscrowLease): void => {
    if (activeLeases.get(lease.leaseKey) === lease) activeLeases.delete(lease.leaseKey);
  };

  const stopIdleTimer = (): void => {
    if (!idleTimer) return;
    clearInterval(idleTimer);
    idleTimer = null;
  };

  const maybeStopIdleTimer = (): void => {
    if (idleTimer && activeLeases.size === 0 && drainingLeases.size === 0) stopIdleTimer();
  };

  const markLeaseGone = (lease: EscrowLease): void => {
    lease.gone = true;
    lease.invalidated = true;
    lease.remainingAtoms = 0n;
    lease.redisReservedAtoms = 0n;
    detachActive(lease);
    drainingLeases.delete(lease);
    maybeStopIdleTimer();
  };

  const trackPendingOp = <T>(lease: EscrowLease, p: Promise<T>): Promise<T> => {
    lease.pendingOps.add(p);
    p.finally(() => {
      lease.pendingOps.delete(p);
    }).catch(() => undefined);
    return p;
  };

  const releaseLeaseInRedis = (lease: EscrowLease): Promise<void> => {
    if (lease.gone) return Promise.resolve();
    if (lease.releasePromise) return lease.releasePromise;
    lease.invalidated = true;
    lease.releasing = true;
    lease.remainingAtoms = 0n;
    detachActive(lease);
    drainingLeases.delete(lease);
    const p = (async () => {
      try {
        while (lease.pendingOps.size > 0) await Promise.allSettled(lease.pendingOps);
        if (lease.gone || opts.isClosed()) return;
        await opts.settleLuaFlag("RELEASE_HOLD", opts.orgKeys(lease.orgId), [
          opts.prefix,
          lease.orgId,
          lease.leaseId,
        ]);
      } catch {
      } finally {
        lease.gone = true;
        lease.redisReservedAtoms = 0n;
        lease.releasing = false;
        maybeStopIdleTimer();
      }
    })();
    lease.releasePromise = p;
    return p;
  };

  const shrinkUnusedLeaseAtoms = (lease: EscrowLease): Promise<void> => {
    if (lease.gone || lease.releasing) return Promise.resolve();
    const shrink = lease.remainingAtoms;
    if (shrink <= 0n) return Promise.resolve();
    lease.remainingAtoms = 0n;
    lease.redisReservedAtoms =
      lease.redisReservedAtoms > shrink ? lease.redisReservedAtoms - shrink : 0n;
    const p = opts
      .settleRunLua("SHRINK_ESCROW_LEASE", opts.orgKeys(lease.orgId), [
        opts.prefix,
        lease.orgId,
        lease.leaseId,
        `${shrink}`,
      ])
      .then((raw) => {
        const st = B.toNum(raw ?? 0, "sh");
        if (st === 0 || st === 2) markLeaseGone(lease);
      })
      .catch(() => undefined);
    return trackPendingOp(lease, p);
  };

  const ensureIdleTimer = (): void => {
    if (idleTimer || opts.isClosing()) return;
    const tickMs = Math.max(25, Math.min(100, Math.floor(opts.idleReleaseMs / 2)));
    idleTimer = setInterval(() => {
      const now = Date.now();
      for (const lease of [...activeLeases.values(), ...drainingLeases]) {
        if (lease.inFlightCount !== 0 || lease.pendingOps.size > 0 || lease.releasing) continue;
        if (
          lease.invalidated ||
          now - lease.lastActivityMs >= opts.idleReleaseMs ||
          now + LEASE_SAFETY_MARGIN_MS >= lease.localExpiresAtMs
        ) {
          void releaseLeaseInRedis(lease);
        }
      }
      maybeStopIdleTimer();
    }, tickMs);
    idleTimer.unref();
  };

  const detachAndDrainLease = (lease: EscrowLease, shrinkUnused: boolean): Promise<void> => {
    lease.invalidated = true;
    detachActive(lease);
    if (lease.inFlightCount === 0) return releaseLeaseInRedis(lease);
    drainingLeases.add(lease);
    ensureIdleTimer();
    return shrinkUnused ? shrinkUnusedLeaseAtoms(lease) : Promise.resolve();
  };

  const invalidateAllLeases = (releaseIdleNow: boolean): void => {
    invalidationGen += 1;
    for (const lease of [...activeLeases.values(), ...drainingLeases]) {
      if (releaseIdleNow) void detachAndDrainLease(lease, true);
      else {
        lease.invalidated = true;
        detachActive(lease);
        drainingLeases.add(lease);
        ensureIdleTimer();
      }
    }
  };

  const doAcquireLease = async (
    leaseKey: string,
    req: B.ReserveRequest,
    n: NormalizedReserve,
  ): Promise<AcquireOutcome> => {
    const startGen = invalidationGen;
    const startOrgGen = opts.pubsub.getOrgInvalidationGen(n.orgId);
    const startRevGen = opts.pubsub.getKeyRevocationGen();
    if (!(await opts.pubsub.ensureSubReady()) || opts.isClosing() || opts.isClosed()) {
      return { kind: "FALLBACK" };
    }
    let existing = activeLeases.get(leaseKey);
    const isTopUp = Boolean(existing && isLeaseParamsCompatible(existing, n, Date.now()));
    if (existing && !isTopUp) {
      await detachAndDrainLease(existing, true);
      existing = undefined;
    }

    const lid = isTopUp && existing ? existing.leaseId : `esc:${opts.procNonce}:${++leaseSeq}`;
    const gwId = n.gwId || opts.defaultGwId;
    const target = computeTargetAtoms(n.maxEst);
    const rk = req.keyHash ? `${opts.prefix}:key:revoked:${req.keyHash}` : "";
    const kqk =
      n.spendLimit !== null && n.apiKeyId && n.explicitWindowKey
        ? `${opts.prefix}:quota:key:${n.apiKeyId}:${n.windowKey}`
        : "";
    const args = buildAcquireLeaseArgs(opts.prefix, n, lid, gwId, target, opts.leaseTtlMs, isTopUp);
    const raw = await opts.admitRunLua(
      "ACQUIRE_ESCROW_LEASE",
      [...opts.orgKeys(n.orgId), opts.epochKey, rk, kqk],
      args,
    );
    if (!Array.isArray(raw) || raw.length < 10) {
      throw new B.QuotaUnavailableError("Bad ACQUIRE_ESCROW_LEASE reply");
    }
    const [st, det] = [String(raw[0]), String(raw[1] ?? "")];
    const [redisNow, ep] = [B.toNum(raw[2], "now"), B.toNum(raw[3], "ep")];
    const ver = B.toBigInt(raw[4] ?? "0", "ver");
    opts.pubsub.noteConfigEpoch(ep);

    if (st === "REJECT") {
      if (det === "KEY_REVOKED" && req.keyHash) opts.pubsub.onKeyRevoked(req.keyHash);
      if (det === "FROZEN_DEBT" && existing) void detachAndDrainLease(existing, true);
      return {
        kind: "RESULT",
        keyHash: req.keyHash ?? "",
        result: {
          status: "REJECT",
          reason: det as B.ReserveRejectReason,
          nowMs: redisNow,
          configEpoch: ep,
        },
      };
    }
    if (st === "CACHE_MISS" || st === "STALE_EXPIRY") {
      return {
        kind: "RESULT",
        keyHash: "",
        result: { status: st, nowMs: redisNow, configEpoch: ep },
      };
    }
    if (st === "KEY_CACHE_MISS") {
      return {
        kind: "RESULT",
        keyHash: "",
        result: { status: st, windowKey: det, nowMs: redisNow, configEpoch: ep },
      };
    }
    if (st === "LEASE_GONE") {
      if (existing) markLeaseGone(existing);
      return { kind: "FALLBACK" };
    }
    if (st !== "OK") {
      opts.pubsub.setFallbackCooldown(leaseKey, Date.now());
      if (existing) await detachAndDrainLease(existing, true);
      return { kind: "FALLBACK" };
    }

    const granted = B.toBigInt(raw[5] ?? "0", "gr");
    const expMs = B.toNum(raw[6] ?? "0", "exp");
    const mwk = String(raw[7] ?? "");
    const gconc = B.toNum(raw[8] ?? "0", "gc");
    const topUpReply = B.toNum(raw[9] ?? "0", "tu") === 1;
    const localNow = Date.now();
    const localExp = localNow + Math.max(0, expMs - redisNow);
    const keyRevokedMidFlight = Boolean(
      req.keyHash &&
      (opts.pubsub.isKeyRevoked(req.keyHash) || opts.pubsub.getKeyRevocationGen() !== startRevGen),
    );
    if (req.keyHash && !keyRevokedMidFlight)
      opts.pubsub.rememberVerifiedKey(req.keyHash, startRevGen);
    const invalidatedMidFlight =
      invalidationGen !== startGen || opts.pubsub.getOrgInvalidationGen(n.orgId) !== startOrgGen;

    if (topUpReply && existing) {
      existing.redisReservedAtoms += granted;
      if (ver > existing.balanceVersion) existing.balanceVersion = ver;
      existing.configEpoch = ep;
      existing.localExpiresAtMs = localExp;
      existing.lastActivityMs = localNow;
      if (opts.isClosing() || opts.isClosed() || existing.releasing || existing.gone) {
        void releaseLeaseInRedis(existing);
        return { kind: "FALLBACK" };
      }
      if (
        invalidatedMidFlight ||
        existing.invalidated ||
        (keyRevokedMidFlight && existing.windowKey !== "")
      ) {
        existing.invalidated = true;
        detachActive(existing);
        if (existing.inFlightCount === 0) void releaseLeaseInRedis(existing);
        else {
          drainingLeases.add(existing);
          ensureIdleTimer();
          existing.remainingAtoms += granted;
          void shrinkUnusedLeaseAtoms(existing);
        }
        return { kind: "FALLBACK" };
      }
      existing.remainingAtoms += granted;
      return { kind: "LEASE", lease: existing };
    }

    const created = buildEscrowLeaseRecord({
      leaseId: lid,
      leaseKey,
      n,
      gwId,
      targetAtoms: target,
      granted,
      windowKey: mwk,
      localMaxConc: gconc,
      balanceVersion: ver,
      configEpoch: ep,
      localExpiresAtMs: localExp,
      localNow,
      initialKeyHash: req.keyHash && !keyRevokedMidFlight ? req.keyHash : "",
    });
    if (
      opts.isClosing() ||
      opts.isClosed() ||
      invalidatedMidFlight ||
      (keyRevokedMidFlight && mwk !== "")
    ) {
      void releaseLeaseInRedis(created);
      return { kind: "FALLBACK" };
    }
    const prev = activeLeases.get(leaseKey);
    if (prev && prev !== created) void detachAndDrainLease(prev, true);
    activeLeases.set(leaseKey, created);
    ensureIdleTimer();
    return { kind: "LEASE", lease: created };
  };

  return {
    activeLeases,
    drainingLeases,
    bumpInvalidationGen: () => {
      invalidationGen += 1;
    },
    maybeStopIdleTimer,
    ensureIdleTimer,
    stopIdleTimer,
    trackPendingOp,
    releaseLeaseInRedis,
    shrinkUnusedLeaseAtoms,
    detachAndDrainLease,
    invalidateAllLeases,
    invalidateKeyLeases(keyHash: string) {
      for (const lease of activeLeases.values()) {
        if (lease.keyHashes.has(keyHash) && lease.windowKey !== "")
          void detachAndDrainLease(lease, true);
      }
    },
    invalidateOrgLeases(orgId: string) {
      for (const lease of [...activeLeases.values(), ...drainingLeases]) {
        if (lease.orgId === orgId) void detachAndDrainLease(lease, true);
      }
    },
    doAcquireLease,
    async releaseIdleLeases() {
      const tasks = [...activeLeases.values(), ...drainingLeases]
        .filter((l) => l.inFlightCount === 0)
        .map((l) => releaseLeaseInRedis(l));
      if (tasks.length > 0) await Promise.allSettled(tasks);
    },
    async releaseAllLeases() {
      invalidationGen += 1;
      const tasks = [...activeLeases.values(), ...drainingLeases].map((l) =>
        detachAndDrainLease(l, true),
      );
      if (tasks.length > 0) await Promise.allSettled(tasks);
    },
    async closeLeases() {
      invalidationGen += 1;
      stopIdleTimer();
      const releases = [...activeLeases.values(), ...drainingLeases].map((l) =>
        releaseLeaseInRedis(l),
      );
      if (releases.length > 0) await Promise.allSettled(releases);
      activeLeases.clear();
      drainingLeases.clear();
    },
  };
}

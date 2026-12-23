import { RedisClient } from "bun";
import {
  type EscrowLease,
  type EscrowOpsCtx,
  LEASE_SAFETY_MARGIN_MS,
  type LocalHold,
  computeTargetAtoms,
  computeWindowEndMs,
  execRenewHoldBatch,
  execRenewLocalHold,
  execSyncSettleEscrow,
  execTopUpLocalHold,
  makeLeaseKey,
  pruneBoundedMap,
} from "./escrow-lease-ops.ts";
import type { BillingLuaScriptName } from "./lua-scripts.ts";
import type {
  LuaRunner,
  NormalizedReserve,
  OrgKeysFn,
  SyncSettleEntry,
} from "./quota-redis-batch.ts";
import * as B from "./types.ts";

const FALLBACK_COOLDOWN_MS = 250;
const MAX_WARMTH_ENTRIES = 10_000;
const MAX_FALLBACK_COOLDOWNS = 10_000;
const MAX_REVOKED_HASHES = 50_000;
const MAX_VERIFIED_KEYS = 100_000;
const MAX_ORG_INV_GEN_ENTRIES = 10_000;

type WarmthCounter = { bucketId: number; curCount: number; prevCount: number };

type AcquireOutcome =
  | { readonly kind: "LEASE"; readonly lease: EscrowLease }
  | { readonly kind: "RESULT"; readonly result: B.ReserveResult; readonly keyHash: string }
  | { readonly kind: "FALLBACK" };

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
  noteDirectReserveResult(req: B.ReserveRequest, res: B.ReserveResult): void;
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
  const revokedCh = `${opts.prefix}:key:revoked`;
  const unrevokedCh = `${opts.prefix}:key:unrevoked`;
  const cfgInvCh = `${opts.prefix}:config:invalidate`;
  const orgInvCh = `${opts.prefix}:org:invalidate`;

  const warmth = new Map<string, WarmthCounter>();
  const activeLeases = new Map<string, EscrowLease>();
  const drainingLeases = new Set<EscrowLease>();
  const localHolds = new Map<string, LocalHold>();
  const acquireInFlight = new Map<string, Promise<AcquireOutcome>>();
  const fallbackCooldowns = new Map<string, number>();
  const revokedHashes = new Set<string>();
  const verifiedKeyHashes = new Set<string>();
  const orgInvalidationGen = new Map<string, number>();

  let leaseSeq = 0;
  let lastConfigEpoch = 0;
  let invalidationGen = 0;
  let closing = false;
  let subClient: RedisClient | null = null;
  let subConnectP: Promise<boolean> | null = null;
  let subReady = opts.redisUrl === null && !opts.duplicateSubClient;
  let idleTimer: ReturnType<typeof setInterval> | null = null;

  const isWarm = (orgId: string, nowMs: number): boolean => {
    const c = warmth.get(orgId);
    if (!c) return false;
    const b = Math.floor(nowMs / 1000);
    if (c.bucketId === b) return c.curCount + c.prevCount >= warmupCount;
    return c.bucketId === b - 1 && c.curCount >= warmupCount;
  };

  const recordCompleted = (orgId: string, count: number, nowMs = Date.now()): void => {
    if (count <= 0) return;
    const b = Math.floor(nowMs / 1000);
    const c = warmth.get(orgId);
    if (!c) {
      pruneBoundedMap(warmth, MAX_WARMTH_ENTRIES, (v) => v.bucketId < b - 1);
      warmth.set(orgId, { bucketId: b, curCount: count, prevCount: 0 });
      return;
    }
    if (c.bucketId === b) c.curCount += count;
    else if (c.bucketId === b - 1) {
      c.prevCount = c.curCount;
      c.curCount = count;
      c.bucketId = b;
    } else {
      c.prevCount = 0;
      c.curCount = count;
      c.bucketId = b;
    }
  };

  const setFallbackCooldown = (leaseKey: string, nowMs: number): void => {
    if (fallbackCooldowns.has(leaseKey)) fallbackCooldowns.delete(leaseKey);
    else pruneBoundedMap(fallbackCooldowns, MAX_FALLBACK_COOLDOWNS, (exp) => exp <= nowMs);
    fallbackCooldowns.set(leaseKey, nowMs + FALLBACK_COOLDOWN_MS);
  };

  const rememberVerifiedKey = (keyHash: string): void => {
    if (!keyHash || !subReady) return;
    if (verifiedKeyHashes.size >= MAX_VERIFIED_KEYS) verifiedKeyHashes.clear();
    verifiedKeyHashes.add(keyHash);
    revokedHashes.delete(keyHash);
  };

  const maybeStopIdleTimer = (): void => {
    if (idleTimer && activeLeases.size === 0 && drainingLeases.size === 0) {
      clearInterval(idleTimer);
      idleTimer = null;
    }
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
    if (activeLeases.get(lease.leaseKey) === lease) activeLeases.delete(lease.leaseKey);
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
        if (st === 0 || st === 2) {
          lease.gone = true;
          lease.redisReservedAtoms = 0n;
          if (activeLeases.get(lease.leaseKey) === lease) activeLeases.delete(lease.leaseKey);
          drainingLeases.delete(lease);
          maybeStopIdleTimer();
        }
      })
      .catch(() => undefined);
    return trackPendingOp(lease, p);
  };

  const detachAndDrainLease = (lease: EscrowLease, shrinkUnused: boolean): Promise<void> => {
    lease.invalidated = true;
    if (activeLeases.get(lease.leaseKey) === lease) activeLeases.delete(lease.leaseKey);
    if (lease.inFlightCount === 0) return releaseLeaseInRedis(lease);
    drainingLeases.add(lease);
    return shrinkUnused ? shrinkUnusedLeaseAtoms(lease) : Promise.resolve();
  };

  const invalidateAllLeases = (releaseIdleNow: boolean): void => {
    invalidationGen += 1;
    for (const lease of [...activeLeases.values(), ...drainingLeases]) {
      lease.invalidated = true;
      if (activeLeases.get(lease.leaseKey) === lease) activeLeases.delete(lease.leaseKey);
      if (lease.inFlightCount === 0 && releaseIdleNow) void releaseLeaseInRedis(lease);
      else drainingLeases.add(lease);
    }
  };

  const ensureIdleTimer = (): void => {
    if (idleTimer || closing) return;
    const tickMs = Math.max(25, Math.min(100, Math.floor(idleReleaseMs / 2)));
    idleTimer = setInterval(() => {
      const now = Date.now();
      for (const lease of [...activeLeases.values(), ...drainingLeases]) {
        if (lease.inFlightCount !== 0 || lease.pendingOps.size > 0 || lease.releasing) continue;
        if (
          lease.invalidated ||
          now - lease.lastActivityMs >= idleReleaseMs ||
          now + LEASE_SAFETY_MARGIN_MS >= lease.localExpiresAtMs
        ) {
          void releaseLeaseInRedis(lease);
        }
      }
      maybeStopIdleTimer();
    }, tickMs);
    idleTimer.unref();
  };

  const onKeyRevoked = (keyHash: string): void => {
    if (!keyHash) return;
    if (!revokedHashes.has(keyHash) && revokedHashes.size >= MAX_REVOKED_HASHES) {
      revokedHashes.clear();
      verifiedKeyHashes.clear();
      invalidateAllLeases(true);
    }
    revokedHashes.add(keyHash);
    verifiedKeyHashes.delete(keyHash);
    for (const lease of activeLeases.values()) {
      if (lease.keyHashes.has(keyHash) && lease.windowKey !== "") {
        void detachAndDrainLease(lease, true);
      }
    }
  };

  const onKeyUnrevoked = (keyHash: string): void => {
    if (keyHash) revokedHashes.delete(keyHash);
  };

  const onOrgInvalidate = (orgId: string): void => {
    if (!orgId) return;
    if (!orgInvalidationGen.has(orgId) && orgInvalidationGen.size >= MAX_ORG_INV_GEN_ENTRIES) {
      invalidationGen += 1;
      orgInvalidationGen.clear();
    }
    orgInvalidationGen.set(orgId, (orgInvalidationGen.get(orgId) ?? 0) + 1);
    for (const key of fallbackCooldowns.keys()) {
      if (key.startsWith(`${orgId}\0`)) fallbackCooldowns.delete(key);
    }
    for (const lease of [...activeLeases.values(), ...drainingLeases]) {
      if (lease.orgId === orgId) void detachAndDrainLease(lease, true);
    }
  };

  const onConfigInvalidate = (epoch?: number): void => {
    if (epoch !== undefined && epoch > lastConfigEpoch) lastConfigEpoch = epoch;
    invalidateAllLeases(true);
  };

  const onPubSubMessage = (message: string, channel: string): void => {
    if (channel === revokedCh) onKeyRevoked(message);
    else if (channel === unrevokedCh) onKeyUnrevoked(message);
    else if (channel === orgInvCh) onOrgInvalidate(message);
    else if (channel === cfgInvCh) {
      const parsed = Number(message);
      onConfigInvalidate(Number.isFinite(parsed) && parsed > 0 ? parsed : undefined);
    }
  };

  const ensureSubReady = async (): Promise<boolean> => {
    if (closing || opts.isClosed()) return false;
    if (subReady) return true;
    if (!opts.redisUrl && !opts.duplicateSubClient) return true;
    if (subConnectP) return subConnectP;
    subConnectP = (async () => {
      try {
        let client = subClient;
        if (!client) {
          client = opts.redisUrl
            ? new RedisClient(opts.redisUrl, {
                connectionTimeout: opts.connectionTimeoutMs,
                autoReconnect: true,
                maxRetries: 5,
              })
            : await opts.duplicateSubClient!();
          client.onclose = () => {
            subReady = false;
            verifiedKeyHashes.clear();
            invalidateAllLeases(false);
          };
          subClient = client;
        }
        if (!client.connected) await client.connect();
        await client.subscribe([revokedCh, unrevokedCh, cfgInvCh, orgInvCh], onPubSubMessage);
        if (!closing && !opts.isClosed()) {
          subReady = true;
          return true;
        }
        return false;
      } catch {
        subReady = false;
        if (subClient && !subClient.connected) {
          const dead = subClient;
          subClient = null;
          dead.close();
        }
        return false;
      } finally {
        subConnectP = null;
      }
    })();
    return subConnectP;
  };

  const isEligible = (req: B.ReserveRequest, n: NormalizedReserve, nowMs: number): boolean => {
    if (closing || opts.isClosed() || !isWarm(n.orgId, nowMs)) return false;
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
  };

  const canUseLease = (
    lease: EscrowLease,
    req: B.ReserveRequest,
    n: NormalizedReserve,
    nowMs: number,
  ): boolean => {
    if (lease.invalidated || lease.gone || lease.releasing) return false;
    if (nowMs + LEASE_SAFETY_MARGIN_MS >= lease.localExpiresAtMs) return false;
    if (lease.remainingAtoms < n.maxEst || n.minBal > lease.minBal) return false;
    if (
      n.spendLimit !== null &&
      (lease.spendLimitAtoms === null || n.spendLimit < lease.spendLimitAtoms)
    ) {
      return false;
    }
    if (n.orgMaxConc > 0) {
      if (lease.localMaxConc <= 0 || n.orgMaxConc < lease.orgMaxConc) return false;
      if (lease.inFlightCount + 1 > lease.localMaxConc) return false;
    } else if (lease.localMaxConc > 0 && lease.inFlightCount + 1 > lease.localMaxConc) {
      return false;
    }
    return !(req.keyHash && (!subReady || !verifiedKeyHashes.has(req.keyHash)));
  };

  const tryReserveSync = (
    req: B.ReserveRequest,
    n: NormalizedReserve,
    nowMs: number,
  ): B.ReserveResult | null => {
    const dup = localHolds.get(n.requestId);
    if (dup && dup.orgId === n.orgId) {
      return { status: "REJECT", reason: "DUPLICATE_REQUEST", nowMs, configEpoch: lastConfigEpoch };
    }
    if (!isEligible(req, n, nowMs)) return null;
    const lease = activeLeases.get(makeLeaseKey(n));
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

  const doAcquireLease = async (
    leaseKey: string,
    req: B.ReserveRequest,
    n: NormalizedReserve,
  ): Promise<AcquireOutcome> => {
    const startGen = invalidationGen;
    const startOrgGen = orgInvalidationGen.get(n.orgId) ?? 0;
    if (!(await ensureSubReady()) || closing || opts.isClosed()) return { kind: "FALLBACK" };
    let existing = activeLeases.get(leaseKey);
    let isTopUp = false;
    if (existing) {
      const okReuse =
        !existing.invalidated &&
        !existing.gone &&
        !existing.releasing &&
        Date.now() + LEASE_SAFETY_MARGIN_MS < existing.localExpiresAtMs &&
        n.minBal <= existing.minBal &&
        (n.spendLimit === null ||
          (existing.spendLimitAtoms !== null && n.spendLimit >= existing.spendLimitAtoms)) &&
        (n.orgMaxConc === 0 || (existing.localMaxConc > 0 && n.orgMaxConc >= existing.orgMaxConc));
      if (okReuse) isTopUp = true;
      else {
        await detachAndDrainLease(existing, true);
        existing = undefined;
      }
    }

    const lid = isTopUp && existing ? existing.leaseId : `esc:${procNonce}:${++leaseSeq}`;
    const gwId = n.gwId || opts.defaultGwId;
    const target = computeTargetAtoms(n.maxEst);
    const rk = req.keyHash ? `${opts.prefix}:key:revoked:${req.keyHash}` : "";
    const kqk =
      n.spendLimit !== null && n.apiKeyId && n.explicitWindowKey
        ? `${opts.prefix}:quota:key:${n.apiKeyId}:${n.windowKey}`
        : "";
    const raw = await opts.admitRunLua(
      "ACQUIRE_ESCROW_LEASE",
      [...opts.orgKeys(n.orgId), opts.epochKey, rk, kqk],
      [
        opts.prefix,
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
      ],
    );
    if (!Array.isArray(raw) || raw.length < 10) {
      throw new B.QuotaUnavailableError("Bad ACQUIRE_ESCROW_LEASE reply");
    }
    const [st, det] = [String(raw[0]), String(raw[1] ?? "")];
    const [redisNow, ep] = [B.toNum(raw[2], "now"), B.toNum(raw[3], "ep")];
    const ver = B.toBigInt(raw[4] ?? "0", "ver");
    if (ep > lastConfigEpoch) lastConfigEpoch = ep;

    if (st === "REJECT") {
      if (det === "KEY_REVOKED" && req.keyHash) onKeyRevoked(req.keyHash);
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
      if (existing) {
        existing.gone = true;
        existing.invalidated = true;
        existing.remainingAtoms = 0n;
        existing.redisReservedAtoms = 0n;
        if (activeLeases.get(leaseKey) === existing) activeLeases.delete(leaseKey);
        drainingLeases.delete(existing);
      }
      return { kind: "FALLBACK" };
    }
    if (st !== "OK") {
      setFallbackCooldown(leaseKey, Date.now());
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
    if (req.keyHash) rememberVerifiedKey(req.keyHash);

    if (topUpReply && existing) {
      existing.redisReservedAtoms += granted;
      if (ver > existing.balanceVersion) existing.balanceVersion = ver;
      existing.configEpoch = ep;
      existing.localExpiresAtMs = localExp;
      existing.lastActivityMs = localNow;
      if (closing || opts.isClosed() || existing.releasing || existing.gone) {
        void releaseLeaseInRedis(existing);
        return { kind: "FALLBACK" };
      }
      if (
        invalidationGen !== startGen ||
        (orgInvalidationGen.get(n.orgId) ?? 0) !== startOrgGen ||
        existing.invalidated
      ) {
        if (existing.inFlightCount === 0) void releaseLeaseInRedis(existing);
        return { kind: "FALLBACK" };
      }
      existing.remainingAtoms += granted;
      return { kind: "LEASE", lease: existing };
    }

    const created: EscrowLease = {
      leaseId: lid,
      leaseKey,
      orgId: n.orgId,
      apiKeyId: mwk !== "" ? n.apiKeyId : "",
      windowKey: mwk,
      windowEndMs: mwk !== "" ? computeWindowEndMs(mwk) : 0,
      gwId,
      minBal: n.minBal,
      orgMaxConc: n.orgMaxConc,
      localMaxConc: gconc,
      spendLimitAtoms: n.spendLimit,
      targetAtoms: target,
      keyHashes: new Set(req.keyHash ? [req.keyHash] : []),
      pendingOps: new Set(),
      redisReservedAtoms: granted,
      remainingAtoms: granted,
      inFlightAtoms: 0n,
      inFlightCount: 0,
      balanceVersion: ver,
      configEpoch: ep,
      orgNextExpiryMs: 0,
      localExpiresAtMs: localExp,
      lastActivityMs: localNow,
      invalidated: false,
      releasing: false,
      gone: false,
      releasePromise: null,
    };
    if (
      closing ||
      opts.isClosed() ||
      invalidationGen !== startGen ||
      (orgInvalidationGen.get(n.orgId) ?? 0) !== startOrgGen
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

  const acquireAndReserve = async (
    req: B.ReserveRequest,
    n: NormalizedReserve,
  ): Promise<B.ReserveResult | null> => {
    const nowMs = Date.now();
    if (!isEligible(req, n, nowMs)) return null;
    const leaseKey = makeLeaseKey(n);
    const cd = fallbackCooldowns.get(leaseKey);
    if (cd !== undefined) {
      if (cd > nowMs) return null;
      fallbackCooldowns.delete(leaseKey);
    }
    const cur = activeLeases.get(leaseKey);
    if (
      cur &&
      !cur.invalidated &&
      !cur.gone &&
      nowMs + LEASE_SAFETY_MARGIN_MS < cur.localExpiresAtMs &&
      cur.remainingAtoms >= n.maxEst &&
      req.keyHash &&
      (!subReady || !verifiedKeyHashes.has(req.keyHash))
    ) {
      return null;
    }
    let p = acquireInFlight.get(leaseKey);
    if (!p) {
      p = doAcquireLease(leaseKey, req, n).finally(() => {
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
      await shrinkUnusedLeaseAtoms(outcome.lease);
    }
    return null;
  };

  const opsCtx: EscrowOpsCtx = {
    prefix: opts.prefix,
    leaseTtlMs,
    settleRunLua: opts.settleRunLua,
    settleLuaFlag: opts.settleLuaFlag,
    orgKeys: opts.orgKeys,
    activeLeases,
    drainingLeases,
    localHolds,
    trackPendingOp,
    releaseLeaseInRedis,
    maybeStopIdleTimer,
  };

  return {
    isEligible,
    tryReserveSync,
    acquireAndReserve,
    noteDirectReserveResult(req, res) {
      if (res.configEpoch > lastConfigEpoch) lastConfigEpoch = res.configEpoch;
      if (res.status === "OK" && req.keyHash) rememberVerifiedKey(req.keyHash);
      else if (res.status === "REJECT" && res.reason === "KEY_REVOKED" && req.keyHash) {
        onKeyRevoked(req.keyHash);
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
      if (lease.invalidated && lease.inFlightCount === 0) {
        return releaseLeaseInRedis(lease).then(() => true);
      }
      return Promise.resolve(true);
    },
    topUpLocalHold: (orgId, reqId, delta, topUpOpts) =>
      execTopUpLocalHold(opsCtx, orgId, reqId, delta, topUpOpts),
    renewLocalHold: (orgId, reqId, ttlMs) => execRenewLocalHold(opsCtx, orgId, reqId, ttlMs),
    renewHoldBatch: (items, defTtl) => execRenewHoldBatch(opsCtx, items, defTtl),
    recordCompleted,
    syncSettleOrg: (orgId, entries) => execSyncSettleEscrow(opsCtx, orgId, entries),
    async onOrgSnapshot(s) {
      for (const key of fallbackCooldowns.keys()) {
        if (key.startsWith(`${s.organizationId}\0`)) fallbackCooldowns.delete(key);
      }
      const releases: Promise<void>[] = [];
      for (const lease of [...activeLeases.values(), ...drainingLeases]) {
        if (lease.orgId !== s.organizationId) continue;
        if (s.balanceVersion > lease.balanceVersion) lease.balanceVersion = s.balanceVersion;
        if (s.nextExpiryMs > 0) {
          lease.orgNextExpiryMs = s.nextExpiryMs;
          if (s.nextExpiryMs < lease.localExpiresAtMs) lease.localExpiresAtMs = s.nextExpiryMs;
        }
        if (s.frozenDebt || s.exactAvailAtoms < lease.redisReservedAtoms) {
          releases.push(detachAndDrainLease(lease, true));
        }
      }
      if (releases.length > 0) await Promise.allSettled(releases);
    },
    onKeyRevoked,
    onKeyUnrevoked,
    onOrgInvalidate,
    onConfigInvalidate,
    async releaseIdleLeases() {
      const tasks: Promise<void>[] = [];
      for (const lease of [...activeLeases.values(), ...drainingLeases]) {
        if (lease.inFlightCount === 0) tasks.push(releaseLeaseInRedis(lease));
      }
      if (tasks.length > 0) await Promise.allSettled(tasks);
    },
    async releaseAllLeases() {
      invalidationGen += 1;
      const tasks = [...activeLeases.values(), ...drainingLeases].map((l) =>
        detachAndDrainLease(l, true),
      );
      if (tasks.length > 0) await Promise.allSettled(tasks);
    },
    async close() {
      closing = true;
      invalidationGen += 1;
      if (idleTimer) {
        clearInterval(idleTimer);
        idleTimer = null;
      }
      const pendingAcquires = [...acquireInFlight.values()];
      if (pendingAcquires.length > 0) await Promise.allSettled(pendingAcquires);
      const releases = [...activeLeases.values(), ...drainingLeases].map((l) =>
        releaseLeaseInRedis(l),
      );
      if (releases.length > 0) await Promise.allSettled(releases);
      activeLeases.clear();
      drainingLeases.clear();
      localHolds.clear();
      subReady = false;
      if (subClient) {
        const c = subClient;
        subClient = null;
        c.close();
      }
    },
  };
}

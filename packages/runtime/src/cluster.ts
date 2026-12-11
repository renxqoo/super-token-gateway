import type { RedisClient } from "bun";
import { refundAbandonedRateLimitTokens, redisTokenSettlement } from "./cluster-token-quota.ts";
import {
  createPermitReleaseRecovery,
  groupPiggybackReleases,
  releaseRedisPermits,
  type PendingRelease,
} from "./cluster-release.ts";
import { createAcquireQueue } from "./cluster-acquire-queue.ts";
import {
  buildPermitRenewalArgs,
  createActivePermit,
  jitteredRenewDelay,
  reconcilePermitsOnReconnect,
} from "./cluster-renewal.ts";
import {
  ChannelLoadTracker,
  LocalRateLimiter,
  type ChannelLoadSnapshot,
} from "./local-rate-limiter.ts";
import type { ChannelHealthSnapshot } from "./router.ts";
export type { ChannelLoadSnapshot } from "./local-rate-limiter.ts";
import {
  RedisClusterConnection,
  type ClusterCircuitEvent,
  type ClusterCoordinatorOptions,
  type NodeChannelHealthReport,
} from "./cluster-connection.ts";
export type {
  ClusterCoordinatorOptions,
  ClusterCircuitEvent,
  ClusterEpochEvent,
  NodeChannelHealthReport,
} from "./cluster-connection.ts";

import type { SubsidyBudgetCheckResult } from "./subsidy-budget.ts";
export type { SubsidyBudgetCheckResult } from "./subsidy-budget.ts";
import {
  BATCH_ACQUIRE_LUA,
  RENEW_LUA,
  BATCH_RENEW_LUA,
  buildBatchAcquireArgs,
  decodeAcquireFailure,
  failAcquire,
  renewSha,
  evalPermitPrepared,
  withRedisDeadline,
  createQuotaKeyCache,
  type ActivePermit,
  type IngressIpCheck,
  type PendingAcquire,
  type RateLimitAcquireResult,
} from "./cluster-redis.ts";
export type { IngressIpCheck, RateLimitAcquireResult } from "./cluster-redis.ts";

const ACQUIRE_BATCH_MAX = 256;
const MAX_ACQUIRE_IN_FLIGHT = 16;
const ACQUIRE_TIMEOUT_MS = 2000;
const RENEW_BATCH_MAX = 256;
const RENEW_TIMEOUT_MS = 2000;
const RELEASE_BATCH_MAX = 512;

export class ClusterCoordinator {
  readonly nodeId: string;
  readonly supplierFunding;
  private readonly connection: RedisClusterConnection;
  private readonly memberPrefix: string;
  private readonly localLimiter = new LocalRateLimiter();
  private readonly loadTracker = new ChannelLoadTracker();
  private readonly getKeyTriple: ReturnType<typeof createQuotaKeyCache>;
  private readonly shortPermits = new Set<ActivePermit>();
  private readonly sweepPermits = new Set<ActivePermit>();
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private permitSeq = 0;
  private readonly acquireQueue = createAcquireQueue();
  private acquireMicrotask = false;
  private acquireInFlight = 0;
  private stalledAcquireBatches = 0;
  private pendingReleases: PendingRelease[] = [];
  private readonly releaseRecovery = createPermitReleaseRecovery(
    RELEASE_BATCH_MAX,
    RENEW_TIMEOUT_MS,
  );
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private releaseMicrotask = false;

  constructor(options: ClusterCoordinatorOptions = {}) {
    this.connection = new RedisClusterConnection(options, {
      beforeDisconnect: () => this.stopPermitTimers(),
      afterDetach: (client) => this.failPendingFor(client),
      afterDisconnect: () => this.onPermitsDisconnected(),
      beforeReady: (client) => this.reconcileAfterReconnect(client),
      afterReady: () => this.resumePermitRenewal(),
      beforeClose: () => {
        this.stopPermitTimers();
        this.closePermits();
      },
    });
    this.nodeId = this.connection.nodeId;
    this.supplierFunding = this.connection.supplierFunding;
    this.getKeyTriple = createQuotaKeyCache(this.connection.namespace);
    this.memberPrefix = `${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}:`;
  }

  start(): Promise<void> {
    return this.connection.start();
  }
  close(): Promise<void> {
    return this.connection.close();
  }
  isRedisConnected(): boolean {
    return this.connection.isRedisConnected();
  }
  takeIngressWindow(ip: string, limit: number, windowMs: number, timeoutMs: number) {
    return this.connection.takeIngressWindow(ip, limit, windowMs, timeoutMs);
  }
  publishCircuitEvent(event: Omit<ClusterCircuitEvent, "node_id">): void {
    this.connection.publishCircuitEvent(event);
  }
  publishConfigEpoch(epoch: number): void {
    this.connection.publishConfigEpoch(epoch);
  }
  reportNodeChannelHealth(channels: ChannelHealthSnapshot[]): Promise<void> {
    return this.connection.reportNodeChannelHealth(channels);
  }
  readClusterChannelHealth(staleAfterMs = 30_000): Promise<NodeChannelHealthReport[]> {
    return this.connection.readClusterChannelHealth(staleAfterMs);
  }
  getLocalConcurrencyUtilization(key: string, maxConcurrency: number): number {
    return this.getChannelLoad(key, { rpm: Number.MAX_SAFE_INTEGER, concurrency: maxConcurrency })
      .concurrencyUtilization;
  }
  getChannelLoad(
    key: string,
    limits: { rpm: number; tpm?: number | undefined; concurrency: number },
    estimatedTokens = 0,
  ): ChannelLoadSnapshot {
    if (!this.connection.redisUrl) return this.localLimiter.getLoad(key, limits, estimatedTokens);
    return this.loadTracker.getLoad(this.getKeyTriple(key).concKey, limits, estimatedTokens);
  }
  consumeHourlySubsidyBudget(
    scopeKey: string,
    lossAtoms: bigint,
    limitAtoms: bigint,
    nowMs?: number,
    reservationId?: string,
  ): Promise<SubsidyBudgetCheckResult> {
    const conn = this.connection;
    return conn.consumeHourlySubsidyBudget(scopeKey, lossAtoms, limitAtoms, nowMs, reservationId);
  }

  private failPendingFor(client?: RedisClient): void {
    this.acquireQueue.failFor(client);
    if (client && this.pendingReleases.length > 0) {
      const remaining: PendingRelease[] = [];
      for (const item of this.pendingReleases) {
        if (item.redis === client) {
          this.releaseRecovery.record(item.concKey, item.member, item.expiresAtMs);
        } else {
          remaining.push(item);
        }
      }
      this.pendingReleases = remaining;
    }
  }

  private stopSweep(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
  }

  private releasePermit(entry: ActivePermit, isShort: boolean, sendToRedis = true): void {
    if (entry.released) return;
    entry.released = true;
    if (entry.shortTimer) {
      clearTimeout(entry.shortTimer);
      entry.shortTimer = undefined;
    }
    if (isShort) this.shortPermits.delete(entry);
    else this.sweepPermits.delete(entry);
    this.loadTracker.onRelease(entry.concKey);
    if (!sendToRedis) return;
    const activeClient = this.connection.commandClient;
    if (
      activeClient &&
      this.connection.active &&
      activeClient.connected &&
      !this.connection.stopped
    ) {
      this.enqueueRelease(
        activeClient,
        entry.concKey,
        entry.member,
        entry.confirmedExpiresAtMs,
        isShort,
      );
    } else if (!this.connection.stopped) {
      this.releaseRecovery.record(entry.concKey, entry.member, entry.confirmedExpiresAtMs);
    }
  }

  private revokePermit(entry: ActivePermit, isShort: boolean, stillInRedis = true): void {
    if (entry.released) return;
    this.releasePermit(entry, isShort, stillInRedis);
    if (entry.onRevoke) entry.onRevoke();
    else entry.revoked?.abort(new Error("Shared concurrency permit could not be renewed"));
  }

  private async renewBatch(
    redis: RedisClient,
    batch: ActivePermit[],
    isShort: boolean,
  ): Promise<void> {
    const shaArgs = buildPermitRenewalArgs(batch);
    const sentAt = Date.now();
    const raw = await withRedisDeadline(
      evalPermitPrepared(redis, BATCH_RENEW_LUA, shaArgs),
      RENEW_TIMEOUT_MS,
    );
    if (!Array.isArray(raw) || raw.length !== batch.length) {
      throw new Error("Invalid Redis batch renew reply");
    }
    const postNow = Date.now();
    for (let i = 0; i < batch.length; i++) {
      const permit = batch[i]!;
      permit.renewing = false;
      if (permit.released) continue;
      if (Number(raw[i]) === 1) {
        permit.confirmedExpiresAtMs = sentAt + permit.leaseTtlMs;
        permit.nextRenewAtMs =
          postNow + (isShort ? permit.renewEveryMs : jitteredRenewDelay(permit.renewEveryMs));
        if (isShort) this.scheduleShortRenew(permit);
      } else {
        this.revokePermit(permit, isShort, false);
      }
    }
  }

  private async renewSweepBatch(redis: RedisClient, batch: ActivePermit[]): Promise<void> {
    try {
      await this.renewBatch(redis, batch, false);
    } catch {
      const postNow = Date.now();
      for (const permit of batch) {
        permit.renewing = false;
        if (permit.released) continue;
        if (postNow >= permit.confirmedExpiresAtMs - permit.safetyMarginMs) {
          this.revokePermit(permit, false);
        } else {
          permit.nextRenewAtMs = postNow + Math.min(1000, permit.renewEveryMs);
        }
      }
    }
  }

  private scheduleShortRenew(permit: ActivePermit): void {
    if (permit.released) return;
    if (permit.shortTimer) {
      clearTimeout(permit.shortTimer);
      permit.shortTimer = undefined;
    }
    const now = Date.now();
    const cutoff = permit.confirmedExpiresAtMs - permit.safetyMarginMs;
    if (now >= cutoff) {
      this.revokePermit(permit, true);
      return;
    }
    const target =
      this.connection.active && this.connection.maintenanceClient?.connected
        ? Math.min(permit.nextRenewAtMs, cutoff)
        : cutoff;
    const delay = Math.max(1, target - now);
    permit.shortTimer = setTimeout(() => {
      permit.shortTimer = undefined;
      if (permit.released || permit.renewing) return;
      const tickNow = Date.now();
      if (tickNow >= permit.confirmedExpiresAtMs - permit.safetyMarginMs) {
        this.revokePermit(permit, true);
        return;
      }
      const maint = this.connection.maintenanceClient;
      if (!this.connection.active || !maint?.connected || this.connection.stopped) {
        this.scheduleShortRenew(permit);
        return;
      }
      permit.renewing = true;
      const sentAt = Date.now();
      void withRedisDeadline(
        evalPermitPrepared(maint, RENEW_LUA, [
          renewSha,
          "1",
          permit.concKey,
          permit.member,
          permit.leaseTtlStr,
        ]),
        Math.min(1000, Math.max(100, permit.renewEveryMs)),
      )
        .then((renewed) => {
          permit.renewing = false;
          if (permit.released) return;
          if (Number(renewed) === 1) {
            permit.confirmedExpiresAtMs = sentAt + permit.leaseTtlMs;
            permit.nextRenewAtMs = Date.now() + permit.renewEveryMs;
            this.scheduleShortRenew(permit);
          } else {
            this.revokePermit(permit, true, false);
          }
        })
        .catch(() => {
          permit.renewing = false;
          if (permit.released) return;
          const failNow = Date.now();
          if (failNow >= permit.confirmedExpiresAtMs - permit.safetyMarginMs) {
            this.revokePermit(permit, true);
          } else {
            permit.nextRenewAtMs = failNow + Math.min(200, permit.renewEveryMs);
            this.scheduleShortRenew(permit);
          }
        });
    }, delay);
    permit.shortTimer.unref();
  }

  private ensureSweepTimer(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      if (this.sweepPermits.size === 0) return;
      const now = Date.now();
      const maint = this.connection.maintenanceClient;
      const canRenew =
        this.connection.active && Boolean(maint?.connected) && !this.connection.stopped;
      const due: ActivePermit[] = [];
      for (const permit of this.sweepPermits) {
        if (permit.released) continue;
        if (now >= permit.confirmedExpiresAtMs - permit.safetyMarginMs) {
          this.revokePermit(permit, false);
          continue;
        }
        if (canRenew && !permit.renewing && now >= permit.nextRenewAtMs) {
          permit.renewing = true;
          due.push(permit);
        }
      }
      if (due.length === 0 || !maint) return;
      for (let i = 0; i < due.length; i += RENEW_BATCH_MAX) {
        void this.renewSweepBatch(maint, due.slice(i, i + RENEW_BATCH_MAX));
      }
    }, 250);
    this.sweepTimer.unref();
  }

  private reconcileAfterReconnect(maint: RedisClient): Promise<void> {
    return reconcilePermitsOnReconnect({
      sweepPermits: this.sweepPermits,
      shortPermits: this.shortPermits,
      renewBatchMax: RENEW_BATCH_MAX,
      flushRecovery: () => this.releaseRecovery.flush(maint),
      hasPendingRecovery: () => this.releaseRecovery.hasPending,
      renewBatch: (group, isShort) => this.renewBatch(maint, group, isShort),
      scheduleShortRenew: (permit) => this.scheduleShortRenew(permit),
    });
  }

  private recordOrphanedRelease = (concKey: string, member: string, expiresAtMs: number): void => {
    this.releaseRecovery.record(concKey, member, expiresAtMs);
    this.scheduleReleaseRecoveryFlush();
  };

  private scheduleReleaseRecoveryFlush(): void {
    this.releaseRecovery.scheduleFlush(
      () => (this.connection.active ? this.connection.maintenanceClient : null),
      () => this.connection.stopped,
    );
  }

  private scheduleReleaseFlush(immediate: boolean): void {
    if (immediate) {
      if (this.releaseTimer) {
        clearTimeout(this.releaseTimer);
        this.releaseTimer = undefined;
      }
      if (!this.releaseMicrotask) {
        this.releaseMicrotask = true;
        queueMicrotask(() => {
          this.releaseMicrotask = false;
          this.flushReleases();
        });
      }
      return;
    }
    if (this.releaseTimer || this.releaseMicrotask) return;
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = undefined;
      this.flushReleases();
    }, 1);
    this.releaseTimer.unref();
  }

  private enqueueRelease(
    redis: RedisClient,
    concKey: string,
    member: string,
    expiresAtMs: number,
    immediate: boolean,
  ): void {
    if (!redis.connected || this.connection.stopped || this.connection.commandClient !== redis) {
      if (!this.connection.stopped) this.recordOrphanedRelease(concKey, member, expiresAtMs);
      return;
    }
    this.pendingReleases.push({ redis, concKey, member, expiresAtMs });
    if (this.pendingReleases.length >= RELEASE_BATCH_MAX) {
      if (this.releaseTimer) {
        clearTimeout(this.releaseTimer);
        this.releaseTimer = undefined;
      }
      this.flushReleases();
      return;
    }
    this.scheduleReleaseFlush(immediate || this.sweepPermits.size + this.shortPermits.size < 4);
  }
  private flushReleases(): void {
    const total = this.pendingReleases.length;
    if (total === 0) return;
    const batch =
      total <= RELEASE_BATCH_MAX
        ? this.pendingReleases
        : this.pendingReleases.splice(0, RELEASE_BATCH_MAX);
    if (total <= RELEASE_BATCH_MAX) this.pendingReleases = [];
    else this.scheduleReleaseFlush(true);
    releaseRedisPermits(batch, () => this.connection.stopped, this.recordOrphanedRelease);
  }
  private registerPermit(
    concKey: string,
    member: string,
    leaseTtlMs: number,
    leaseTtlStr: string,
    onRevoke: (() => void) | undefined,
    batchNowMs: number,
    settleTokens?: (actual: number) => Promise<void>,
  ): RateLimitAcquireResult {
    const { entry, isShort } = createActivePermit(
      concKey,
      member,
      leaseTtlMs,
      leaseTtlStr,
      onRevoke,
      batchNowMs,
    );
    if (isShort) {
      this.shortPermits.add(entry);
      this.scheduleShortRenew(entry);
    } else {
      this.sweepPermits.add(entry);
      if (!this.sweepTimer) this.ensureSweepTimer();
    }
    const release = () => this.releasePermit(entry, isShort);
    return {
      ok: true,
      release,
      ...(entry.revoked && { signal: entry.revoked.signal }),
      ...(settleTokens && { settleTokens }),
    };
  }
  private scheduleAcquireFlush(): void {
    if (!this.acquireMicrotask) {
      this.acquireMicrotask = true;
      setImmediate(() => {
        this.acquireMicrotask = false;
        this.flushAcquires();
      });
    }
  }
  private takePiggybackReleases(activeClient?: RedisClient): PendingRelease[] | undefined {
    const relTotal = this.pendingReleases.length;
    if (relTotal === 0) return undefined;
    if (this.releaseTimer) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = undefined;
    }
    if (activeClient && relTotal <= RELEASE_BATCH_MAX) {
      let relMatch = true;
      for (let i = 0; i < relTotal; i++) {
        if (this.pendingReleases[i]!.redis !== activeClient) {
          relMatch = false;
          break;
        }
      }
      if (relMatch) {
        const out = this.pendingReleases;
        this.pendingReleases = [];
        return out;
      }
    }
    while (this.pendingReleases.length > 0) this.flushReleases();
    return undefined;
  }
  private flushAcquires(): void {
    if (this.acquireInFlight >= MAX_ACQUIRE_IN_FLIGHT) return;
    const waiting = this.acquireQueue.take(ACQUIRE_BATCH_MAX);
    if (!waiting) return;
    let { batch } = waiting;
    if (this.acquireQueue.length && this.acquireInFlight + 1 < MAX_ACQUIRE_IN_FLIGHT) {
      this.scheduleAcquireFlush();
    }
    const activeClient = this.connection.commandClient;
    if (!activeClient?.connected || !this.connection.active || this.connection.stopped) {
      this.takePiggybackReleases();
      for (const item of batch) item.resolve(failAcquire(item.ingressIp));
      return;
    }
    let allCurrent = true;
    let hasShortIp = false;
    let hasStandard = false;
    for (const item of batch) {
      if (item.redis !== activeClient) allCurrent = false;
      else if (item.ingressDeadline !== undefined) hasShortIp = true;
      else hasStandard = true;
    }
    const piggyback = this.takePiggybackReleases(
      allCurrent && !waiting.deferred ? activeClient : undefined,
    );
    if (!allCurrent) {
      batch = batch.filter((item) => {
        if (item.redis === activeClient) return true;
        item.resolve(failAcquire(item.ingressIp));
        return false;
      });
      if (batch.length === 0) return;
    }
    if (!hasShortIp || !hasStandard) {
      void this.runAcquireBatch(activeClient, batch, piggyback);
      return;
    }
    const standard: PendingAcquire[] = [];
    const shortIp: PendingAcquire[] = [];
    for (const item of batch) {
      (item.ingressDeadline === undefined ? standard : shortIp).push(item);
    }
    const hasTwoSlots = this.acquireInFlight + 1 < MAX_ACQUIRE_IN_FLIGHT;
    if (!hasTwoSlots) this.acquireQueue.defer(shortIp);
    void this.runAcquireBatch(activeClient, standard, piggyback);
    if (hasTwoSlots) void this.runAcquireBatch(activeClient, shortIp);
  }
  private async runAcquireBatch(
    redis: RedisClient,
    items: PendingAcquire[],
    piggybackReleases?: PendingRelease[],
  ): Promise<void> {
    const relGroups = piggybackReleases ? groupPiggybackReleases(piggybackReleases) : undefined;
    const buildArgs = () =>
      buildBatchAcquireArgs(items, relGroups, (ip) => this.connection.ingressKeyFor(ip));
    let encoded = buildArgs();
    let monotonicNow = performance.now();
    while (encoded.earliestIpDeadline !== undefined && encoded.earliestIpDeadline <= monotonicNow) {
      items = items.filter((item) => {
        if (item.ingressDeadline === undefined || item.ingressDeadline > monotonicNow) return true;
        item.resolve(failAcquire(item.ingressIp));
        return false;
      });
      if (!items.length) {
        if (piggybackReleases) {
          releaseRedisPermits(
            piggybackReleases,
            () => this.connection.stopped,
            this.recordOrphanedRelease,
          );
        }
        if (this.acquireQueue.length) this.scheduleAcquireFlush();
        return;
      }
      encoded = buildArgs();
      monotonicNow = performance.now();
    }
    const { shaArgs, minIpTimeoutMs, earliestIpDeadline } = encoded;
    const standardDeadline = monotonicNow + ACQUIRE_TIMEOUT_MS;
    const deadline = earliestIpDeadline ?? standardDeadline;
    const batchTimeoutMs = Math.min(
      minIpTimeoutMs ?? ACQUIRE_TIMEOUT_MS,
      Math.ceil(deadline - monotonicNow),
    );
    const sentAtMs = Date.now();
    this.acquireInFlight++;
    const n = items.length;
    let expired = false;
    const work = evalPermitPrepared(redis, BATCH_ACQUIRE_LUA, shaArgs, () => {
      expired ||= performance.now() >= deadline;
      return !expired;
    });
    const recoverAcquires = (at: number) => {
      if (this.connection.stopped) return;
      for (const item of items) {
        this.releaseRecovery.record(item.keys.concKey, item.member, at + item.leaseTtlMs);
      }
      this.scheduleReleaseRecoveryFlush();
    };
    try {
      const raw = await withRedisDeadline(work, batchTimeoutMs, () => {
        expired = true;
      });
      if (earliestIpDeadline !== undefined && performance.now() >= earliestIpDeadline) {
        expired = true;
        throw new Error("Redis acquire deadline exceeded");
      }
      if (!Array.isArray(raw) || raw.length !== n) {
        throw new Error("Invalid Redis rate limit reply");
      }
      this.connection.reportAcquireSuccess();
      const disconnected =
        this.connection.stopped ||
        this.connection.commandClient !== redis ||
        !this.connection.active;
      for (let i = 0; i < n; i++) {
        const it = items[i]!;
        const status: unknown = raw[i];
        const denied = decodeAcquireFailure(status, it.ingressIp);
        if (denied) {
          if (!denied.ok && it.trackLoad) this.loadTracker.onDenied(it.keys.concKey, denied.reason);
          it.resolve(denied);
        } else if (disconnected) {
          if (redis.connected) {
            void redis.send("ZREM", [it.keys.concKey, it.member]).catch(() => {
              if (!this.connection.stopped) {
                this.recordOrphanedRelease(it.keys.concKey, it.member, sentAtMs + it.leaseTtlMs);
              }
            });
          } else if (!this.connection.stopped) {
            this.recordOrphanedRelease(it.keys.concKey, it.member, sentAtMs + it.leaseTtlMs);
          }
          it.resolve(failAcquire(it.ingressIp));
        } else {
          const onAdjusted = it.trackLoad
            ? this.loadTracker.onGranted(it.keys.concKey, Number(it.estimatedTokens))
            : undefined;
          it.resolve(
            this.registerPermit(
              it.keys.concKey,
              it.member,
              it.leaseTtlMs,
              it.leaseTtlStr,
              it.onRevoke,
              sentAtMs,
              redisTokenSettlement(
                it,
                status,
                () => this.connection.commandClient === redis,
                onAdjusted,
              ),
            ),
          );
        }
      }
    } catch {
      if (!this.connection.stopped && piggybackReleases) {
        for (const release of piggybackReleases) {
          this.releaseRecovery.record(release.concKey, release.member, release.expiresAtMs);
        }
      }
      recoverAcquires(sentAtMs);
      for (const it of items) it.resolve(failAcquire(it.ingressIp));
      if (!expired || batchTimeoutMs >= ACQUIRE_TIMEOUT_MS || !redis.connected) {
        this.connection.reportAcquireFailure(redis);
      }
      if (expired) {
        if (this.acquireInFlight < MAX_ACQUIRE_IN_FLIGHT && this.acquireQueue.length) {
          this.scheduleAcquireFlush();
        }
        let stalled = false;
        const markStalled = () => {
          stalled = true;
          this.stalledAcquireBatches++;
          if (this.acquireInFlight >= MAX_ACQUIRE_IN_FLIGHT) this.failPendingFor();
        };
        const remaining = standardDeadline - performance.now();
        let stallTimer: ReturnType<typeof setTimeout> | undefined;
        if (remaining <= 0 || batchTimeoutMs === ACQUIRE_TIMEOUT_MS) {
          markStalled();
        } else {
          stallTimer = setTimeout(markStalled, remaining);
          stallTimer.unref();
        }
        const late = await work.catch(() => undefined);
        clearTimeout(stallTimer);
        if (stalled) this.stalledAcquireBatches--;
        recoverAcquires(Date.now());
        await refundAbandonedRateLimitTokens(redis, items, late);
      }
    } finally {
      this.acquireInFlight--;
      if (
        this.acquireQueue.length > 0 &&
        !this.connection.stopped &&
        this.acquireInFlight < MAX_ACQUIRE_IN_FLIGHT
      ) {
        this.scheduleAcquireFlush();
      }
    }
  }
  acquireRateLimit(
    key: string,
    limits: { rpm: number; tpm: number; concurrency: number },
    estimatedTokens: number,
    leaseTtlMs = 120_000,
    onRevoke?: () => void,
    ingressIp?: IngressIpCheck,
  ): Promise<RateLimitAcquireResult> {
    if (!this.connection.redisUrl) {
      if (ingressIp) return Promise.resolve({ ok: false, reason: "ingress_quota_unavailable" });
      return Promise.resolve(this.localLimiter.acquire(key, limits, estimatedTokens));
    }
    const redis = this.connection.commandClient;
    if (this.stalledAcquireBatches > 0 && this.acquireInFlight >= MAX_ACQUIRE_IN_FLIGHT)
      return Promise.resolve(failAcquire(ingressIp));
    if (!redis?.connected || !this.connection.active || this.connection.stopped) {
      return Promise.resolve(failAcquire(ingressIp));
    }
    const keys = this.getKeyTriple(key);
    const member = `${this.memberPrefix}${++this.permitSeq}`;
    const safeTpmLimit = Math.min(limits.tpm, Number.MAX_SAFE_INTEGER);
    return new Promise<RateLimitAcquireResult>((resolve) => {
      this.acquireQueue.push({
        redis,
        keys,
        trackLoad: key.startsWith("channel:"),
        rpm: String(limits.rpm),
        tpm: String(safeTpmLimit),
        concurrency: String(limits.concurrency),
        estimatedTokens: String(estimatedTokens),
        leaseTtlMs,
        leaseTtlStr: String(leaseTtlMs),
        member,
        ingressIp,
        ingressDeadline:
          ingressIp && ingressIp.timeoutMs < ACQUIRE_TIMEOUT_MS
            ? performance.now() + ingressIp.timeoutMs
            : undefined,
        onRevoke,
        resolve,
      });
      if (
        this.acquireQueue.length >= ACQUIRE_BATCH_MAX &&
        this.acquireInFlight < MAX_ACQUIRE_IN_FLIGHT
      ) {
        this.flushAcquires();
        return;
      }
      if (
        this.acquireInFlight === 0 ||
        this.stalledAcquireBatches > 0 ||
        leaseTtlMs < 3000 ||
        this.sweepPermits.size + this.shortPermits.size < 4
      ) {
        this.scheduleAcquireFlush();
      }
    });
  }
  private stopPermitTimers(): void {
    this.releaseRecovery.stopTimer();
    if (this.releaseTimer) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = undefined;
    }
  }
  private onPermitsDisconnected(): void {
    const now = Date.now();
    for (const entry of this.sweepPermits) {
      entry.renewing = false;
      if (now >= entry.confirmedExpiresAtMs - entry.safetyMarginMs) {
        this.revokePermit(entry, false);
      }
    }
    for (const entry of this.shortPermits) {
      entry.renewing = false;
      if (now >= entry.confirmedExpiresAtMs - entry.safetyMarginMs) {
        this.revokePermit(entry, true);
      } else {
        this.scheduleShortRenew(entry);
      }
    }
    this.resumePermitRenewal();
  }
  private resumePermitRenewal(): void {
    if (this.sweepPermits.size > 0) this.ensureSweepTimer();
  }
  private closePermits(): void {
    this.stopSweep();
    this.failPendingFor();
    this.pendingReleases = [];
    this.releaseRecovery.clear();
    for (const [set, isShort] of [
      [this.shortPermits, true],
      [this.sweepPermits, false],
    ] as const) {
      const items = [...set];
      set.clear();
      for (const entry of items) this.revokePermit(entry, isShort);
    }
  }
}

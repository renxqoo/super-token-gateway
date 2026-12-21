import type { SQL } from "bun";
import { apiKeyLeaseKey, type ActiveApiKeyLease } from "./key-leases.ts";
import {
  closeApiKeyLease,
  closeIdleApiKeyLeaseBatch,
  renewOwnedApiKeyLeases,
} from "./key-lease-closure.ts";

export function createApiKeyLeaseStore(deps: {
  db: SQL;
  nodeId: string;
  leaseTtlMs: number;
  idleReleaseMs: number;
  renewMarginMs: number;
  closeBatchSize: number;
  onLeaseRenewalFailure?: () => void;
  releasingLeases: Map<string, Promise<unknown>>;
  bumpInvalidation: (key: string) => void;
  bumpAllInvalidations: () => void;
  pendingRefill: (key: string) => Promise<void> | undefined;
  hasUnmaterialized: (leaseId: string) => boolean;
  onClosed: (leaseId: string) => void;
}) {
  const activeByKey = new Map<string, ActiveApiKeyLease>();
  const byId = new Map<string, ActiveApiKeyLease>();
  const closing = new Set<ActiveApiKeyLease>();

  function retire(lease: ActiveApiKeyLease): void {
    lease.closing = true;
    const kk = apiKeyLeaseKey(lease.apiKeyId);
    if (activeByKey.get(kk) === lease) {
      activeByKey.delete(kk);
    }
    closing.add(lease);
  }

  function invalidate(apiKeyId: string): void {
    const kk = apiKeyLeaseKey(apiKeyId);
    deps.bumpInvalidation(kk);
    const existing = activeByKey.get(kk);
    if (existing) retire(existing);
  }

  function invalidateAll(): void {
    deps.bumpAllInvalidations();
    for (const [kk, existing] of activeByKey) {
      deps.bumpInvalidation(kk);
      retire(existing);
    }
    activeByKey.clear();
  }

  function register(lease: ActiveApiKeyLease): void {
    const kk = apiKeyLeaseKey(lease.apiKeyId);
    const leaseId = lease.leaseId.toLowerCase();
    lease.leaseId = leaseId;
    lease.apiKeyId = kk;
    lease.billingAccountId = lease.billingAccountId.toLowerCase();
    const previous = activeByKey.get(kk);
    if (previous) retire(previous);
    byId.set(leaseId, lease);
    activeByKey.set(kk, lease);
  }

  function forgetClosed(leaseId: string): void {
    const id = leaseId.toLowerCase();
    const local = byId.get(id);
    if (!local) return;
    retire(local);
    closing.delete(local);
    byId.delete(id);
    deps.onClosed(id);
  }

  function closeInPg(leaseId: string, expiredOnly = false): Promise<boolean> {
    const id = leaseId.toLowerCase();
    if (deps.releasingLeases.has(id)) return Promise.resolve(false);
    let run!: Promise<boolean>;
    run = (async () => {
      try {
        const closed = await closeApiKeyLease(deps.db, id, expiredOnly);
        if (closed === null || (expiredOnly && !closed)) return false;
        forgetClosed(id);
        return closed;
      } finally {
        if (deps.releasingLeases.get(id) === run) deps.releasingLeases.delete(id);
      }
    })();
    deps.releasingLeases.set(id, run);
    return run;
  }

  async function closeIdleBatch(items: ActiveApiKeyLease[]): Promise<void> {
    if (items.length < 2 || deps.closeBatchSize < 2) return;
    const nowMs = Date.now();
    const eligible: ActiveApiKeyLease[] = [];
    for (const lease of items) {
      if (
        lease.inFlightHolds === 0 &&
        (lease.windowExpiresAtMs === null || lease.windowExpiresAtMs > nowMs + 1000) &&
        !deps.releasingLeases.has(lease.leaseId)
      ) {
        eligible.push(lease);
      }
    }
    for (let i = 0; i < eligible.length; i += deps.closeBatchSize) {
      const ids = eligible
        .slice(i, i + deps.closeBatchSize)
        .map((lease) => lease.leaseId)
        .filter((id) => !deps.releasingLeases.has(id));
      if (ids.length < 2) continue;
      let run!: Promise<void>;
      run = (async () => {
        try {
          const closed = await closeIdleApiKeyLeaseBatch(deps.db, deps.nodeId, ids);
          for (const id of closed) forgetClosed(id);
        } catch {
          void 0;
        } finally {
          for (const id of ids) {
            if (deps.releasingLeases.get(id) === run) deps.releasingLeases.delete(id);
          }
        }
      })();
      for (const id of ids) deps.releasingLeases.set(id, run);
      await run;
    }
  }

  function isReclaimable(
    lease: ActiveApiKeyLease,
    attachedLeaseId?: string | null,
    allowBusy = false,
  ): boolean {
    if (allowBusy) return !deps.hasUnmaterialized(lease.leaseId);
    return (
      lease.inFlightHolds === 0 ||
      (attachedLeaseId !== undefined &&
        attachedLeaseId !== null &&
        lease.leaseId === attachedLeaseId.toLowerCase() &&
        lease.inFlightHolds === 1)
    );
  }

  function reclaimIdle(
    apiKeyId: string,
    includeActive = false,
    attachedLeaseId?: string | null,
    allowBusy = false,
  ): Promise<void> | null {
    const kk = apiKeyLeaseKey(apiKeyId);
    const seen = new Set<string>();
    const waits: Promise<unknown>[] = [];
    const followUpIds: string[] = [];
    if (includeActive) {
      deps.bumpInvalidation(kk);
      const pendingRefill = deps.pendingRefill(kk);
      if (pendingRefill) waits.push(pendingRefill);
    }
    const consider = (lease: ActiveApiKeyLease, isActive: boolean) => {
      if (seen.has(lease.leaseId) || lease.apiKeyId !== kk) return;
      seen.add(lease.leaseId);
      const inFlight = deps.releasingLeases.get(lease.leaseId);
      const reclaimable = isReclaimable(lease, attachedLeaseId, allowBusy);
      if (inFlight) {
        waits.push(inFlight);
        if (reclaimable && (!isActive || includeActive)) {
          if (isActive) retire(lease);
          followUpIds.push(lease.leaseId);
        }
        return;
      }
      if (!reclaimable) return;
      if (isActive) {
        if (!includeActive) return;
        retire(lease);
      }
      waits.push(closeInPg(lease.leaseId, false).catch(() => false));
    };
    const active = activeByKey.get(kk);
    if (active) consider(active, true);
    for (const lease of closing) consider(lease, false);
    if (waits.length === 0) return null;
    return (async () => {
      await Promise.allSettled(waits);
      for (const id of followUpIds) {
        const stillOpen = byId.get(id);
        if (!stillOpen || !isReclaimable(stillOpen, attachedLeaseId, allowBusy)) continue;
        const pending = deps.releasingLeases.get(id);
        if (pending) {
          await pending.catch(() => undefined);
        } else {
          await closeInPg(id, false).catch(() => false);
        }
      }
    })();
  }

  function hasIdleActive(apiKeyId: string): boolean {
    const active = activeByKey.get(apiKeyLeaseKey(apiKeyId));
    return Boolean(active && isReclaimable(active, undefined, true));
  }

  function hasIdle(apiKeyId: string, attachedLeaseId?: string | null): boolean {
    const kk = apiKeyLeaseKey(apiKeyId);
    const active = activeByKey.get(kk);
    if (
      active &&
      (isReclaimable(active, attachedLeaseId, true) || deps.releasingLeases.has(active.leaseId))
    ) {
      return true;
    }
    for (const lease of closing) {
      if (
        lease.apiKeyId === kk &&
        (isReclaimable(lease, attachedLeaseId, true) || deps.releasingLeases.has(lease.leaseId))
      ) {
        return true;
      }
    }
    return false;
  }

  async function maintain(
    nowMs: number,
    forceReleaseAll: boolean,
    closeInParallel: <T>(items: T[], worker: (item: T) => Promise<void>) => Promise<void>,
    closeOwnedLease: (leaseId: string, close: (id: string) => Promise<boolean>) => Promise<void>,
  ): Promise<void> {
    const toClose: ActiveApiKeyLease[] = [];
    const toRenew: string[] = [];
    for (const kl of activeByKey.values()) {
      const windowNearExpiry =
        kl.windowExpiresAtMs !== null && nowMs + 2000 >= kl.windowExpiresAtMs;
      if (
        forceReleaseAll ||
        windowNearExpiry ||
        (kl.inFlightHolds === 0 &&
          (nowMs >= kl.expiresAtMs || nowMs - kl.lastUsedAtMs >= deps.idleReleaseMs))
      ) {
        retire(kl);
      } else if (
        kl.inFlightHolds > 0 &&
        kl.expiresAtMs - nowMs < deps.renewMarginMs &&
        (kl.windowExpiresAtMs === null || kl.windowExpiresAtMs - nowMs > 2000)
      ) {
        toRenew.push(kl.leaseId);
      }
    }
    for (const kl of closing) {
      if (forceReleaseAll || kl.inFlightHolds === 0) {
        toClose.push(kl);
      }
    }
    if (toRenew.length > 0) {
      const expiries = await renewOwnedApiKeyLeases(
        deps.db,
        deps.nodeId,
        toRenew,
        deps.leaseTtlMs,
        deps.onLeaseRenewalFailure,
      );
      for (const id of toRenew) {
        const lease = byId.get(id);
        if (!lease) continue;
        const expires = expiries.get(id);
        if (expires === undefined) retire(lease);
        else lease.expiresAtMs = Math.max(lease.expiresAtMs, expires);
      }
    }
    await closeIdleBatch(toClose);
    await closeInParallel(
      toClose.filter((kl) => closing.has(kl)),
      (kl) => closeOwnedLease(kl.leaseId, closeInPg),
    );
  }

  function discard(fresh: ActiveApiKeyLease): Promise<boolean> {
    fresh.closing = true;
    const id = fresh.leaseId.toLowerCase();
    fresh.leaseId = id;
    fresh.apiKeyId = apiKeyLeaseKey(fresh.apiKeyId);
    fresh.billingAccountId = fresh.billingAccountId.toLowerCase();
    byId.set(id, fresh);
    closing.add(fresh);
    return closeInPg(id, false).catch(() => false);
  }

  return {
    active: (apiKeyId: string) => activeByKey.get(apiKeyLeaseKey(apiKeyId)),
    has: (apiKeyId: string) => activeByKey.has(apiKeyLeaseKey(apiKeyId)),
    byId: (leaseId: string) => byId.get(leaseId.toLowerCase()),
    retire,
    invalidate,
    invalidateAll,
    register,
    discard,
    closeInPg,
    reclaimIdle,
    hasIdleActive,
    hasIdle,
    maintain,
  };
}

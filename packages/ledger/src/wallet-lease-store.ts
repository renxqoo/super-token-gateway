import type { SQL } from "bun";
import type { ActiveWalletLease } from "./leases.ts";
import { closeIdleWalletLeaseBatch, closeWalletLease, renewOwnedLeases } from "./lease-closure.ts";
import { walletKey } from "./funds.ts";

export function createWalletLeaseStore(deps: {
  db: SQL;
  nodeId: string;
  leaseTtlMs: number;
  idleReleaseMs: number;
  renewMarginMs: number;
  closeBatchSize: number;
  onLeaseRenewalFailure?: () => void;
  releasingLeases: Map<string, Promise<unknown>>;
  bumpInvalidation: (key: string) => void;
  pendingRefill: (key: string) => Promise<void> | undefined;
}) {
  const activeByKey = new Map<string, ActiveWalletLease>();
  const byId = new Map<string, ActiveWalletLease>();
  const closing = new Set<ActiveWalletLease>();

  function retire(lease: ActiveWalletLease): void {
    lease.closing = true;
    const wk = walletKey(lease.billingAccountId, lease.currency);
    if (activeByKey.get(wk) === lease) {
      activeByKey.delete(wk);
    }
    closing.add(lease);
  }

  function invalidate(billingAccountId: string, currency: string): void {
    const wk = walletKey(billingAccountId, currency);
    deps.bumpInvalidation(wk);
    const existing = activeByKey.get(wk);
    if (existing) retire(existing);
  }

  function register(lease: ActiveWalletLease): void {
    const key = walletKey(lease.billingAccountId, lease.currency);
    const previous = activeByKey.get(key);
    if (previous) retire(previous);
    byId.set(lease.leaseId, lease);
    activeByKey.set(key, lease);
  }

  function forgetClosed(leaseId: string): void {
    const local = byId.get(leaseId);
    if (!local) return;
    retire(local);
    closing.delete(local);
    byId.delete(leaseId);
  }

  function closeInPg(leaseId: string, expiredOnly = false): Promise<boolean> {
    if (deps.releasingLeases.has(leaseId)) return Promise.resolve(false);
    let run!: Promise<boolean>;
    run = (async () => {
      try {
        const closed = await closeWalletLease(deps.db, leaseId, expiredOnly);
        if (closed === null || (expiredOnly && !closed)) return false;
        forgetClosed(leaseId);
        return closed;
      } finally {
        if (deps.releasingLeases.get(leaseId) === run) deps.releasingLeases.delete(leaseId);
      }
    })();
    deps.releasingLeases.set(leaseId, run);
    return run;
  }

  function discard(fresh: ActiveWalletLease): Promise<boolean> {
    fresh.closing = true;
    byId.set(fresh.leaseId, fresh);
    closing.add(fresh);
    return closeInPg(fresh.leaseId, false).catch(() => false);
  }

  async function closeIdleBatch(items: ActiveWalletLease[]): Promise<void> {
    if (items.length < 2 || deps.closeBatchSize < 2) return;
    const byWallet = new Map<string, ActiveWalletLease>();
    for (const lease of items) {
      if (
        lease.inFlightHolds === 0 &&
        lease.earliestLotExpiresAtMs === null &&
        !deps.releasingLeases.has(lease.leaseId)
      ) {
        byWallet.set(lease.walletId, lease);
      }
    }
    const eligible = [...byWallet.values()];
    for (let i = 0; i < eligible.length; i += deps.closeBatchSize) {
      const ids = eligible
        .slice(i, i + deps.closeBatchSize)
        .map((lease) => lease.leaseId)
        .filter((id) => !deps.releasingLeases.has(id));
      if (ids.length < 2) continue;
      let run!: Promise<void>;
      run = (async () => {
        try {
          const closed = await closeIdleWalletLeaseBatch(deps.db, deps.nodeId, ids);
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

  function isReclaimable(lease: ActiveWalletLease, attachedLeaseId?: string | null): boolean {
    return (
      lease.inFlightHolds === 0 ||
      (attachedLeaseId !== undefined &&
        attachedLeaseId !== null &&
        lease.leaseId === attachedLeaseId &&
        lease.inFlightHolds === 1)
    );
  }

  function runReclaim(
    predicate: (lease: ActiveWalletLease) => boolean,
    includeActive: boolean,
    attachedLeaseId?: string | null,
  ): Promise<void> | null {
    const seen = new Set<string>();
    const waits: Promise<unknown>[] = [];
    const followUpIds: string[] = [];
    const consider = (lease: ActiveWalletLease, isActive: boolean) => {
      if (seen.has(lease.leaseId) || !predicate(lease)) return;
      seen.add(lease.leaseId);
      if (includeActive) {
        const wk = walletKey(lease.billingAccountId, lease.currency);
        deps.bumpInvalidation(wk);
        const pendingRefill = deps.pendingRefill(wk);
        if (pendingRefill) waits.push(pendingRefill);
      }
      const inFlight = deps.releasingLeases.get(lease.leaseId);
      const reclaimable = isReclaimable(lease, attachedLeaseId);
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
    for (const lease of activeByKey.values()) consider(lease, true);
    for (const lease of closing) consider(lease, false);
    if (waits.length === 0) return null;
    return (async () => {
      await Promise.allSettled(waits);
      for (const id of followUpIds) {
        const stillOpen = byId.get(id);
        if (!stillOpen || !isReclaimable(stillOpen, attachedLeaseId)) continue;
        const pending = deps.releasingLeases.get(id);
        if (pending) {
          await pending.catch(() => undefined);
        } else {
          await closeInPg(id, false).catch(() => false);
        }
      }
    })();
  }

  function reclaimIdle(
    billingAccountId: string,
    currency: string,
    includeActive = false,
  ): Promise<void> | null {
    return runReclaim(
      (lease) => lease.billingAccountId === billingAccountId && lease.currency === currency,
      includeActive,
    );
  }

  function hasIdleActive(billingAccountId: string, currency: string): boolean {
    const active = activeByKey.get(walletKey(billingAccountId, currency));
    return Boolean(active && active.inFlightHolds === 0);
  }

  function hasIdleByWalletId(walletId: string, attachedLeaseId?: string | null): boolean {
    for (const lease of activeByKey.values()) {
      if (
        lease.walletId === walletId &&
        (isReclaimable(lease, attachedLeaseId) || deps.releasingLeases.has(lease.leaseId))
      ) {
        return true;
      }
    }
    for (const lease of closing) {
      if (
        lease.walletId === walletId &&
        (isReclaimable(lease, attachedLeaseId) || deps.releasingLeases.has(lease.leaseId))
      ) {
        return true;
      }
    }
    return false;
  }

  function reclaimIdleByWalletId(
    walletId: string,
    includeActive = false,
    attachedLeaseId?: string | null,
  ): Promise<void> | null {
    return runReclaim((lease) => lease.walletId === walletId, includeActive, attachedLeaseId);
  }

  async function maintain(
    nowMs: number,
    forceReleaseAll: boolean,
    closeInParallel: <T>(items: T[], worker: (item: T) => Promise<void>) => Promise<void>,
    closeOwnedLease: (leaseId: string, close: (id: string) => Promise<boolean>) => Promise<void>,
  ): Promise<void> {
    const toClose: ActiveWalletLease[] = [];
    const toRenew: string[] = [];
    for (const wl of activeByKey.values()) {
      const lotNearExpiry =
        wl.earliestLotExpiresAtMs !== null && nowMs + 1000 >= wl.earliestLotExpiresAtMs;
      if (
        forceReleaseAll ||
        lotNearExpiry ||
        (wl.inFlightHolds === 0 &&
          (nowMs >= wl.expiresAtMs || nowMs - wl.lastUsedAtMs >= deps.idleReleaseMs))
      ) {
        retire(wl);
      } else if (wl.inFlightHolds > 0 && wl.expiresAtMs - nowMs < deps.renewMarginMs) {
        toRenew.push(wl.leaseId);
      }
    }
    for (const wl of closing) {
      if (forceReleaseAll || wl.inFlightHolds === 0) {
        toClose.push(wl);
      }
    }
    if (toRenew.length > 0) {
      const expiries = await renewOwnedLeases(
        deps.db,
        "wallet",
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
      toClose.filter((wl) => closing.has(wl)),
      (wl) => closeOwnedLease(wl.leaseId, closeInPg),
    );
  }

  return {
    active: (key: string) => activeByKey.get(key),
    has: (key: string) => activeByKey.has(key),
    hasAny: () => activeByKey.size > 0,
    byId: (id: string) => byId.get(id),
    retire,
    invalidate,
    register,
    discard,
    closeInPg,
    reclaimIdle,
    hasIdleActive,
    hasIdleByWalletId,
    reclaimIdleByWalletId,
    maintain,
  };
}

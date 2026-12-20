import type { SQL } from "bun";
import { type ActiveSupplierLease, type ActiveWalletLease, type LeasedHoldMeta } from "./leases.ts";
import {
  closeIdleWalletLeaseBatch,
  closeSupplierLease,
  closeWalletLease,
  renewOwnedLeases,
  sweepExpiredLeaseBatch,
  type LeaseSweepCursor,
} from "./lease-closure.ts";
import { createLeaseRefillController } from "./lease-refill.ts";
import { initialSupplierHold } from "./supplier-reservations.ts";
import type { AcquireHoldInput, SupplierHoldEntry } from "./types.ts";
import { walletKey, supplierKey, walletLane } from "./funds.ts";

type HoldAttachments = {
  meta: LeasedHoldMeta;
  wallet: boolean;
  supplier: boolean;
};

const LEASE_TTL_MS = 15_000;
const LEASE_RENEW_MARGIN_MS = 6_000;
const LEASE_IDLE_RELEASE_MS = 2500;
const MAX_RELEASED_UNMATERIALIZED_IDS = 4096;

export type ReleaseUnmaterializedOptions = {
  retireLeases?: boolean;
  restoreMemory?: boolean;
  markReleased?: boolean;
};

export type LeaseOptions = {
  nodeId?: string;
  enableLeases?: boolean;
  leaseIdleReleaseMs?: number;
  walletLeaseIdleReleaseMs?: number;
  leaseTtlMs?: number;
  onLeaseRenewalFailure?: () => void;
};

export type FastHoldRequest = {
  input: AcquireHoldInput;
  attempt: SupplierHoldEntry;
  customerAtoms: bigint;
  supplierAtoms: bigint;
  walletLease: ActiveWalletLease;
  supplierLease: ActiveSupplierLease;
};

export type LeaseManager = ReturnType<typeof createLeaseManager>;

export function createLeaseManager(db: SQL, options: LeaseOptions, walletCloseBatchSize: number) {
  const nodeId = options.nodeId ?? crypto.randomUUID();
  const leaseEnabled = options.enableLeases ?? true;
  const leaseIdleReleaseMs = options.leaseIdleReleaseMs ?? LEASE_IDLE_RELEASE_MS;
  const walletLeaseIdleReleaseMs = options.walletLeaseIdleReleaseMs ?? leaseIdleReleaseMs;
  const leaseTtlMs = options.leaseTtlMs ?? LEASE_TTL_MS;
  const renewMarginMs = Math.min(LEASE_RENEW_MARGIN_MS, Math.floor(leaseTtlMs / 2));
  let draining = false;
  const activeWalletLeases = new Map<string, ActiveWalletLease>();
  const walletLeasesById = new Map<string, ActiveWalletLease>();
  const closingWalletLeases = new Set<ActiveWalletLease>();

  const activeSupplierLeases = new Map<string, ActiveSupplierLease>();
  const supplierLeasesById = new Map<string, ActiveSupplierLease>();
  const closingSupplierLeases = new Set<ActiveSupplierLease>();

  const leasedHolds = new Map<string, HoldAttachments>();
  const releasedUnmaterializedIds = new Set<string>();
  const pendingDetachments = new Map<
    string,
    { count: number; wallet: boolean; supplier: boolean }
  >();
  const releasingLeases = new Map<string, Promise<unknown>>();
  const refills = createLeaseRefillController({
    db,
    nodeId,
    leaseTtlMs,
    canAcquire: () => leaseEnabled && !draining,
    activeWallet: (key) => activeWalletLeases.get(key),
    activeSupplier: (key) => activeSupplierLeases.get(key),
    registerWallet,
    registerSupplier,
    discardWallet: (fresh) => {
      fresh.closing = true;
      walletLeasesById.set(fresh.leaseId, fresh);
      closingWalletLeases.add(fresh);
      return closeWalletLeaseInPg(fresh.leaseId, false).catch(() => false);
    },
    discardSupplier: (fresh) => {
      fresh.closing = true;
      supplierLeasesById.set(fresh.leaseId, fresh);
      closingSupplierLeases.add(fresh);
      return closeSupplierLeaseInPg(fresh.leaseId, false).catch(() => false);
    },
  });

  function retireWalletLease(lease: ActiveWalletLease): void {
    lease.closing = true;
    const wk = walletKey(lease.billingAccountId, lease.currency);
    if (activeWalletLeases.get(wk) === lease) {
      activeWalletLeases.delete(wk);
    }
    closingWalletLeases.add(lease);
  }

  const supplierLeaseKey = (key: string, lane: number) => `${key}:${lane}`;

  function retireSupplierLease(lease: ActiveSupplierLease): void {
    lease.closing = true;
    const sk = supplierLeaseKey(supplierKey(lease.accountId, lease.currency), lease.lane);
    refills.bumpSupplierInvalidation(sk);
    if (activeSupplierLeases.get(sk) === lease) {
      activeSupplierLeases.delete(sk);
    }
    closingSupplierLeases.add(lease);
  }

  function invalidateWallet(billingAccountId: string, currency: string): void {
    const wk = walletKey(billingAccountId, currency);
    refills.bumpWalletInvalidation(wk);
    const existing = activeWalletLeases.get(wk);
    if (existing) retireWalletLease(existing);
  }

  function detachLocalSide(
    requestId: string,
    side: "wallet" | "supplier",
    detachedLeaseId: string | null,
    atoms: bigint,
  ): void {
    const key = requestId.toLowerCase();
    const attachment = leasedHolds.get(key);
    if (!attachment?.[side]) return;
    const ownId =
      side === "wallet" ? attachment.meta.walletLeaseId : attachment.meta.supplierLeaseId;
    if (detachedLeaseId && detachedLeaseId !== ownId) return;
    attachment[side] = false;
    if (!attachment.wallet && !attachment.supplier) leasedHolds.delete(key);
    const lease = side === "wallet" ? walletLeasesById.get(ownId) : supplierLeasesById.get(ownId);
    if (!lease) return;
    if (lease.inFlightHolds > 0) lease.inFlightHolds--;
    if (detachedLeaseId) {
      lease.remainingInPg = lease.remainingInPg >= atoms ? lease.remainingInPg - atoms : 0n;
    } else if ("walletId" in lease) {
      retireWalletLease(lease);
    } else {
      retireSupplierLease(lease);
    }
  }

  function notifyLocalSide(
    requestId: string,
    side: "wallet" | "supplier",
    detachedLeaseId: string | null,
    atoms: bigint,
  ): void {
    const pending = pendingDetachments.get(requestId.toLowerCase());
    if (pending && detachedLeaseId === null) {
      pending[side] = true;
      return;
    }
    detachLocalSide(requestId, side, detachedLeaseId, atoms);
  }

  function notifyDetachedLocal(
    requestId: string,
    detachedWalletLeaseId: string | null,
    heldCustomer: bigint,
    detachedSupplierLeaseId: string | null,
    detachedSupplierAtoms: bigint,
  ): void {
    notifyLocalSide(requestId, "wallet", detachedWalletLeaseId, heldCustomer);
    notifyLocalSide(requestId, "supplier", detachedSupplierLeaseId, detachedSupplierAtoms);
  }

  async function trackHoldDetachment<T>(requestId: string, run: () => Promise<T>): Promise<T> {
    const key = requestId.toLowerCase();
    const pending = pendingDetachments.get(key) ?? {
      count: 0,
      wallet: false,
      supplier: false,
    };
    pendingDetachments.set(key, pending);
    pending.count++;
    try {
      return await run();
    } finally {
      if (--pending.count === 0) {
        pendingDetachments.delete(key);
        if (pending.wallet) detachLocalSide(requestId, "wallet", null, 0n);
        if (pending.supplier) detachLocalSide(requestId, "supplier", null, 0n);
      }
    }
  }

  function notifySupplierDetachedLocal(
    requestId: string,
    detachedSupplierLeaseId: string | null,
    detachedSupplierAtoms: bigint,
  ): void {
    notifyLocalSide(requestId, "supplier", detachedSupplierLeaseId, detachedSupplierAtoms);
  }

  function rebindHoldAttempt(requestId: string, attempt: SupplierHoldEntry): void {
    const meta = leasedHolds.get(requestId.toLowerCase())?.meta;
    if (!meta) return;
    meta.attempt = attempt;
  }

  function forgetClosedWalletLease(leaseId: string): void {
    const local = walletLeasesById.get(leaseId);
    if (!local) return;
    retireWalletLease(local);
    closingWalletLeases.delete(local);
    walletLeasesById.delete(leaseId);
  }

  function closeWalletLeaseInPg(leaseId: string, expiredOnly = false): Promise<boolean> {
    if (releasingLeases.has(leaseId)) return Promise.resolve(false);
    let run!: Promise<boolean>;
    run = (async () => {
      try {
        const closed = await closeWalletLease(db, leaseId, expiredOnly);
        if (closed === null || (expiredOnly && !closed)) return false;
        forgetClosedWalletLease(leaseId);
        return closed;
      } finally {
        if (releasingLeases.get(leaseId) === run) releasingLeases.delete(leaseId);
      }
    })();
    releasingLeases.set(leaseId, run);
    return run;
  }

  async function closeIdleWalletLeases(items: ActiveWalletLease[]): Promise<void> {
    if (items.length < 2 || walletCloseBatchSize < 2) return;
    const byWallet = new Map<string, ActiveWalletLease>();
    for (const lease of items) {
      if (
        lease.inFlightHolds === 0 &&
        lease.earliestLotExpiresAtMs === null &&
        !releasingLeases.has(lease.leaseId)
      ) {
        byWallet.set(lease.walletId, lease);
      }
    }
    const eligible = [...byWallet.values()];
    for (let i = 0; i < eligible.length; i += walletCloseBatchSize) {
      const ids = eligible
        .slice(i, i + walletCloseBatchSize)
        .map((lease) => lease.leaseId)
        .filter((id) => !releasingLeases.has(id));
      if (ids.length < 2) continue;
      let run!: Promise<void>;
      run = (async () => {
        try {
          const closed = await closeIdleWalletLeaseBatch(db, nodeId, ids);
          for (const id of closed) forgetClosedWalletLease(id);
        } catch {
          void 0;
        } finally {
          for (const id of ids) {
            if (releasingLeases.get(id) === run) releasingLeases.delete(id);
          }
        }
      })();
      for (const id of ids) releasingLeases.set(id, run);
      await run;
    }
  }

  function closeSupplierLeaseInPg(leaseId: string, expiredOnly = false): Promise<boolean> {
    if (releasingLeases.has(leaseId)) return Promise.resolve(false);
    let run!: Promise<boolean>;
    run = (async () => {
      try {
        const closed = await closeSupplierLease(db, leaseId, expiredOnly);
        if (closed === null || (expiredOnly && !closed)) return false;
        const local = supplierLeasesById.get(leaseId);
        if (local) {
          retireSupplierLease(local);
          closingSupplierLeases.delete(local);
          supplierLeasesById.delete(leaseId);
        }
        return closed;
      } finally {
        if (releasingLeases.get(leaseId) === run) releasingLeases.delete(leaseId);
      }
    })();
    releasingLeases.set(leaseId, run);
    return run;
  }

  async function maintainLeases(forceReleaseAll = false): Promise<void> {
    const nowMs = Date.now();
    refills.prune(nowMs);
    const wlToClose: ActiveWalletLease[] = [];
    const wlToRenew: string[] = [];
    const slToClose: ActiveSupplierLease[] = [];
    const slToRenew: string[] = [];

    for (const wl of activeWalletLeases.values()) {
      const lotNearExpiry =
        wl.earliestLotExpiresAtMs !== null && nowMs + 1000 >= wl.earliestLotExpiresAtMs;
      if (
        forceReleaseAll ||
        lotNearExpiry ||
        (wl.inFlightHolds === 0 &&
          (nowMs >= wl.expiresAtMs || nowMs - wl.lastUsedAtMs >= walletLeaseIdleReleaseMs))
      ) {
        retireWalletLease(wl);
      } else if (wl.inFlightHolds > 0 && wl.expiresAtMs - nowMs < LEASE_RENEW_MARGIN_MS) {
        wlToRenew.push(wl.leaseId);
      }
    }
    for (const wl of closingWalletLeases) {
      if (forceReleaseAll || wl.inFlightHolds === 0) {
        wlToClose.push(wl);
      }
    }

    for (const sl of activeSupplierLeases.values()) {
      if (
        forceReleaseAll ||
        (sl.inFlightHolds === 0 && nowMs - sl.lastUsedAtMs >= leaseIdleReleaseMs)
      ) {
        retireSupplierLease(sl);
      } else if (sl.inFlightHolds > 0 && sl.expiresAtMs - nowMs < LEASE_RENEW_MARGIN_MS) {
        slToRenew.push(sl.leaseId);
      }
    }
    for (const sl of closingSupplierLeases) {
      if (forceReleaseAll || sl.inFlightHolds === 0) {
        slToClose.push(sl);
      }
    }

    if (wlToRenew.length > 0) {
      const expiries = await renewOwnedLeases(
        db,
        "wallet",
        nodeId,
        wlToRenew,
        leaseTtlMs,
        options.onLeaseRenewalFailure,
      );
      for (const id of wlToRenew) {
        const lease = walletLeasesById.get(id);
        if (!lease) continue;
        const expires = expiries.get(id);
        if (expires === undefined) retireWalletLease(lease);
        else lease.expiresAtMs = Math.max(lease.expiresAtMs, expires);
      }
    }
    if (slToRenew.length > 0) {
      const expiries = await renewOwnedLeases(
        db,
        "supplier",
        nodeId,
        slToRenew,
        leaseTtlMs,
        options.onLeaseRenewalFailure,
      );
      for (const id of slToRenew) {
        const lease = supplierLeasesById.get(id);
        if (!lease) continue;
        const expires = expiries.get(id);
        if (expires === undefined) retireSupplierLease(lease);
        else lease.expiresAtMs = Math.max(lease.expiresAtMs, expires);
      }
    }

    async function closeInParallel<T>(items: T[], worker: (item: T) => Promise<void>) {
      if (items.length === 0) return;
      const concurrency = Math.min(12, items.length);
      let cursor = 0;
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (cursor < items.length) {
            const item = items[cursor++]!;
            await worker(item);
          }
        }),
      );
    }

    async function closeOwnedLease(leaseId: string, close: (leaseId: string) => Promise<boolean>) {
      if (forceReleaseAll) {
        let pending = releasingLeases.get(leaseId);
        while (pending) {
          await pending.catch(() => undefined);
          pending = releasingLeases.get(leaseId);
        }
      }
      await close(leaseId).catch(() => undefined);
    }

    await closeIdleWalletLeases(wlToClose);
    await closeInParallel(
      wlToClose.filter((wl) => closingWalletLeases.has(wl)),
      (wl) => closeOwnedLease(wl.leaseId, closeWalletLeaseInPg),
    );
    await closeInParallel(slToClose, (sl) => closeOwnedLease(sl.leaseId, closeSupplierLeaseInPg));
  }

  let maintenance: Promise<void> | undefined;
  function startMaintenance(forceReleaseAll: boolean): Promise<void> {
    maintenance = maintainLeases(forceReleaseAll).finally(() => {
      maintenance = undefined;
    });
    return maintenance;
  }

  let maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  if (leaseEnabled) {
    maintenanceTimer = setInterval(
      () => {
        if (maintenance || draining) return;
        void startMaintenance(false);
      },
      Math.max(100, Math.min(walletLeaseIdleReleaseMs, leaseIdleReleaseMs, 150)),
    );
    maintenanceTimer.unref();
  }

  function reserveHold(input: AcquireHoldInput, cust: bigint, sup: bigint): FastHoldRequest | null {
    const nowMs = Date.now();
    const wk = walletKey(input.billing_account_id, input.currency);
    const sk = supplierLeaseKey(
      supplierKey(input.supplier_account_id, input.supplier_currency),
      walletLane(input.billing_account_id),
    );
    const wl = activeWalletLeases.get(wk);
    const sl = activeSupplierLeases.get(sk);
    if (
      wl &&
      (nowMs + 2000 >= wl.expiresAtMs ||
        (wl.earliestLotExpiresAtMs !== null && nowMs + 1000 >= wl.earliestLotExpiresAtMs) ||
        (wl.freeInMemory < cust &&
          wl.freeInMemory <= (wl.initialGrantAtoms * 35n) / 100n &&
          cust < wl.initialGrantAtoms))
    ) {
      retireWalletLease(wl);
    }
    if (
      sl &&
      (nowMs + 2000 >= sl.expiresAtMs ||
        (sl.freeInMemory < sup &&
          sl.freeInMemory <= (sl.initialGrantAtoms * 35n) / 100n &&
          sup < sl.initialGrantAtoms))
    ) {
      retireSupplierLease(sl);
    }
    const activeWl = activeWalletLeases.get(wk);
    const activeSl = activeSupplierLeases.get(sk);
    if (
      activeWl &&
      activeSl &&
      !activeWl.closing &&
      !activeSl.closing &&
      activeWl.freeInMemory >= cust &&
      activeSl.freeInMemory >= sup
    ) {
      const attempt = initialSupplierHold(input, activeSl.cell, sup);
      activeWl.freeInMemory -= cust;
      activeWl.inFlightHolds++;
      activeWl.lastUsedAtMs = nowMs;
      activeWl.burnedAtoms += cust;
      if (cust > activeWl.maxObservedQuote) activeWl.maxObservedQuote = cust;
      activeSl.freeInMemory -= sup;
      activeSl.inFlightHolds++;
      activeSl.lastUsedAtMs = nowMs;
      activeSl.burnedAtoms += sup;
      if (sup > activeSl.maxObservedQuote) activeSl.maxObservedQuote = sup;
      if (leaseEnabled && !draining) {
        if (
          activeWl.freeInMemory <= (activeWl.initialGrantAtoms * 35n) / 100n ||
          activeWl.expiresAtMs - nowMs <= renewMarginMs
        ) {
          refills.maybeRefillWallet(activeWl, wk, nowMs);
        }
        if (
          activeSl.freeInMemory <= (activeSl.initialGrantAtoms * 35n) / 100n ||
          activeSl.expiresAtMs - nowMs <= renewMarginMs
        ) {
          refills.maybeRefillSupplier(activeSl, sk, nowMs);
        }
      }
      return {
        input,
        customerAtoms: cust,
        supplierAtoms: sup,
        attempt,
        walletLease: activeWl,
        supplierLease: activeSl,
      };
    }
    return null;
  }
  let walletSweepAfter: LeaseSweepCursor | undefined;
  let supplierSweepAfter: LeaseSweepCursor | undefined;

  async function sweepExpiredLeases(limit = 100): Promise<number> {
    const wallet = await sweepExpiredLeaseBatch(
      db,
      "wallet",
      limit,
      walletSweepAfter,
      closeWalletLeaseInPg,
    );
    walletSweepAfter = wallet.next;
    const supplier = await sweepExpiredLeaseBatch(
      db,
      "supplier",
      limit,
      supplierSweepAfter,
      closeSupplierLeaseInPg,
    );
    supplierSweepAfter = supplier.next;
    return wallet.closed + supplier.closed;
  }

  function markUnmaterializedReleased(requestId: string): void {
    const key = requestId.toLowerCase();
    if (releasedUnmaterializedIds.has(key)) return;
    releasedUnmaterializedIds.add(key);
    if (releasedUnmaterializedIds.size > MAX_RELEASED_UNMATERIALIZED_IDS) {
      const oldest = releasedUnmaterializedIds.values().next().value;
      if (oldest !== undefined) releasedUnmaterializedIds.delete(oldest);
    }
  }

  function settleHold(
    meta: LeasedHoldMeta,
    customerAtoms: bigint,
    supplierAtoms: bigint,
    wlExpiresAtMs: number,
    slExpiresAtMs: number,
    postNow: number,
  ): void {
    if (!leasedHolds.delete(meta.requestId.toLowerCase())) return;
    meta.fastState = "closed";
    delete meta.fastInput;
    const wl = walletLeasesById.get(meta.walletLeaseId);
    if (wl) {
      wl.remainingInPg -= customerAtoms;
      wl.freeInMemory += meta.heldCustomerAtoms - customerAtoms;
      if (wl.inFlightHolds > 0) wl.inFlightHolds--;
      if (wlExpiresAtMs > wl.expiresAtMs) wl.expiresAtMs = wlExpiresAtMs;
      wl.lastUsedAtMs = postNow;
    }
    const sl = supplierLeasesById.get(meta.supplierLeaseId);
    if (sl) {
      sl.remainingInPg -= supplierAtoms;
      sl.freeInMemory += meta.heldSupplierAtoms - supplierAtoms;
      if (sl.inFlightHolds > 0) sl.inFlightHolds--;
      if (slExpiresAtMs > sl.expiresAtMs) sl.expiresAtMs = slExpiresAtMs;
      sl.lastUsedAtMs = postNow;
    }
  }

  function releaseUnmaterializedHold(
    requestId: string,
    optionsOrRetire: boolean | ReleaseUnmaterializedOptions = false,
  ): boolean {
    const opts =
      typeof optionsOrRetire === "boolean" ? { retireLeases: optionsOrRetire } : optionsOrRetire;
    const retireLeases = opts.retireLeases ?? false;
    const restoreMemory = opts.restoreMemory ?? true;
    const markReleased = opts.markReleased ?? false;
    const key = requestId.toLowerCase();
    const attachment = leasedHolds.get(key);
    if (!attachment || attachment.meta.materialized !== false) return false;
    if (!leasedHolds.delete(key)) return false;
    attachment.meta.fastState = "closed";
    delete attachment.meta.fastInput;
    if (markReleased) markUnmaterializedReleased(requestId);
    const wl = walletLeasesById.get(attachment.meta.walletLeaseId);
    if (wl && attachment.wallet) {
      if (restoreMemory) {
        wl.freeInMemory += attachment.meta.heldCustomerAtoms;
        wl.burnedAtoms =
          wl.burnedAtoms >= attachment.meta.heldCustomerAtoms
            ? wl.burnedAtoms - attachment.meta.heldCustomerAtoms
            : 0n;
      }
      if (wl.inFlightHolds > 0) wl.inFlightHolds--;
      if (retireLeases) retireWalletLease(wl);
    }
    const sl = supplierLeasesById.get(attachment.meta.supplierLeaseId);
    if (sl && attachment.supplier) {
      if (restoreMemory) {
        sl.freeInMemory += attachment.meta.heldSupplierAtoms;
        sl.burnedAtoms =
          sl.burnedAtoms >= attachment.meta.heldSupplierAtoms
            ? sl.burnedAtoms - attachment.meta.heldSupplierAtoms
            : 0n;
      }
      if (sl.inFlightHolds > 0) sl.inFlightHolds--;
      if (retireLeases) retireSupplierLease(sl);
    }
    return true;
  }

  function registerWallet(lease: ActiveWalletLease) {
    const key = walletKey(lease.billingAccountId, lease.currency);
    const previous = activeWalletLeases.get(key);
    if (previous) retireWalletLease(previous);
    walletLeasesById.set(lease.leaseId, lease);
    activeWalletLeases.set(key, lease);
  }

  function registerSupplier(lease: ActiveSupplierLease) {
    const key = supplierLeaseKey(supplierKey(lease.accountId, lease.currency), lease.lane);
    const previous = activeSupplierLeases.get(key);
    if (previous) retireSupplierLease(previous);
    supplierLeasesById.set(lease.leaseId, lease);
    activeSupplierLeases.set(key, lease);
  }

  function leaseIsReclaimable(lease: ActiveWalletLease, attachedLeaseId?: string | null): boolean {
    return (
      lease.inFlightHolds === 0 ||
      (attachedLeaseId !== undefined &&
        attachedLeaseId !== null &&
        lease.leaseId === attachedLeaseId &&
        lease.inFlightHolds === 1)
    );
  }

  function runWalletLeaseReclaim(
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
        refills.bumpWalletInvalidation(wk);
        const pendingRefill = refills.pendingForWallet(wk);
        if (pendingRefill) waits.push(pendingRefill);
      }
      const inFlight = releasingLeases.get(lease.leaseId);
      const reclaimable = leaseIsReclaimable(lease, attachedLeaseId);
      if (inFlight) {
        waits.push(inFlight);
        if (reclaimable && (!isActive || includeActive)) {
          if (isActive) retireWalletLease(lease);
          followUpIds.push(lease.leaseId);
        }
        return;
      }
      if (!reclaimable) return;
      if (isActive) {
        if (!includeActive) return;
        retireWalletLease(lease);
      }
      waits.push(closeWalletLeaseInPg(lease.leaseId, false).catch(() => false));
    };
    for (const lease of activeWalletLeases.values()) consider(lease, true);
    for (const lease of closingWalletLeases) consider(lease, false);
    if (waits.length === 0) return null;
    return (async () => {
      await Promise.allSettled(waits);
      for (const id of followUpIds) {
        const stillOpen = walletLeasesById.get(id);
        if (!stillOpen || !leaseIsReclaimable(stillOpen, attachedLeaseId)) continue;
        const pending = releasingLeases.get(id);
        if (pending) {
          await pending.catch(() => undefined);
        } else {
          await closeWalletLeaseInPg(id, false).catch(() => false);
        }
      }
    })();
  }

  function reclaimIdleWalletLease(
    billingAccountId: string,
    currency: string,
    includeActive = false,
  ): Promise<void> | null {
    return runWalletLeaseReclaim(
      (lease) => lease.billingAccountId === billingAccountId && lease.currency === currency,
      includeActive,
    );
  }

  function hasIdleActiveWalletLease(billingAccountId: string, currency: string): boolean {
    const active = activeWalletLeases.get(walletKey(billingAccountId, currency));
    return Boolean(active && active.inFlightHolds === 0);
  }

  function hasIdleWalletLeaseByWalletId(
    walletId: string,
    attachedLeaseId?: string | null,
  ): boolean {
    for (const lease of activeWalletLeases.values()) {
      if (
        lease.walletId === walletId &&
        (leaseIsReclaimable(lease, attachedLeaseId) || releasingLeases.has(lease.leaseId))
      ) {
        return true;
      }
    }
    for (const lease of closingWalletLeases) {
      if (
        lease.walletId === walletId &&
        (leaseIsReclaimable(lease, attachedLeaseId) || releasingLeases.has(lease.leaseId))
      ) {
        return true;
      }
    }
    return false;
  }

  function reclaimIdleWalletLeaseByWalletId(
    walletId: string,
    includeActive = false,
    attachedLeaseId?: string | null,
  ): Promise<void> | null {
    return runWalletLeaseReclaim(
      (lease) => lease.walletId === walletId,
      includeActive,
      attachedLeaseId,
    );
  }

  return {
    nodeId,
    ttlMs: leaseTtlMs,
    walletIdleReleaseMs: walletLeaseIdleReleaseMs,
    canAcquire: () => leaseEnabled && !draining,
    reserveHold,
    reclaimIdleWalletLease,
    hasIdleActiveWalletLease,
    hasIdleWalletLeaseByWalletId,
    reclaimIdleWalletLeaseByWalletId,
    hasWallet: (key: string) => activeWalletLeases.has(key),
    hasSupplier: (key: string, lane: number) =>
      activeSupplierLeases.has(supplierLeaseKey(key, lane)),
    hasAnyWallet: () => activeWalletLeases.size > 0,
    walletById: (id: string) => walletLeasesById.get(id),
    supplierById: (id: string) => supplierLeasesById.get(id),
    holdAccountById: (id: string) => leasedHolds.get(id.toLowerCase())?.meta.billingAccountId,
    holdById: (id: string) => {
      const attachment = leasedHolds.get(id.toLowerCase());
      return attachment?.wallet && attachment.supplier ? attachment.meta : undefined;
    },
    trackHold: (meta: LeasedHoldMeta) => {
      const key = meta.requestId.toLowerCase();
      releasedUnmaterializedIds.delete(key);
      leasedHolds.set(key, { meta, wallet: true, supplier: true });
    },
    retireWalletLease,
    retireSupplierLease,
    invalidateWallet,
    registerWallet,
    registerSupplier,
    notifyDetachedLocal,
    trackHoldDetachment,
    notifySupplierDetachedLocal,
    rebindHoldAttempt,
    settleHold,
    releaseUnmaterializedHold,
    markUnmaterializedReleased,
    wasUnmaterializedReleased: (requestId: string) =>
      releasedUnmaterializedIds.has(requestId.toLowerCase()),
    sweepExpiredLeases,
    async releaseIdleLeases(): Promise<void> {
      await refills.awaitInFlight();
      while (maintenance) await maintenance;
      await startMaintenance(true);
    },
    stopAcquiring(): void {
      draining = true;
      if (maintenanceTimer) {
        clearInterval(maintenanceTimer);
        maintenanceTimer = null;
      }
    },
  };
}

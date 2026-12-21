import type { SQL } from "bun";
import { type ActiveSupplierLease, type ActiveWalletLease, type LeasedHoldMeta } from "./leases.ts";
import {
  closeSupplierLease,
  renewOwnedLeases,
  sweepExpiredLeaseBatch,
  type LeaseSweepCursor,
} from "./lease-closure.ts";
import { createLeaseRefillController } from "./lease-refill.ts";
import { refillApiKeyLeaseInPg, type ActiveApiKeyLease } from "./key-leases.ts";
import { createApiKeyLeaseStore } from "./key-lease-store.ts";
import { createWalletLeaseStore } from "./wallet-lease-store.ts";
import { initialSupplierHold } from "./supplier-reservations.ts";
import type { AcquireHoldInput, SupplierHoldEntry } from "./types.ts";
import {
  SETTLEMENT_LANES,
  walletKey,
  supplierKey,
  walletLane,
  type SettlementLanes,
} from "./funds.ts";

type HoldAttachments = {
  meta: LeasedHoldMeta;
  wallet: boolean;
  supplier: boolean;
  apiKey: boolean;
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
  settlementLanes?: SettlementLanes;
  onLeaseRenewalFailure?: () => void;
};

export type FastHoldRequest = {
  input: AcquireHoldInput;
  attempt: SupplierHoldEntry;
  customerAtoms: bigint;
  supplierAtoms: bigint;
  walletLease: ActiveWalletLease;
  supplierLease: ActiveSupplierLease;
  apiKeyLease?: ActiveApiKeyLease;
};

export type LeaseManager = ReturnType<typeof createLeaseManager>;

export function createLeaseManager(db: SQL, options: LeaseOptions, walletCloseBatchSize: number) {
  const nodeId = options.nodeId ?? crypto.randomUUID();
  const leaseEnabled = options.enableLeases ?? true;
  const leaseIdleReleaseMs = options.leaseIdleReleaseMs ?? LEASE_IDLE_RELEASE_MS;
  const walletLeaseIdleReleaseMs = options.walletLeaseIdleReleaseMs ?? leaseIdleReleaseMs;
  const leaseTtlMs = options.leaseTtlMs ?? LEASE_TTL_MS;
  const settlementLanes = options.settlementLanes ?? SETTLEMENT_LANES;
  const renewMarginMs = Math.min(LEASE_RENEW_MARGIN_MS, Math.floor(leaseTtlMs / 2));
  let draining = false;
  const activeSupplierLeases = new Map<string, ActiveSupplierLease>();
  const supplierLeasesById = new Map<string, ActiveSupplierLease>();
  const closingSupplierLeases = new Set<ActiveSupplierLease>();

  const leasedHolds = new Map<string, HoldAttachments>();
  const releasedUnmaterializedIds = new Set<string>();
  const pendingDetachments = new Map<
    string,
    { count: number; wallet: boolean; supplier: boolean; apiKey: boolean }
  >();
  const releasingLeases = new Map<string, Promise<unknown>>();
  let walletStore!: ReturnType<typeof createWalletLeaseStore>;
  let apiKeyStore!: ReturnType<typeof createApiKeyLeaseStore>;
  const refills = createLeaseRefillController({
    db,
    nodeId,
    leaseTtlMs,
    settlementLanes,
    canAcquire: () => leaseEnabled && !draining,
    activeWallet: (key) => walletStore.active(key),
    activeSupplier: (key) => activeSupplierLeases.get(key),
    activeApiKey: (key) => apiKeyStore.active(key),
    registerWallet: (lease) => walletStore.register(lease),
    registerSupplier,
    registerApiKey: (lease) => apiKeyStore.register(lease),
    discardWallet: (fresh) => walletStore.discard(fresh),
    discardSupplier: (fresh) => {
      fresh.closing = true;
      supplierLeasesById.set(fresh.leaseId, fresh);
      closingSupplierLeases.add(fresh);
      return closeSupplierLeaseInPg(fresh.leaseId, false).catch(() => false);
    },
    discardApiKey: (fresh) => apiKeyStore.discard(fresh),
    refillApiKeyLease: (current) => refillApiKeyLeaseInPg(db, nodeId, current, leaseTtlMs),
  });
  walletStore = createWalletLeaseStore({
    db,
    nodeId,
    leaseTtlMs,
    idleReleaseMs: walletLeaseIdleReleaseMs,
    renewMarginMs,
    closeBatchSize: walletCloseBatchSize,
    ...(options.onLeaseRenewalFailure
      ? { onLeaseRenewalFailure: options.onLeaseRenewalFailure }
      : {}),
    releasingLeases,
    bumpInvalidation: refills.bumpWalletInvalidation,
    pendingRefill: refills.pendingForWallet,
  });
  apiKeyStore = createApiKeyLeaseStore({
    db,
    nodeId,
    leaseTtlMs,
    idleReleaseMs: walletLeaseIdleReleaseMs,
    renewMarginMs,
    closeBatchSize: walletCloseBatchSize,
    ...(options.onLeaseRenewalFailure
      ? { onLeaseRenewalFailure: options.onLeaseRenewalFailure }
      : {}),
    releasingLeases,
    bumpInvalidation: refills.bumpApiKeyInvalidation,
    bumpAllInvalidations: refills.bumpAllApiKeyInvalidations,
    pendingRefill: refills.pendingForApiKey,
    hasUnmaterialized: (leaseId) => {
      for (const attachment of leasedHolds.values()) {
        if (
          attachment.apiKey &&
          attachment.meta.materialized === false &&
          attachment.meta.apiKeyLeaseId?.toLowerCase() === leaseId
        ) {
          return true;
        }
      }
      return false;
    },
    onClosed: (leaseId) => {
      for (const [key, attachment] of leasedHolds) {
        if (attachment.apiKey && attachment.meta.apiKeyLeaseId?.toLowerCase() === leaseId) {
          attachment.apiKey = false;
          if (!attachment.wallet && !attachment.supplier) leasedHolds.delete(key);
        }
      }
    },
  });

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

  function detachLocalSide(
    requestId: string,
    side: "wallet" | "supplier" | "apiKey",
    detachedLeaseId: string | null,
    atoms: bigint,
  ): void {
    const key = requestId.toLowerCase();
    const attachment = leasedHolds.get(key);
    if (!attachment?.[side]) return;
    const ownId =
      side === "wallet"
        ? attachment.meta.walletLeaseId
        : side === "supplier"
          ? attachment.meta.supplierLeaseId
          : attachment.meta.apiKeyLeaseId;
    if (!ownId) {
      attachment[side] = false;
      if (!attachment.wallet && !attachment.supplier && !attachment.apiKey) leasedHolds.delete(key);
      return;
    }
    if (detachedLeaseId && detachedLeaseId.toLowerCase() !== ownId.toLowerCase()) return;
    attachment[side] = false;
    if (!attachment.wallet && !attachment.supplier && !attachment.apiKey) leasedHolds.delete(key);
    const lease =
      side === "wallet"
        ? walletStore.byId(ownId)
        : side === "supplier"
          ? supplierLeasesById.get(ownId)
          : apiKeyStore.byId(ownId);
    if (!lease) return;
    if (lease.inFlightHolds > 0) lease.inFlightHolds--;
    if (detachedLeaseId) {
      lease.remainingInPg = lease.remainingInPg >= atoms ? lease.remainingInPg - atoms : 0n;
    } else if ("walletId" in lease) {
      walletStore.retire(lease);
    } else if ("apiKeyId" in lease) {
      apiKeyStore.retire(lease);
    } else {
      retireSupplierLease(lease);
    }
  }

  function notifyLocalSide(
    requestId: string,
    side: "wallet" | "supplier" | "apiKey",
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
    detachedApiKeyLeaseId: string | null = null,
  ): void {
    notifyLocalSide(requestId, "wallet", detachedWalletLeaseId, heldCustomer);
    notifyLocalSide(requestId, "supplier", detachedSupplierLeaseId, detachedSupplierAtoms);
    notifyLocalSide(requestId, "apiKey", detachedApiKeyLeaseId, heldCustomer);
  }

  async function trackHoldDetachment<T>(requestId: string, run: () => Promise<T>): Promise<T> {
    const key = requestId.toLowerCase();
    const pending = pendingDetachments.get(key) ?? {
      count: 0,
      wallet: false,
      supplier: false,
      apiKey: false,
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
        if (pending.apiKey) detachLocalSide(requestId, "apiKey", null, 0n);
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
    const slToClose: ActiveSupplierLease[] = [];
    const slToRenew: string[] = [];

    for (const sl of activeSupplierLeases.values()) {
      if (
        forceReleaseAll ||
        (sl.inFlightHolds === 0 && nowMs - sl.lastUsedAtMs >= leaseIdleReleaseMs)
      ) {
        retireSupplierLease(sl);
      } else if (sl.inFlightHolds > 0 && sl.expiresAtMs - nowMs < renewMarginMs) {
        slToRenew.push(sl.leaseId);
      }
    }
    for (const sl of closingSupplierLeases) {
      if (forceReleaseAll || sl.inFlightHolds === 0) {
        slToClose.push(sl);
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

    await apiKeyStore.maintain(nowMs, forceReleaseAll, closeInParallel, closeOwnedLease);
    await walletStore.maintain(nowMs, forceReleaseAll, closeInParallel, closeOwnedLease);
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

  function reserveHold(
    input: AcquireHoldInput,
    cust: bigint,
    sup: bigint,
    keyIsSpendLimited = false,
  ): FastHoldRequest | null {
    const nowMs = Date.now();
    const wk = walletKey(input.billing_account_id, input.currency);
    const sk = supplierLeaseKey(
      supplierKey(input.supplier_account_id, input.supplier_currency),
      walletLane(input.billing_account_id, settlementLanes),
    );
    const apiKeyId = input.api_key_id?.toLowerCase() ?? null;
    const wl = walletStore.active(wk);
    const sl = activeSupplierLeases.get(sk);
    const kl = apiKeyId ? apiKeyStore.active(apiKeyId) : undefined;
    if (
      wl &&
      (nowMs + 2000 >= wl.expiresAtMs ||
        (wl.earliestLotExpiresAtMs !== null && nowMs + 1000 >= wl.earliestLotExpiresAtMs) ||
        (wl.freeInMemory < cust &&
          wl.freeInMemory <= (wl.initialGrantAtoms * 35n) / 100n &&
          cust < wl.initialGrantAtoms))
    ) {
      walletStore.retire(wl);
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
    if (
      kl &&
      (nowMs + 2000 >= kl.expiresAtMs ||
        kl.billingAccountId !== input.billing_account_id.toLowerCase() ||
        (kl.windowExpiresAtMs !== null && nowMs + 2000 >= kl.windowExpiresAtMs) ||
        (kl.freeInMemory < cust &&
          kl.freeInMemory <= (kl.initialGrantAtoms * 35n) / 100n &&
          cust < kl.initialGrantAtoms))
    ) {
      apiKeyStore.retire(kl);
    }
    const activeWl = walletStore.active(wk);
    const activeSl = activeSupplierLeases.get(sk);
    const activeKl = apiKeyId ? apiKeyStore.active(apiKeyId) : undefined;
    if (apiKeyId && !activeKl && keyIsSpendLimited) return null;
    if (activeKl && (activeKl.closing || activeKl.freeInMemory < cust)) return null;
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
      if (activeKl) {
        activeKl.freeInMemory -= cust;
        activeKl.inFlightHolds++;
        activeKl.lastUsedAtMs = nowMs;
        activeKl.burnedAtoms += cust;
        if (cust > activeKl.maxObservedQuote) activeKl.maxObservedQuote = cust;
      }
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
        if (
          activeKl &&
          (activeKl.windowExpiresAtMs === null || activeKl.windowExpiresAtMs - nowMs > 2000) &&
          (activeKl.freeInMemory <= (activeKl.initialGrantAtoms * 35n) / 100n ||
            activeKl.expiresAtMs - nowMs <= renewMarginMs)
        ) {
          refills.maybeRefillApiKey(activeKl, apiKeyId!, nowMs);
        }
      }
      return {
        input,
        customerAtoms: cust,
        supplierAtoms: sup,
        attempt,
        walletLease: activeWl,
        supplierLease: activeSl,
        ...(activeKl ? { apiKeyLease: activeKl } : {}),
      };
    }
    return null;
  }
  let walletSweepAfter: LeaseSweepCursor | undefined;
  let supplierSweepAfter: LeaseSweepCursor | undefined;
  let apiKeySweepAfter: LeaseSweepCursor | undefined;

  async function sweepExpiredLeases(limit = 100): Promise<number> {
    const wallet = await sweepExpiredLeaseBatch(
      db,
      "wallet",
      limit,
      walletSweepAfter,
      walletStore.closeInPg,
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
    const apiKey = await sweepExpiredLeaseBatch(
      db,
      "api_key",
      limit,
      apiKeySweepAfter,
      apiKeyStore.closeInPg,
    );
    apiKeySweepAfter = apiKey.next;
    return wallet.closed + supplier.closed + apiKey.closed;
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
    klExpiresAtMs = 0,
  ): void {
    if (!leasedHolds.delete(meta.requestId.toLowerCase())) return;
    meta.fastState = "closed";
    delete meta.fastInput;
    const wl = walletStore.byId(meta.walletLeaseId);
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
    const kl = meta.apiKeyLeaseId ? apiKeyStore.byId(meta.apiKeyLeaseId) : undefined;
    if (kl) {
      kl.remainingInPg -= customerAtoms;
      kl.freeInMemory += meta.heldCustomerAtoms - customerAtoms;
      if (kl.inFlightHolds > 0) kl.inFlightHolds--;
      if (klExpiresAtMs > kl.expiresAtMs) kl.expiresAtMs = klExpiresAtMs;
      kl.lastUsedAtMs = postNow;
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
    const wl = walletStore.byId(attachment.meta.walletLeaseId);
    if (wl && attachment.wallet) {
      if (restoreMemory) {
        wl.freeInMemory += attachment.meta.heldCustomerAtoms;
        wl.burnedAtoms =
          wl.burnedAtoms >= attachment.meta.heldCustomerAtoms
            ? wl.burnedAtoms - attachment.meta.heldCustomerAtoms
            : 0n;
      }
      if (wl.inFlightHolds > 0) wl.inFlightHolds--;
      if (retireLeases) walletStore.retire(wl);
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
    const kl = attachment.meta.apiKeyLeaseId
      ? apiKeyStore.byId(attachment.meta.apiKeyLeaseId)
      : undefined;
    if (kl && attachment.apiKey) {
      if (restoreMemory) {
        kl.freeInMemory += attachment.meta.heldCustomerAtoms;
        kl.burnedAtoms =
          kl.burnedAtoms >= attachment.meta.heldCustomerAtoms
            ? kl.burnedAtoms - attachment.meta.heldCustomerAtoms
            : 0n;
      }
      if (kl.inFlightHolds > 0) kl.inFlightHolds--;
      if (retireLeases) apiKeyStore.retire(kl);
    }
    return true;
  }

  function registerSupplier(lease: ActiveSupplierLease) {
    const key = supplierLeaseKey(supplierKey(lease.accountId, lease.currency), lease.lane);
    const previous = activeSupplierLeases.get(key);
    if (previous) retireSupplierLease(previous);
    supplierLeasesById.set(lease.leaseId, lease);
    activeSupplierLeases.set(key, lease);
  }

  return {
    nodeId,
    ttlMs: leaseTtlMs,
    walletIdleReleaseMs: walletLeaseIdleReleaseMs,
    settlementLanes,
    canAcquire: () => leaseEnabled && !draining,
    reserveHold,
    reclaimIdleWalletLease: walletStore.reclaimIdle,
    hasIdleActiveWalletLease: walletStore.hasIdleActive,
    hasIdleWalletLeaseByWalletId: walletStore.hasIdleByWalletId,
    reclaimIdleWalletLeaseByWalletId: walletStore.reclaimIdleByWalletId,
    reclaimIdleApiKeyLease: apiKeyStore.reclaimIdle,
    hasIdleActiveApiKeyLease: apiKeyStore.hasIdleActive,
    hasIdleApiKeyLease: apiKeyStore.hasIdle,
    hasWallet: walletStore.has,
    hasSupplier: (key: string, lane: number) =>
      activeSupplierLeases.has(supplierLeaseKey(key, lane)),
    hasApiKey: apiKeyStore.has,
    hasAnyWallet: walletStore.hasAny,
    walletById: walletStore.byId,
    supplierById: (id: string) => supplierLeasesById.get(id),
    apiKeyById: apiKeyStore.byId,
    holdAccountById: (id: string) => leasedHolds.get(id.toLowerCase())?.meta.billingAccountId,
    holdById: (id: string) => {
      const attachment = leasedHolds.get(id.toLowerCase());
      return attachment?.wallet &&
        attachment.supplier &&
        (attachment.meta.apiKeyLeaseId === null || attachment.apiKey)
        ? attachment.meta
        : undefined;
    },
    trackHold: (meta: LeasedHoldMeta) => {
      const key = meta.requestId.toLowerCase();
      releasedUnmaterializedIds.delete(key);
      leasedHolds.set(key, {
        meta,
        wallet: true,
        supplier: true,
        apiKey: meta.apiKeyLeaseId !== null,
      });
    },
    retireWalletLease: walletStore.retire,
    retireSupplierLease,
    retireApiKeyLease: apiKeyStore.retire,
    invalidateWallet: walletStore.invalidate,
    invalidateApiKey: apiKeyStore.invalidate,
    invalidateAllApiKeys: apiKeyStore.invalidateAll,
    beginApiKeyGrant: refills.beginApiKeyGrant,
    discardApiKey: apiKeyStore.discard,
    registerWallet: walletStore.register,
    registerSupplier,
    registerApiKey: apiKeyStore.register,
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

import type { SQL } from "bun";
import { SERVICE_POINTS } from "@gateway/kernel";
import type { LeaseLotAllocation } from "./types.ts";
import { earliestExpiryOf, type ActiveSupplierLease, type ActiveWalletLease } from "./leases.ts";
import type { ActiveApiKeyLease } from "./key-leases.ts";
import {
  MAX_ATOMS,
  SETTLEMENT_LANES,
  flushDirtyCells,
  flushDirtyLots,
  flushDirtyWallets,
  isRetryableLedgerTransactionError,
  lockLots,
  lotExpired,
  postgresState,
  sortLots,
  toCellRow,
  toWalletRow,
  walletColumns,
  type LotRow,
  type SettlementLanes,
} from "./funds.ts";

export const LEASE_MIN_MULTIPLIER = 64n;
export const LEASE_TARGET_MULTIPLIER = 4096n;
export const LEASE_SUPPLIER_TARGET_MULTIPLIER = 32_768n;
export const LEASE_MIN_WALLET_CHUNK = 50_000_000n;
export const LEASE_MIN_SUPPLIER_CHUNK = 2_000_000_000n;

const LEASE_BURN_HORIZON_MS = 6_000n;
const LEASE_MIN_ELAPSED_MS = 50;
const LEASE_MIN_CHUNK_MULTIPLIER = 8n;
const LEASE_REFILL_COOLDOWN_MS = 1000;

export type AdaptiveLeaseChunkInput = {
  burnedAtoms: bigint;
  elapsedMs: number;
  maxQuote: bigint;
  baseTargetMultiplier: bigint;
  minChunk: bigint;
  availableCap: bigint;
  storageHeadroom?: bigint;
};

export function computeAdaptiveLeaseChunk(input: AdaptiveLeaseChunkInput): bigint {
  const {
    burnedAtoms,
    elapsedMs,
    maxQuote,
    baseTargetMultiplier,
    minChunk,
    availableCap,
    storageHeadroom,
  } = input;
  if (maxQuote <= 0n || availableCap <= 0n) return 0n;
  const baseTarget = maxQuote * baseTargetMultiplier;
  let target = baseTarget > minChunk ? baseTarget : minChunk;
  if (burnedAtoms > 0n) {
    const windowMs = BigInt(Math.max(LEASE_MIN_ELAPSED_MS, Math.floor(elapsedMs)));
    const burnTarget = (burnedAtoms * LEASE_BURN_HORIZON_MS) / windowMs;
    if (burnTarget > target) target = burnTarget;
  }
  const halfAvailable = availableCap / 2n;
  const capacity =
    storageHeadroom !== undefined && storageHeadroom < halfAvailable
      ? storageHeadroom
      : halfAvailable;
  const chunk = target < capacity ? target : capacity;
  return chunk >= maxQuote * LEASE_MIN_CHUNK_MULTIPLIER ? chunk : 0n;
}

export function allocateWalletLeaseLots(
  activeLots: LotRow[],
  chunk: bigint,
  minReserved: bigint,
): { leaseLots: LeaseLotAllocation[]; reserved: bigint } | null {
  let rem = chunk;
  const leaseLots: LeaseLotAllocation[] = [];
  const touched: { lot: LotRow; prevDirty: boolean; take: bigint }[] = [];
  for (const lot of activeLots) {
    if (rem === 0n) break;
    if (lotExpired(lot, 5000)) continue;
    const take = rem < lot.available_atoms ? rem : lot.available_atoms;
    if (take <= 0n) continue;
    rem -= take;
    touched.push({ lot, prevDirty: lot.dirty, take });
    lot.available_atoms -= take;
    lot.reserved_atoms += take;
    lot.dirty = true;
    leaseLots.push({
      lot_id: lot.id,
      amount_atoms: take.toString(),
      expires_at_ms: lot.expires_at_ms,
    });
  }
  const reserved = chunk - rem;
  if (reserved < minReserved) {
    for (const item of touched) {
      item.lot.reserved_atoms -= item.take;
      item.lot.available_atoms += item.take;
      item.lot.dirty = item.prevDirty;
    }
    return null;
  }
  return { leaseLots, reserved };
}

export async function refillWalletLeaseInPg(
  db: SQL,
  nodeId: string,
  currentLease: ActiveWalletLease,
  ttlMs: number,
): Promise<ActiveWalletLease | null> {
  if (currentLease.currency === SERVICE_POINTS) return null;
  return db
    .begin(async (tx) => {
      const [walletRow] = await tx`
        SELECT ${walletColumns(tx)}
        FROM public.wallets
        WHERE id = ${currentLease.walletId}::uuid
        FOR NO KEY UPDATE NOWAIT
      `;
      if (!walletRow) return null;
      const w = toWalletRow(walletRow);
      if (
        w.currency === SERVICE_POINTS ||
        w.freeze_reason !== null ||
        w.manual_frozen ||
        w.evidence_disputed ||
        w.debt_atoms > 0n ||
        w.credit_reserved_atoms > 0n
      ) {
        return null;
      }
      const [enterprise] = await tx<{ billing_account_id: string }[]>`
        SELECT billing_account_id
        FROM public.enterprise_accounts
        WHERE billing_account_id = ${w.billing_account_id}::uuid
      `;
      if (enterprise) return null;

      const lockedLots = await lockLots(
        tx,
        tx`wallet_id = ${w.id}::uuid AND available_atoms > 0`,
        true,
      );
      if (lockedLots.length === 0) return null;
      const activeLots = sortLots(lockedLots, w.policy);
      if (
        activeLots.some(
          (l) =>
            l.models.length > 0 || l.operations.length > 0 || l.enterprise_allocation_id !== null,
        )
      ) {
        return null;
      }

      let usableAvailable = 0n;
      for (const lot of activeLots) {
        if (!lotExpired(lot, 5000)) usableAvailable += lot.available_atoms;
      }
      const availableCap =
        usableAvailable < w.available_atoms ? usableAvailable : w.available_atoms;
      const nowMs = Date.now();
      const maxQuote = currentLease.maxObservedQuote > 0n ? currentLease.maxObservedQuote : 1n;
      const chunk = computeAdaptiveLeaseChunk({
        burnedAtoms: currentLease.burnedAtoms,
        elapsedMs: nowMs - currentLease.burnWindowStartMs,
        maxQuote,
        baseTargetMultiplier: LEASE_TARGET_MULTIPLIER,
        minChunk: LEASE_MIN_WALLET_CHUNK,
        availableCap,
        storageHeadroom: MAX_ATOMS - w.reserved_atoms,
      });
      if (chunk === 0n) return null;

      const allocated = allocateWalletLeaseLots(
        activeLots,
        chunk,
        maxQuote * LEASE_MIN_CHUNK_MULTIPLIER,
      );
      if (!allocated) return null;
      const { leaseLots, reserved } = allocated;
      w.available_atoms -= reserved;
      w.reserved_atoms += reserved;
      w.dirty = true;

      await flushDirtyWallets(tx, [w]);
      await flushDirtyLots(tx, activeLots);

      const leaseId = crypto.randomUUID();
      const earliestMs = earliestExpiryOf(leaseLots);
      const expiresAtMs = nowMs + ttlMs;
      await tx`
        INSERT INTO public.wallet_leases (
          id, node_id, wallet_id, currency, lot_allocations, remaining_atoms, earliest_lot_expires_at, state, expires_at
        ) VALUES (
          ${leaseId}::uuid,
          ${nodeId},
          ${w.id}::uuid,
          ${w.currency},
          ${leaseLots}::jsonb,
          ${reserved.toString()}::numeric,
          ${earliestMs === null ? null : new Date(earliestMs).toISOString()}::timestamptz,
          'ACTIVE',
          ${new Date(expiresAtMs).toISOString()}::timestamptz
        )
      `;
      return {
        leaseId,
        walletId: w.id,
        billingAccountId: w.billing_account_id,
        currency: w.currency,
        initialGrantAtoms: reserved,
        burnedAtoms: 0n,
        burnWindowStartMs: nowMs,
        maxObservedQuote: maxQuote,
        remainingInPg: reserved,
        freeInMemory: reserved,
        earliestLotExpiresAtMs: earliestMs,
        expiresAtMs,
        inFlightHolds: 0,
        closing: false,
        lastUsedAtMs: nowMs,
      };
    })
    .catch((error: unknown) => {
      if (postgresState(error) === "55P03" || isRetryableLedgerTransactionError(error)) return null;
      throw error;
    });
}

export async function refillSupplierLeaseInPg(
  db: SQL,
  nodeId: string,
  currentLease: ActiveSupplierLease,
  ttlMs: number,
  settlementLanes: SettlementLanes = SETTLEMENT_LANES,
): Promise<ActiveSupplierLease | null> {
  return db
    .begin(async (tx) => {
      const [acct] = await tx<{ state: string }[]>`
        SELECT state
        FROM public.upstream_accounts
        WHERE id = ${currentLease.accountId}::uuid
        FOR SHARE NOWAIT
      `;
      if (acct?.state !== "ACTIVE") return null;

      const [cellRow] = await tx`
        SELECT account_id, currency, cell, balance_atoms::text, reserved_atoms::text, spent_atoms::text, revision::text
        FROM public.supplier_cells
        WHERE account_id = ${currentLease.accountId}::uuid
          AND currency = ${currentLease.currency}
          AND cell = ${currentLease.cell}
        FOR NO KEY UPDATE NOWAIT
      `;
      if (!cellRow) return null;
      const cell = toCellRow(cellRow);
      const free = cell.balance_atoms - cell.reserved_atoms;
      const nowMs = Date.now();
      const maxQuote = currentLease.maxObservedQuote > 0n ? currentLease.maxObservedQuote : 1n;
      const lanes = BigInt(settlementLanes);
      const chunk = computeAdaptiveLeaseChunk({
        burnedAtoms: currentLease.burnedAtoms,
        elapsedMs: nowMs - currentLease.burnWindowStartMs,
        maxQuote,
        baseTargetMultiplier: LEASE_SUPPLIER_TARGET_MULTIPLIER / lanes,
        minChunk: LEASE_MIN_SUPPLIER_CHUNK / lanes,
        availableCap: free,
        storageHeadroom: MAX_ATOMS - cell.reserved_atoms,
      });
      if (chunk === 0n) return null;

      cell.reserved_atoms += chunk;
      cell.revision += 1n;
      cell.dirty = true;
      await flushDirtyCells(tx, [cell]);

      const leaseId = crypto.randomUUID();
      const expiresAtMs = nowMs + ttlMs;
      await tx`
        INSERT INTO public.supplier_leases (
          id, node_id, account_id, currency, cell, remaining_atoms, state, expires_at
        ) VALUES (
          ${leaseId}::uuid,
          ${nodeId},
          ${cell.account_id}::uuid,
          ${cell.currency},
          ${cell.cell},
          ${chunk.toString()}::numeric,
          'ACTIVE',
          ${new Date(expiresAtMs).toISOString()}::timestamptz
        )
      `;
      return {
        lane: currentLease.lane,
        leaseId,
        accountId: cell.account_id,
        currency: cell.currency,
        cell: cell.cell,
        initialGrantAtoms: chunk,
        burnedAtoms: 0n,
        burnWindowStartMs: nowMs,
        maxObservedQuote: maxQuote,
        remainingInPg: chunk,
        freeInMemory: chunk,
        expiresAtMs,
        inFlightHolds: 0,
        closing: false,
        lastUsedAtMs: nowMs,
      };
    })
    .catch((error: unknown) => {
      if (postgresState(error) === "55P03" || isRetryableLedgerTransactionError(error)) return null;
      throw error;
    });
}

export function createLeaseRefillController(deps: {
  db: SQL;
  nodeId: string;
  leaseTtlMs: number;
  settlementLanes: SettlementLanes;
  canAcquire: () => boolean;
  activeWallet: (key: string) => ActiveWalletLease | undefined;
  activeSupplier: (key: string) => ActiveSupplierLease | undefined;
  activeApiKey: (key: string) => ActiveApiKeyLease | undefined;
  registerWallet: (lease: ActiveWalletLease) => void;
  registerSupplier: (lease: ActiveSupplierLease) => void;
  registerApiKey: (lease: ActiveApiKeyLease) => void;
  discardWallet: (lease: ActiveWalletLease) => Promise<boolean>;
  discardSupplier: (lease: ActiveSupplierLease) => Promise<boolean>;
  discardApiKey: (lease: ActiveApiKeyLease) => Promise<boolean>;
  refillApiKeyLease: (current: ActiveApiKeyLease) => Promise<ActiveApiKeyLease | null>;
}) {
  const refillingWallets = new Map<string, Promise<void>>();
  const refillingSuppliers = new Map<string, Promise<void>>();
  const refillingApiKeys = new Map<string, Promise<void>>();
  const walletCooldownUntil = new Map<string, number>();
  const supplierCooldownUntil = new Map<string, number>();
  const apiKeyCooldownUntil = new Map<string, number>();
  const walletInvalidationEpoch = new Map<string, number>();
  const supplierInvalidationEpoch = new Map<string, number>();
  const apiKeyInvalidationEpoch = new Map<string, number>();
  const grantingApiKeys = new Map<string, number>();
  let globalApiKeyInvalidationEpoch = 0;

  function bumpWalletInvalidation(wk: string): void {
    walletInvalidationEpoch.set(wk, (walletInvalidationEpoch.get(wk) ?? 0) + 1);
    walletCooldownUntil.delete(wk);
  }

  function bumpSupplierInvalidation(sk: string): void {
    supplierInvalidationEpoch.set(sk, (supplierInvalidationEpoch.get(sk) ?? 0) + 1);
    supplierCooldownUntil.delete(sk);
  }

  function bumpApiKeyInvalidation(kk: string): void {
    const key = kk.toLowerCase();
    apiKeyInvalidationEpoch.set(key, (apiKeyInvalidationEpoch.get(key) ?? 0) + 1);
    apiKeyCooldownUntil.delete(key);
  }

  function bumpAllApiKeyInvalidations(): void {
    globalApiKeyInvalidationEpoch++;
    apiKeyCooldownUntil.clear();
  }

  function prune(nowMs: number): void {
    for (const [k, until] of walletCooldownUntil) {
      if (until <= nowMs) walletCooldownUntil.delete(k);
    }
    for (const [k, until] of supplierCooldownUntil) {
      if (until <= nowMs) supplierCooldownUntil.delete(k);
    }
    for (const [k, until] of apiKeyCooldownUntil) {
      if (until <= nowMs) apiKeyCooldownUntil.delete(k);
    }
    for (const k of walletInvalidationEpoch.keys()) {
      if (!refillingWallets.has(k)) walletInvalidationEpoch.delete(k);
    }
    for (const k of supplierInvalidationEpoch.keys()) {
      if (!refillingSuppliers.has(k)) supplierInvalidationEpoch.delete(k);
    }
    for (const k of apiKeyInvalidationEpoch.keys()) {
      if (!refillingApiKeys.has(k) && !grantingApiKeys.has(k)) apiKeyInvalidationEpoch.delete(k);
    }
  }

  function beginApiKeyGrant(apiKeyIds: Iterable<string>) {
    const globalEpoch = globalApiKeyInvalidationEpoch;
    const keyEpochs = new Map<string, number>();
    for (const rawKey of apiKeyIds) {
      const key = rawKey.toLowerCase();
      if (keyEpochs.has(key)) continue;
      grantingApiKeys.set(key, (grantingApiKeys.get(key) ?? 0) + 1);
      keyEpochs.set(key, apiKeyInvalidationEpoch.get(key) ?? 0);
    }
    let finished = false;
    return {
      isStale(apiKeyId: string): boolean {
        const key = apiKeyId.toLowerCase();
        return (
          !deps.canAcquire() ||
          globalEpoch !== globalApiKeyInvalidationEpoch ||
          (apiKeyInvalidationEpoch.get(key) ?? 0) !== (keyEpochs.get(key) ?? 0)
        );
      },
      finish(): void {
        if (finished) return;
        finished = true;
        for (const key of keyEpochs.keys()) {
          const next = (grantingApiKeys.get(key) ?? 0) - 1;
          if (next <= 0) grantingApiKeys.delete(key);
          else grantingApiKeys.set(key, next);
        }
      },
    };
  }

  function maybeRefillWallet(current: ActiveWalletLease, key: string, nowMs: number): void {
    if (!deps.canAcquire() || current.closing) return;
    if (refillingWallets.has(key) || (walletCooldownUntil.get(key) ?? 0) > nowMs) return;
    const epoch = walletInvalidationEpoch.get(key) ?? 0;
    let run!: Promise<void>;
    run = (async () => {
      try {
        const fresh = await refillWalletLeaseInPg(deps.db, deps.nodeId, current, deps.leaseTtlMs);
        if (!fresh) {
          walletCooldownUntil.set(key, Date.now() + LEASE_REFILL_COOLDOWN_MS);
          return;
        }
        const active = deps.activeWallet(key);
        if (
          !deps.canAcquire() ||
          (walletInvalidationEpoch.get(key) ?? 0) !== epoch ||
          (active !== undefined && active !== current)
        ) {
          await deps.discardWallet(fresh);
          return;
        }
        walletCooldownUntil.delete(key);
        deps.registerWallet(fresh);
      } catch {
        walletCooldownUntil.set(key, Date.now() + LEASE_REFILL_COOLDOWN_MS);
      } finally {
        if (refillingWallets.get(key) === run) refillingWallets.delete(key);
      }
    })();
    refillingWallets.set(key, run);
  }

  function maybeRefillSupplier(current: ActiveSupplierLease, key: string, nowMs: number): void {
    if (!deps.canAcquire() || current.closing) return;
    if (refillingSuppliers.has(key) || (supplierCooldownUntil.get(key) ?? 0) > nowMs) return;
    const epoch = supplierInvalidationEpoch.get(key) ?? 0;
    let run!: Promise<void>;
    run = (async () => {
      try {
        const fresh = await refillSupplierLeaseInPg(
          deps.db,
          deps.nodeId,
          current,
          deps.leaseTtlMs,
          deps.settlementLanes,
        );
        if (!fresh) {
          supplierCooldownUntil.set(key, Date.now() + LEASE_REFILL_COOLDOWN_MS);
          return;
        }
        const active = deps.activeSupplier(key);
        if (
          !deps.canAcquire() ||
          (supplierInvalidationEpoch.get(key) ?? 0) !== epoch ||
          (active !== undefined && active !== current)
        ) {
          await deps.discardSupplier(fresh);
          return;
        }
        supplierCooldownUntil.delete(key);
        deps.registerSupplier(fresh);
      } catch {
        supplierCooldownUntil.set(key, Date.now() + LEASE_REFILL_COOLDOWN_MS);
      } finally {
        if (refillingSuppliers.get(key) === run) refillingSuppliers.delete(key);
      }
    })();
    refillingSuppliers.set(key, run);
  }

  function maybeRefillApiKey(current: ActiveApiKeyLease, rawKey: string, nowMs: number): void {
    const key = rawKey.toLowerCase();
    if (!deps.canAcquire() || current.closing) return;
    if (refillingApiKeys.has(key) || (apiKeyCooldownUntil.get(key) ?? 0) > nowMs) return;
    const epoch = apiKeyInvalidationEpoch.get(key) ?? 0;
    const globalEpoch = globalApiKeyInvalidationEpoch;
    let run!: Promise<void>;
    run = (async () => {
      try {
        const fresh = await deps.refillApiKeyLease(current);
        if (!fresh) {
          apiKeyCooldownUntil.set(key, Date.now() + LEASE_REFILL_COOLDOWN_MS);
          return;
        }
        const active = deps.activeApiKey(key);
        if (
          !deps.canAcquire() ||
          globalEpoch !== globalApiKeyInvalidationEpoch ||
          (apiKeyInvalidationEpoch.get(key) ?? 0) !== epoch ||
          (active !== undefined && active !== current)
        ) {
          await deps.discardApiKey(fresh);
          return;
        }
        apiKeyCooldownUntil.delete(key);
        deps.registerApiKey(fresh);
      } catch {
        apiKeyCooldownUntil.set(key, Date.now() + LEASE_REFILL_COOLDOWN_MS);
      } finally {
        if (refillingApiKeys.get(key) === run) refillingApiKeys.delete(key);
      }
    })();
    refillingApiKeys.set(key, run);
  }

  async function awaitInFlight(): Promise<void> {
    if (refillingWallets.size > 0 || refillingSuppliers.size > 0 || refillingApiKeys.size > 0) {
      await Promise.allSettled([
        ...refillingWallets.values(),
        ...refillingSuppliers.values(),
        ...refillingApiKeys.values(),
      ]);
    }
  }

  return {
    bumpWalletInvalidation,
    bumpSupplierInvalidation,
    bumpApiKeyInvalidation,
    bumpAllApiKeyInvalidations,
    beginApiKeyGrant,
    pendingForWallet: (key: string) => refillingWallets.get(key),
    pendingForApiKey: (key: string) => refillingApiKeys.get(key.toLowerCase()),
    prune,
    maybeRefillWallet,
    maybeRefillSupplier,
    maybeRefillApiKey,
    awaitInFlight,
  };
}

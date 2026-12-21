import type { SQL } from "bun";
import { earliestExpiryOf, type ActiveSupplierLease, type ActiveWalletLease } from "./leases.ts";
import {
  LEASE_MIN_MULTIPLIER,
  LEASE_MIN_SUPPLIER_CHUNK,
  LEASE_MIN_WALLET_CHUNK,
  LEASE_SUPPLIER_TARGET_MULTIPLIER,
  LEASE_TARGET_MULTIPLIER,
  allocateWalletLeaseLots,
  computeAdaptiveLeaseChunk,
} from "./lease-refill.ts";
import type { LeaseLotAllocation } from "./types.ts";
import type { LeaseManager } from "./lease-manager.ts";
import {
  MAX_ATOMS,
  SETTLEMENT_LANES,
  type LotRow,
  type SettlementLanes,
  type SupplierCellRow,
  type WalletRow,
} from "./funds.ts";

export type WalletLeaseDemand = {
  wallet: WalletRow;
  maxQuote: bigint;
  count: number;
};

export type SupplierLeaseDemand = {
  accountCurrency: string;
  lane: number;
  cell: SupplierCellRow;
  maxQuote: bigint;
  count: number;
};

export type NewWalletLeaseRow = {
  id: string;
  wallet_id: string;
  currency: string;
  lot_allocations: LeaseLotAllocation[];
  remaining_atoms: string;
  earliest_lot_expires_at: string | null;
  expires_at: string;
};

export type NewSupplierLeaseRow = {
  id: string;
  account_id: string;
  currency: string;
  cell: number;
  remaining_atoms: string;
  expires_at: string;
};

export function prepareWalletAndSupplierLeases(
  walletLeaseDemand: ReadonlyMap<string, WalletLeaseDemand>,
  supplierLeaseDemand: ReadonlyMap<string, SupplierLeaseDemand>,
  lotsByWallet: ReadonlyMap<string, LotRow[]>,
  leases: Pick<LeaseManager, "hasWallet" | "hasAnyWallet" | "hasSupplier" | "ttlMs">,
  nowMs: number,
  settlementLanes: SettlementLanes = SETTLEMENT_LANES,
): {
  walletRows: NewWalletLeaseRow[];
  createdWallets: ActiveWalletLease[];
  supplierRows: NewSupplierLeaseRow[];
  createdSuppliers: ActiveSupplierLease[];
} {
  const walletRows: NewWalletLeaseRow[] = [];
  const createdWallets: ActiveWalletLease[] = [];

  for (const [wk, demand] of walletLeaseDemand) {
    if (demand.count < 4 || leases.hasWallet(wk)) continue;
    const w = demand.wallet;
    if (w.freeze_reason !== null || w.debt_atoms > 0n || w.credit_reserved_atoms > 0n) continue;
    if (w.available_atoms < demand.maxQuote * LEASE_MIN_MULTIPLIER) continue;
    const wLots = lotsByWallet.get(w.id) ?? [];
    const activeLots = wLots.filter((l) => l.available_atoms > 0n);
    if (activeLots.length === 0) continue;
    if (activeLots.some((l) => l.models.length > 0 || l.operations.length > 0)) continue;
    const chunk = computeAdaptiveLeaseChunk({
      burnedAtoms: 0n,
      elapsedMs: 0,
      maxQuote: demand.maxQuote,
      baseTargetMultiplier: LEASE_TARGET_MULTIPLIER,
      minChunk: LEASE_MIN_WALLET_CHUNK,
      availableCap: w.available_atoms,
      storageHeadroom: MAX_ATOMS - w.reserved_atoms,
    });
    if (chunk === 0n) continue;

    const allocatedLease = allocateWalletLeaseLots(activeLots, chunk, demand.maxQuote * 8n);
    if (!allocatedLease) continue;
    const { leaseLots, reserved } = allocatedLease;
    w.available_atoms -= reserved;
    w.reserved_atoms += reserved;
    w.dirty = true;
    const leaseId = crypto.randomUUID();
    const earliestMs = earliestExpiryOf(leaseLots);
    const expiresAtMs = nowMs + leases.ttlMs;
    walletRows.push({
      id: leaseId,
      wallet_id: w.id,
      currency: w.currency,
      lot_allocations: leaseLots,
      remaining_atoms: reserved.toString(),
      earliest_lot_expires_at: earliestMs === null ? null : new Date(earliestMs).toISOString(),
      expires_at: new Date(expiresAtMs).toISOString(),
    });
    createdWallets.push({
      leaseId,
      walletId: w.id,
      billingAccountId: w.billing_account_id,
      currency: w.currency,
      initialGrantAtoms: reserved,
      burnedAtoms: 0n,
      burnWindowStartMs: nowMs,
      maxObservedQuote: demand.maxQuote,
      remainingInPg: reserved,
      freeInMemory: reserved,
      earliestLotExpiresAtMs: earliestMs,
      expiresAtMs,
      inFlightHolds: 0,
      closing: false,
      lastUsedAtMs: nowMs,
    });
  }

  const supplierRows: NewSupplierLeaseRow[] = [];
  const createdSuppliers: ActiveSupplierLease[] = [];
  const hasAnyWalletLease = leases.hasAnyWallet() || createdWallets.length > 0;

  for (const demand of supplierLeaseDemand.values()) {
    const { accountCurrency, lane } = demand;
    if (!hasAnyWalletLease || demand.count < 4 || leases.hasSupplier(accountCurrency, lane))
      continue;
    const cell = demand.cell;
    const free = cell.balance_atoms - cell.reserved_atoms;
    if (free < demand.maxQuote * LEASE_MIN_MULTIPLIER) continue;
    const budget = BigInt(settlementLanes);
    const chunk = computeAdaptiveLeaseChunk({
      burnedAtoms: 0n,
      elapsedMs: 0,
      maxQuote: demand.maxQuote,
      baseTargetMultiplier: LEASE_SUPPLIER_TARGET_MULTIPLIER / budget,
      minChunk: LEASE_MIN_SUPPLIER_CHUNK / budget,
      availableCap: free,
      storageHeadroom: MAX_ATOMS - cell.reserved_atoms,
    });
    if (chunk === 0n) continue;
    cell.reserved_atoms += chunk;
    cell.revision += 1n;
    cell.dirty = true;
    const leaseId = crypto.randomUUID();
    const expiresAtMs = nowMs + leases.ttlMs;
    supplierRows.push({
      id: leaseId,
      account_id: cell.account_id,
      currency: cell.currency,
      cell: cell.cell,
      remaining_atoms: chunk.toString(),
      expires_at: new Date(expiresAtMs).toISOString(),
    });
    createdSuppliers.push({
      lane,
      leaseId,
      accountId: cell.account_id,
      currency: cell.currency,
      cell: cell.cell,
      initialGrantAtoms: chunk,
      burnedAtoms: 0n,
      burnWindowStartMs: nowMs,
      maxObservedQuote: demand.maxQuote,
      remainingInPg: chunk,
      freeInMemory: chunk,
      expiresAtMs,
      inFlightHolds: 0,
      closing: false,
      lastUsedAtMs: nowMs,
    });
  }

  return { walletRows, createdWallets, supplierRows, createdSuppliers };
}

export async function insertWalletAndSupplierLeasesTx(
  tx: SQL,
  nodeId: string,
  walletRows: readonly NewWalletLeaseRow[],
  supplierRows: readonly NewSupplierLeaseRow[],
): Promise<void> {
  if (walletRows.length > 0) {
    await tx`
      INSERT INTO public.wallet_leases (
        id, node_id, wallet_id, currency, lot_allocations, remaining_atoms, earliest_lot_expires_at, state, expires_at
      )
      SELECT
        u.id, ${nodeId}, u.wallet_id, u.currency, u.lot_allocations::jsonb, u.remaining_atoms,
        u.earliest_lot_expires_at, 'ACTIVE', u.expires_at
      FROM unnest(
        ${walletRows.map((l) => l.id)}::uuid[],
        ${walletRows.map((l) => l.wallet_id)}::uuid[],
        ${walletRows.map((l) => l.currency)}::text[],
        ${walletRows.map((l) => JSON.stringify(l.lot_allocations))}::text[],
        ${walletRows.map((l) => l.remaining_atoms)}::numeric[],
        ${walletRows.map((l) => l.earliest_lot_expires_at)}::timestamptz[],
        ${walletRows.map((l) => l.expires_at)}::timestamptz[]
      ) AS u(id, wallet_id, currency, lot_allocations, remaining_atoms, earliest_lot_expires_at, expires_at)
    `;
  }

  if (supplierRows.length > 0) {
    await tx`
      INSERT INTO public.supplier_leases (
        id, node_id, account_id, currency, cell, remaining_atoms, state, expires_at
      )
      SELECT
        u.id, ${nodeId}, u.account_id, u.currency, u.cell, u.remaining_atoms, 'ACTIVE', u.expires_at
      FROM unnest(
        ${supplierRows.map((l) => l.id)}::uuid[],
        ${supplierRows.map((l) => l.account_id)}::uuid[],
        ${supplierRows.map((l) => l.currency)}::text[],
        ${supplierRows.map((l) => l.cell)}::smallint[],
        ${supplierRows.map((l) => l.remaining_atoms)}::numeric[],
        ${supplierRows.map((l) => l.expires_at)}::timestamptz[]
      ) AS u(id, account_id, currency, cell, remaining_atoms, expires_at)
    `;
  }
}

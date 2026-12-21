import type { SQL } from "bun";
import {
  detachHoldFromLeaseTx,
  HoldFundingError,
  LeaseFundingMismatch,
  readWalletReserves,
  walletBacksSharedReservation,
} from "./leases.ts";
import type { HoldLotAllocation } from "./types.ts";
import type { LeaseManager } from "./lease-manager.ts";
import { releaseKeyReservationInTx } from "./key-spend.ts";
import {
  readWalletLotReservations,
  computeFreezeReason,
  cellKey,
  toWalletRow,
  insertJournalLines,
  flushDirtyWallets,
  flushDirtyLots,
  flushDirtyCells,
  type SupplierCellRow,
  type JournalLine,
  walletColumns,
  lockLotsById,
  lotExpired,
} from "./funds.ts";
import { lockAvailableCells, lockExactCells, type CellTarget } from "./supplier-cell-locks.ts";
import {
  allSupplierAttemptsKnown,
  backedSupplierCells,
  decodeSupplierHolds,
  readSupplierAttemptFunding,
  readSupplierDebits,
  readSupplierReserves,
  type StoredSupplierHoldEntry,
} from "./supplier-reservations.ts";
import { returnClosedEnterpriseAllocations } from "./enterprise-allocations.ts";
import { lockLeaseAdvisoryTx } from "./lease-advisory.ts";

export type HoldRelease = {
  released: boolean;
  detachment?: {
    wlId: string | null;
    heldCust: bigint;
    slId: string | null;
    supAtoms: bigint;
    klId: string | null;
  };
};

export type DetachableHoldRow = {
  request_id: unknown;
  billing_account_id?: unknown;
  wallet_id: unknown;
  api_key_id?: unknown;
  key_reserved_atoms?: unknown;
  state: unknown;
  wallet_lease_id: unknown;
  supplier_lease_id: unknown;
  api_key_lease_id?: unknown;
  lot_allocations: unknown;
};

export async function detachHoldRow(
  tx: SQL,
  hold: DetachableHoldRow,
  heldAtoms: bigint,
  creditAtoms: bigint,
  supHolds: readonly StoredSupplierHoldEntry[],
  options?: Parameters<typeof detachHoldFromLeaseTx>[2],
): Promise<{
  lotAllocs: HoldLotAllocation[];
  keyReservedAtoms: bigint;
  detachment?: HoldRelease["detachment"];
}> {
  const lotAllocs = (hold.lot_allocations ?? []) as HoldLotAllocation[];
  const keyReservedAtoms = BigInt(String(hold.key_reserved_atoms ?? "0"));
  if (!hold.wallet_lease_id && !hold.supplier_lease_id && !hold.api_key_lease_id) {
    return { lotAllocs, keyReservedAtoms };
  }
  const det = await detachHoldFromLeaseTx(
    tx,
    {
      request_id: String(hold.request_id),
      billing_account_id: hold.billing_account_id ? String(hold.billing_account_id) : null,
      wallet_id: String(hold.wallet_id),
      api_key_id: hold.api_key_id ? String(hold.api_key_id) : null,
      held_atoms: heldAtoms,
      credit_atoms: creditAtoms,
      key_reserved_atoms: keyReservedAtoms,
      state: String(hold.state),
      wallet_lease_id: hold.wallet_lease_id ? String(hold.wallet_lease_id) : null,
      supplier_lease_id: hold.supplier_lease_id ? String(hold.supplier_lease_id) : null,
      api_key_lease_id: hold.api_key_lease_id ? String(hold.api_key_lease_id) : null,
      lot_allocations: lotAllocs,
      supplier_holds: supHolds,
    },
    options,
  );
  return {
    lotAllocs: det.lot_allocations,
    keyReservedAtoms: det.key_reserved_atoms,
    detachment: {
      wlId: det.detachedWalletLeaseId,
      heldCust: heldAtoms,
      slId: det.detachedSupplierLeaseId,
      supAtoms: det.detachedSupplierAtoms,
      klId: det.detachedApiKeyLeaseId,
    },
  };
}

export async function releaseHoldInTx(
  tx: SQL,
  requestId: string,
  scope: "ALL" | "CUSTOMER" = "ALL",
  providerRequestIds?: ReadonlyMap<string, string>,
  cellMode: "wait" | "defer" = "wait",
): Promise<HoldRelease> {
  const rows = await tx`
          SELECT request_id, billing_account_id, wallet_id, api_key_id, key_reserved_atoms::text, held_atoms::text, credit_atoms::text, lot_allocations, supplier_holds::text, wallet_lease_id, supplier_lease_id, api_key_lease_id, state
          FROM public.billing_holds WHERE request_id = ${requestId} FOR NO KEY UPDATE
        `;
  if (!rows.length) return { released: false };
  const hold = rows[0]!;
  if (hold.state === "RELEASED") return { released: true };
  if (hold.state !== "HELD" && hold.state !== "UNKNOWN") return { released: false };

  const heldAtoms = BigInt(String(hold.held_atoms));
  const creditAtoms = BigInt(String(hold.credit_atoms));
  const heldFunded = heldAtoms - creditAtoms;
  const holdApiKeyId = hold.api_key_id ? String(hold.api_key_id) : null;
  const keyReservedAtoms = BigInt(String(hold.key_reserved_atoms ?? "0"));
  let lotAllocs = (hold.lot_allocations ?? []) as HoldLotAllocation[];
  const supHolds = decodeSupplierHolds(hold.supplier_holds);
  const directReservations = hold.wallet_lease_id
    ? null
    : readWalletLotReservations(lotAllocs, heldFunded);
  if (!hold.wallet_lease_id && !directReservations) {
    throw new HoldFundingError(`Wallet funding allocation is invalid for hold ${requestId}`);
  }
  if (scope === "ALL" && !allSupplierAttemptsKnown(supHolds)) {
    throw new LeaseFundingMismatch(`Supplier funding does not cover hold ${requestId}`);
  }
  const cellTargets =
    scope === "ALL" ? supHolds.filter((sh) => sh?.state === "HELD" || sh?.state === "UNKNOWN") : [];
  const targets: CellTarget[] = cellTargets.map((attempt) => {
    const funding = readSupplierAttemptFunding(attempt);
    if (!funding)
      throw new LeaseFundingMismatch(`Supplier funding does not cover hold ${requestId}`);
    return funding;
  });

  if (holdApiKeyId && (keyReservedAtoms > 0n || hold.api_key_lease_id)) {
    await tx`SELECT id FROM public.api_keys WHERE id = ${holdApiKeyId}::uuid FOR NO KEY UPDATE`;
  }
  if (hold.api_key_lease_id) {
    await lockLeaseAdvisoryTx(tx, "api_key", [String(hold.api_key_lease_id)]);
    await tx`SELECT id FROM public.api_key_leases WHERE id = ${hold.api_key_lease_id}::uuid FOR UPDATE`;
  }

  const leaseLotIds = new Set<string>();
  if (hold.wallet_lease_id) {
    await lockLeaseAdvisoryTx(tx, "wallet", [String(hold.wallet_lease_id)]);
    const [wl] = await tx<
      {
        lot_allocations: HoldLotAllocation[] | null;
        remaining_atoms: string;
        spent_lot_id: string | null;
      }[]
    >`
      SELECT lot_allocations, remaining_atoms::text, spent_lot_id::text
      FROM public.wallet_leases WHERE id = ${hold.wallet_lease_id} FOR UPDATE
    `;
    if (wl) {
      const leaseRes = readWalletLotReservations(
        wl.lot_allocations ?? [],
        BigInt(wl.remaining_atoms),
      );
      if (leaseRes) {
        for (const id of leaseRes.keys()) leaseLotIds.add(id);
      }
      if (wl.spent_lot_id) leaseLotIds.add(wl.spent_lot_id);
    }
  }
  const allCellTargets = [...targets];
  if (hold.supplier_lease_id) {
    await lockLeaseAdvisoryTx(tx, "supplier", [String(hold.supplier_lease_id)]);
    const [sl] = await tx<{ account_id: string; currency: string; cell: number }[]>`
      SELECT account_id, currency, cell
      FROM public.supplier_leases WHERE id = ${hold.supplier_lease_id} FOR UPDATE
    `;
    if (sl) {
      allCellTargets.push({
        account_id: sl.account_id,
        currency: sl.currency,
        cell: Number(sl.cell),
      });
    }
  }

  const wRows = await tx`
          SELECT ${walletColumns(tx)}
          FROM public.wallets WHERE id = ${hold.wallet_id} FOR NO KEY UPDATE
        `;
  if (!wRows.length) {
    throw new HoldFundingError(`Wallet funding does not cover hold ${requestId}`);
  }
  const wallet = toWalletRow(wRows[0]!);
  const neededLotIds = [
    ...new Set([...(directReservations ? directReservations.keys() : []), ...leaseLotIds]),
  ].sort();
  const lotsById = await lockLotsById(tx, neededLotIds);
  const sharedReserves = (await readWalletReserves(tx, [wallet.id])).get(wallet.id);

  const cells =
    cellMode === "defer"
      ? await lockAvailableCells(tx, allCellTargets)
      : await lockExactCells(tx, allCellTargets);
  const cellsByKey = new Map<string, SupplierCellRow>();
  for (const c of cells) cellsByKey.set(cellKey(c.account_id, c.currency, c.cell), c);
  const required = await readSupplierReserves(tx, cells);
  const backedCells = backedSupplierCells(cells, required);

  const detached = await detachHoldRow(tx, hold, heldAtoms, creditAtoms, supHolds, {
    walletFunding: { wallet, lotsById, sharedReserves: sharedReserves ?? null },
    backedSupplierCells: backedCells,
  });
  lotAllocs = detached.lotAllocs;
  const detachment = detached.detachment;
  await releaseKeyReservationInTx(tx, holdApiKeyId, detached.keyReservedAtoms);

  const reservations = directReservations ?? readWalletLotReservations(lotAllocs, heldFunded);
  if (
    !reservations ||
    !walletBacksSharedReservation(
      wallet,
      heldFunded,
      creditAtoms,
      reservations,
      lotsById,
      sharedReserves,
    )
  ) {
    throw new HoldFundingError(`Wallet funding does not cover hold ${requestId}`);
  }

  const debits =
    scope === "ALL" ? readSupplierDebits(cellTargets, cellsByKey, backedCells) : new Map();
  if (!debits) {
    throw new LeaseFundingMismatch(`Supplier funding does not cover hold ${requestId}`);
  }

  const journals: JournalLine[] = [];
  let returnedAvail = 0n;
  let expiredHold = 0n;
  for (const alloc of lotAllocs) {
    const lot = lotsById.get(alloc.lot_id)!;
    const amt = BigInt(alloc.amount_atoms);
    lot.reserved_atoms -= amt;
    if (lotExpired(lot)) {
      lot.expired_atoms += amt;
      expiredHold += amt;
      const base = {
        journal_id: crypto.randomUUID(),
        side: "CUSTOMER" as const,
        entity_id: wallet.id,
        request_id: requestId,
        reference: `release_expire:${requestId}:${lot.id}`,
        kind: "EXPIRE" as const,
        currency: wallet.currency,
      };
      journals.push(
        { ...base, ordinal: 0, account: `lot:${lot.id}:available`, atoms: -amt },
        { ...base, ordinal: 1, account: `lot:${lot.id}:expired`, atoms: amt },
      );
    } else {
      lot.available_atoms += amt;
      returnedAvail += amt;
    }
    lot.dirty = true;
  }

  wallet.reserved_atoms -= heldFunded;
  wallet.credit_reserved_atoms -= creditAtoms;
  wallet.available_atoms += returnedAvail;
  wallet.expired_atoms += expiredHold;
  wallet.freeze_reason = computeFreezeReason(wallet);
  wallet.dirty = true;

  const updatedSup = supHolds.map((sh) => {
    if (sh && (sh.state === "HELD" || sh.state === "UNKNOWN")) {
      if (scope === "CUSTOMER") {
        const providerRequestId = sh.provider_request_id ?? providerRequestIds?.get(sh.attempt_id);
        return {
          ...sh,
          ...(providerRequestId ? { provider_request_id: providerRequestId } : {}),
          state: "UNKNOWN" as const,
        };
      }
      const { cell, atoms } = debits.get(sh)!;
      cell.reserved_atoms -= atoms;
      cell.revision += 1n;
      cell.dirty = true;
      return { ...sh, state: "RELEASED" as const };
    }
    return sh;
  });

  await flushDirtyWallets(tx, [wallet]);
  await flushDirtyLots(tx, lotsById.values());
  if ([...lotsById.values()].some((lot) => lot.enterprise_allocation_id !== null)) {
    await returnClosedEnterpriseAllocations(tx, [wallet.id]);
  }
  await flushDirtyCells(tx, cells);
  await insertJournalLines(tx, journals);
  await tx`
          UPDATE public.billing_holds
          SET state = 'RELEASED', supplier_holds = ${updatedSup}::jsonb, closed_at = now()
            ${scope === "CUSTOMER" && hold.state === "HELD" && updatedSup.some((entry) => entry?.state === "UNKNOWN") ? tx`,reconciliation_started_at=COALESCE(reconciliation_started_at,now())` : tx``}
          WHERE request_id = ${requestId}
        `;
  return { released: true, ...(detachment ? { detachment } : {}) };
}

export function notifyHoldRelease(
  notifyDetachedLocal: LeaseManager["notifyDetachedLocal"],
  requestId: string,
  { released, detachment }: HoldRelease,
): void {
  if (released) {
    notifyDetachedLocal(
      requestId,
      detachment?.wlId ?? null,
      detachment?.heldCust ?? 0n,
      detachment?.slId ?? null,
      detachment?.supAtoms ?? 0n,
      detachment?.klId ?? null,
    );
  }
}

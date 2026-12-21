import type { SQL } from "bun";
import type {
  AcquireHoldInput,
  HoldLotAllocation,
  LeaseLotAllocation,
  SupplierHoldEntry,
} from "./types.ts";
import {
  cellKey,
  lockLotsById,
  readWalletLotReservations,
  toWalletRow,
  type LotRow,
  type WalletRow,
  walletBacksReservation,
  walletColumns,
} from "./funds.ts";
import {
  readBackedSupplierLeaseIds,
  readSupplierLeaseClaim,
  readSupplierReserves,
  supplierCellBacked,
  type StoredSupplierHoldEntry,
  type SupplierLeaseReservation,
} from "./supplier-reservations.ts";
import { lockActiveWalletLeasesAdvisoryTx, lockLeaseAdvisoryTx } from "./lease-advisory.ts";

export class HoldFundingError extends Error {}

export class LeaseFundingMismatch extends HoldFundingError {}

export type WalletReserveRequirement = {
  reserved: bigint;
  credit: bigint;
  byLot: Map<string, bigint>;
};

export function walletBacksSharedReservation(
  wallet: WalletRow,
  fundedAtoms: bigint,
  creditAtoms: bigint,
  reservations: ReadonlyMap<string, bigint>,
  lots: ReadonlyMap<string, LotRow>,
  sharedRequired: WalletReserveRequirement | null | undefined,
): boolean {
  if (!sharedRequired) return false;
  if (!walletBacksReservation(wallet, fundedAtoms, creditAtoms, reservations, lots)) return false;
  if (
    wallet.reserved_atoms < sharedRequired.reserved ||
    wallet.credit_reserved_atoms < sharedRequired.credit
  ) {
    return false;
  }
  for (const id of reservations.keys()) {
    const lot = lots.get(id);
    const required = sharedRequired.byLot.get(id) ?? 0n;
    if (!lot || lot.reserved_atoms < required) return false;
  }
  return true;
}

export function consumeSharedWalletReserve(
  shared: WalletReserveRequirement | null | undefined,
  fundedAtoms: bigint,
  creditAtoms: bigint,
  allocations: readonly HoldLotAllocation[],
): void {
  if (!shared) return;
  shared.reserved -= fundedAtoms;
  shared.credit -= creditAtoms;
  for (const alloc of allocations) {
    shared.byLot.set(
      alloc.lot_id,
      (shared.byLot.get(alloc.lot_id) ?? 0n) - BigInt(alloc.amount_atoms),
    );
  }
}

export async function readWalletReserves(
  tx: SQL,
  walletIds: readonly string[],
): Promise<Map<string, WalletReserveRequirement | null>> {
  const uniqueIds = [...new Set(walletIds)];
  if (uniqueIds.length === 0) return new Map();
  const rows = await tx<
    {
      wallet_id: string;
      reserved_atoms: string;
      credit_atoms: string;
      invalid: boolean;
      lots: Record<string, string> | string;
    }[]
  >`
    WITH target_wallets AS (
      SELECT id FROM unnest(${uniqueIds}::uuid[]) AS id
    ), lease_rows AS MATERIALIZED (
      SELECT id, wallet_id, remaining_atoms, spent_atoms, spent_lot_id, lot_allocations
      FROM public.wallet_leases
      WHERE wallet_id = ANY(${uniqueIds}::uuid[]) AND state = 'ACTIVE'
    ), direct_holds AS MATERIALIZED (
      SELECT wallet_id, held_atoms, credit_atoms, lot_allocations
      FROM public.billing_holds
      WHERE wallet_id = ANY(${uniqueIds}::uuid[])
        AND wallet_lease_id IS NULL AND state IN ('HELD', 'UNKNOWN')
    ), raw_allocs AS (
      SELECT l.wallet_id, l.id AS lease_id,
        CASE WHEN entry->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN (entry->>'lot_id')::uuid END AS lot_id,
        CASE WHEN jsonb_typeof(entry->'amount_atoms') = 'string'
            AND entry->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
          THEN (entry->>'amount_atoms')::numeric END AS atoms
      FROM lease_rows l CROSS JOIN LATERAL jsonb_array_elements(l.lot_allocations) entry
      UNION ALL
      SELECT l.wallet_id, NULL::uuid AS lease_id, l.spent_lot_id AS lot_id, l.spent_atoms AS atoms
      FROM lease_rows l WHERE l.spent_atoms > 0 AND l.spent_lot_id IS NOT NULL
      UNION ALL
      SELECT h.wallet_id, NULL::uuid AS lease_id,
        CASE WHEN entry->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN (entry->>'lot_id')::uuid END AS lot_id,
        CASE WHEN jsonb_typeof(entry->'amount_atoms') = 'string'
            AND entry->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
          THEN (entry->>'amount_atoms')::numeric END AS atoms
      FROM direct_holds h CROSS JOIN LATERAL jsonb_array_elements(h.lot_allocations) entry
    ), lease_alloc_sums AS (
      SELECT l.id AS lease_id, l.wallet_id, l.remaining_atoms,
        coalesce(sum(a.atoms) FILTER (WHERE a.lot_id IS NOT NULL AND a.atoms IS NOT NULL), 0) AS alloc_sum
      FROM lease_rows l
      LEFT JOIN raw_allocs a ON a.lease_id = l.id
      GROUP BY l.id, l.wallet_id, l.remaining_atoms
    ), lease_totals AS (
      SELECT l.wallet_id, sum(l.remaining_atoms + l.spent_atoms) AS reserved,
        bool_or((l.spent_atoms > 0 AND l.spent_lot_id IS NULL) OR ls.alloc_sum <> l.remaining_atoms) AS invalid
      FROM lease_rows l JOIN lease_alloc_sums ls ON ls.lease_id = l.id
      GROUP BY l.wallet_id
    ), hold_totals AS (
      SELECT wallet_id, sum(held_atoms - credit_atoms) AS reserved, sum(credit_atoms) AS credit
      FROM direct_holds GROUP BY wallet_id
    ), lot_totals AS (
      SELECT wallet_id, lot_id, sum(atoms) AS total, bool_or(lot_id IS NULL OR atoms IS NULL) AS invalid
      FROM raw_allocs GROUP BY wallet_id, lot_id
    ), allocations AS (
      SELECT wallet_id, bool_or(invalid) AS invalid,
        jsonb_object_agg(lot_id::text, total::text) FILTER (WHERE NOT invalid) AS lots
      FROM lot_totals GROUP BY wallet_id
    )
    SELECT tw.id AS wallet_id,
      (coalesce(l.reserved,0)+coalesce(h.reserved,0))::text AS reserved_atoms,
      coalesce(h.credit,0)::text AS credit_atoms,
      coalesce(l.invalid,false) OR coalesce(a.invalid,false) AS invalid,
      coalesce(a.lots,'{}'::jsonb) AS lots
    FROM target_wallets tw
    LEFT JOIN lease_totals l ON l.wallet_id=tw.id
    LEFT JOIN hold_totals h ON h.wallet_id=tw.id
    LEFT JOIN allocations a ON a.wallet_id=tw.id
  `;
  const result = new Map<string, WalletReserveRequirement | null>();
  for (const row of rows) {
    if (row.invalid) {
      result.set(row.wallet_id, null);
      continue;
    }
    const rawLots =
      typeof row.lots === "string" ? (JSON.parse(row.lots) as Record<string, string>) : row.lots;
    const byLot = new Map<string, bigint>();
    for (const [lotId, amount] of Object.entries(rawLots ?? {})) {
      byLot.set(lotId, BigInt(amount));
    }
    result.set(row.wallet_id, {
      reserved: BigInt(row.reserved_atoms),
      credit: BigInt(row.credit_atoms),
      byLot,
    });
  }
  return result;
}

async function isWalletLeaseBacked(
  tx: SQL,
  leaseId: string,
  walletId: string,
  remaining: bigint,
): Promise<boolean> {
  const holds = await tx<{ held_atoms: string; exclusive: boolean }[]>`
    SELECT held_atoms::text, public.wallet_lease_hold_is_exclusive(
      wallet_id, ${walletId}::uuid, credit_atoms, lot_allocations) AS exclusive
    FROM public.billing_holds
    WHERE wallet_lease_id = ${leaseId}::uuid
      AND state IN ('HELD', 'UNKNOWN')
  `;
  let available = remaining;
  for (const hold of holds) {
    const claimed = BigInt(hold.held_atoms);
    if (!hold.exclusive || claimed > available) {
      return false;
    }
    available -= claimed;
  }
  return true;
}

export function walletLeaseReservations(
  lots: readonly LeaseLotAllocation[],
  remaining: bigint,
  spent: bigint,
  spentLotId: string | null,
) {
  const reservations = readWalletLotReservations(lots, remaining);
  if (!reservations || (spent > 0n && !spentLotId)) return null;
  if (spentLotId) reservations.set(spentLotId, (reservations.get(spentLotId) ?? 0n) + spent);
  return reservations;
}

export async function lockWalletLeaseFunding(
  tx: SQL,
  funding: {
    walletId: string;
    reserved: bigint;
    reservedByLot: Map<string, bigint>;
  },
  nowait = false,
) {
  const { walletId, reserved, reservedByLot } = funding;
  const [row] = await tx`
    SELECT ${walletColumns(tx)} FROM public.wallets WHERE id = ${walletId}::uuid
    FOR NO KEY UPDATE ${nowait ? tx`NOWAIT` : tx``}
  `;
  if (!row) return null;
  const wallet = toWalletRow(row);
  const lotsById = await lockLotsById(tx, [...reservedByLot.keys()].sort(), nowait);
  const sharedReserves =
    reserved > 0n ? (await readWalletReserves(tx, [walletId])).get(walletId) : undefined;
  if (
    reserved > 0n &&
    !walletBacksSharedReservation(wallet, reserved, 0n, reservedByLot, lotsById, sharedReserves)
  ) {
    return null;
  }
  return { wallet, lotsById };
}

export type PendingLeaseSpend = {
  id: string;
  spent_lot_id: string;
  spent_atoms: bigint;
};

export async function lockActiveWalletLeaseSpendTx(
  tx: SQL,
  walletId: string,
): Promise<PendingLeaseSpend[]> {
  const leaseIds = await lockActiveWalletLeasesAdvisoryTx(tx, walletId);
  if (leaseIds.length === 0) return [];
  const rows = await tx<{ id: string; spent_lot_id: string | null; spent_atoms: string }[]>`
    SELECT id::text AS id, spent_lot_id::text AS spent_lot_id, spent_atoms::text AS spent_atoms
    FROM public.wallet_leases
    WHERE id = ANY(${leaseIds}::uuid[]) AND state = 'ACTIVE'
    ORDER BY id
    FOR NO KEY UPDATE
  `;
  const pending: PendingLeaseSpend[] = [];
  for (const r of rows) {
    const spent = BigInt(r.spent_atoms);
    if (spent <= 0n) continue;
    if (!r.spent_lot_id) {
      throw new LeaseFundingMismatch(`Wallet lease ${r.id} has spent_atoms without spent_lot_id`);
    }
    pending.push({
      id: r.id,
      spent_lot_id: r.spent_lot_id,
      spent_atoms: spent,
    });
  }
  return pending;
}

export async function flushActiveWalletLeaseSpendTx(
  tx: SQL,
  wallet: WalletRow,
  leases: readonly PendingLeaseSpend[],
): Promise<void> {
  if (leases.length === 0) return;
  const spentByLot = new Map<string, bigint>();
  let totalSpent = 0n;
  for (const l of leases) {
    totalSpent += l.spent_atoms;
    spentByLot.set(l.spent_lot_id, (spentByLot.get(l.spent_lot_id) ?? 0n) + l.spent_atoms);
  }
  const lotIds = [...spentByLot.keys()].sort();
  const lotSpents = lotIds.map((id) => spentByLot.get(id)!.toString());
  const leaseIds = leases.map((l) => l.id);

  const lockedLots = await tx<{ id: string; reserved_atoms: string }[]>`
    SELECT id::text AS id, reserved_atoms::text AS reserved_atoms
    FROM public.wallet_lots
    WHERE id = ANY(${lotIds}::uuid[]) AND wallet_id = ${wallet.id}::uuid
    ORDER BY id
    FOR NO KEY UPDATE
  `;
  const sharedReserves = (await readWalletReserves(tx, [wallet.id])).get(wallet.id);
  if (
    lockedLots.length !== lotIds.length ||
    !sharedReserves ||
    wallet.reserved_atoms < totalSpent ||
    wallet.reserved_atoms < sharedReserves.reserved
  ) {
    throw new LeaseFundingMismatch(
      `Wallet lease deferred spend is unbacked for wallet ${wallet.id}`,
    );
  }
  for (const lot of lockedLots) {
    const reserved = BigInt(lot.reserved_atoms);
    const spent = spentByLot.get(lot.id)!;
    const required = sharedReserves.byLot.get(lot.id) ?? 0n;
    if (reserved < spent || reserved < required) {
      throw new LeaseFundingMismatch(`Wallet lease deferred spend lot ${lot.id} is unbacked`);
    }
  }
  await tx`
    UPDATE public.wallet_lots AS l
    SET reserved_atoms = l.reserved_atoms - u.spent,
        spent_atoms = l.spent_atoms + u.spent
    FROM unnest(${lotIds}::uuid[], ${lotSpents}::numeric[]) AS u(id, spent)
    WHERE l.id = u.id AND l.wallet_id = ${wallet.id}::uuid
  `;
  wallet.reserved_atoms -= totalSpent;
  wallet.spent_atoms += totalSpent;
  await tx`
    UPDATE public.wallets
    SET reserved_atoms = ${wallet.reserved_atoms.toString()}::numeric,
        spent_atoms = ${wallet.spent_atoms.toString()}::numeric
    WHERE id = ${wallet.id}::uuid
  `;
  await tx`
    UPDATE public.wallet_leases
    SET spent_atoms = 0,
        spent_lot_id = NULL,
        updated_at = now()
    WHERE id = ANY(${leaseIds}::uuid[])
  `;
}

export type ActiveWalletLease = {
  leaseId: string;
  walletId: string;
  billingAccountId: string;
  currency: string;
  initialGrantAtoms: bigint;
  burnedAtoms: bigint;
  burnWindowStartMs: number;
  maxObservedQuote: bigint;
  remainingInPg: bigint;
  freeInMemory: bigint;
  earliestLotExpiresAtMs: number | null;
  expiresAtMs: number;
  inFlightHolds: number;
  closing: boolean;
  lastUsedAtMs: number;
};

export type ActiveSupplierLease = {
  lane: number;
  leaseId: string;
  accountId: string;
  currency: string;
  cell: number;
  initialGrantAtoms: bigint;
  burnedAtoms: bigint;
  burnWindowStartMs: number;
  maxObservedQuote: bigint;
  remainingInPg: bigint;
  freeInMemory: bigint;
  expiresAtMs: number;
  inFlightHolds: number;
  closing: boolean;
  lastUsedAtMs: number;
};

export type FastHoldLifecycleState = "active" | "committing_fast" | "materializing" | "closed";

export type LeasedHoldMeta = {
  requestId: string;
  walletLeaseId: string;
  supplierLeaseId: string;
  apiKeyLeaseId: string | null;
  walletId: string;
  billingAccountId: string;
  apiKeyId: string | null;
  pricingOverrideId: string | null;
  discountNumerator: string | null;
  discountDenominator: string | null;
  currency: string;
  operation: string;
  model: string;
  heldCustomerAtoms: bigint;
  heldSupplierAtoms: bigint;
  attempt: SupplierHoldEntry;
  materialized?: boolean;
  fastState?: FastHoldLifecycleState;
  fastCommitDone?: Promise<void>;
  fastInput?: AcquireHoldInput;
};

export function carveFromLeaseLots(
  leaseLots: LeaseLotAllocation[],
  amount: bigint,
): { carved: HoldLotAllocation[]; remaining: LeaseLotAllocation[]; taken: bigint } {
  let rem = amount;
  const carved: HoldLotAllocation[] = [];
  const remaining: LeaseLotAllocation[] = [];
  for (const entry of leaseLots) {
    const avail = BigInt(entry.amount_atoms);
    if (avail <= 0n) continue;
    if (rem > 0n) {
      const take = rem < avail ? rem : avail;
      rem -= take;
      if (take > 0n) {
        carved.push({ lot_id: entry.lot_id, amount_atoms: take.toString() });
      }
      const left = avail - take;
      if (left > 0n) {
        remaining.push({
          lot_id: entry.lot_id,
          amount_atoms: left.toString(),
          expires_at_ms: entry.expires_at_ms,
        });
      }
    } else {
      remaining.push({
        lot_id: entry.lot_id,
        amount_atoms: avail.toString(),
        expires_at_ms: entry.expires_at_ms,
      });
    }
  }
  return { carved, remaining, taken: amount - rem };
}

export function earliestExpiryOf(lots: readonly LeaseLotAllocation[]): number | null {
  let min: number | null = null;
  for (const l of lots) {
    if (BigInt(l.amount_atoms) <= 0n) continue;
    if (l.expires_at_ms !== null && (min === null || l.expires_at_ms < min)) {
      min = l.expires_at_ms;
    }
  }
  return min;
}

async function isApiKeyLeaseBacked(
  tx: SQL,
  leaseId: string,
  apiKeyId: string,
  billingAccountId: string,
  remaining: bigint,
): Promise<boolean> {
  const holds = await tx<
    {
      api_key_id: string | null;
      billing_account_id: string;
      held_atoms: string;
      key_reserved_atoms: string;
    }[]
  >`
    SELECT api_key_id::text AS api_key_id, billing_account_id::text AS billing_account_id,
      held_atoms::text AS held_atoms, key_reserved_atoms::text AS key_reserved_atoms
    FROM public.billing_holds
    WHERE api_key_lease_id = ${leaseId}::uuid
      AND state IN ('HELD', 'UNKNOWN')
  `;
  const expectedKey = apiKeyId.toLowerCase();
  const expectedAcct = billingAccountId.toLowerCase();
  let available = remaining;
  for (const hold of holds) {
    const claimed = BigInt(hold.held_atoms);
    if (
      hold.api_key_id?.toLowerCase() !== expectedKey ||
      hold.billing_account_id.toLowerCase() !== expectedAcct ||
      BigInt(hold.key_reserved_atoms) !== 0n ||
      claimed > available
    ) {
      return false;
    }
    available -= claimed;
  }
  return true;
}

export async function detachHoldFromLeaseTx(
  tx: SQL,
  hold: {
    request_id: string;
    billing_account_id?: string | null;
    wallet_id: string;
    api_key_id?: string | null;
    held_atoms: bigint;
    credit_atoms: bigint;
    key_reserved_atoms?: bigint;
    state: string;
    wallet_lease_id: string | null;
    supplier_lease_id: string | null;
    api_key_lease_id?: string | null;
    lot_allocations: HoldLotAllocation[];
    supplier_holds: readonly StoredSupplierHoldEntry[];
  },
  options: {
    detachApiKey?: boolean;
    detachWallet?: boolean;
    detachSupplier?: boolean;
    nowait?: boolean;
    walletFunding?: {
      wallet: WalletRow;
      lotsById: ReadonlyMap<string, LotRow>;
      sharedReserves?: WalletReserveRequirement | null;
    };
    backedSupplierCells?: ReadonlySet<string>;
  } = {},
): Promise<{
  lot_allocations: HoldLotAllocation[];
  key_reserved_atoms: bigint;
  detachedApiKeyLeaseId: string | null;
  detachedWalletLeaseId: string | null;
  detachedSupplierLeaseId: string | null;
  detachedSupplierAtoms: bigint;
}> {
  const detachApiKey = options.detachApiKey ?? true;
  const detachWallet = options.detachWallet ?? true;
  const detachSupplier = options.detachSupplier ?? true;
  const nowait = options.nowait ?? false;
  let lotAllocations = hold.lot_allocations;
  let keyReservedAtoms = hold.key_reserved_atoms ?? 0n;
  let detachedApiKeyLeaseId: string | null = null;
  let detachedWalletLeaseId: string | null = null;
  let detachedSupplierLeaseId: string | null = null;
  let detachedSupplierAtoms = 0n;
  let lockedApiKeyLease:
    | {
        id: string;
        apiKeyId: string;
        billingAccountId: string;
        remaining: bigint;
      }
    | undefined;
  let lockedWalletLease:
    | {
        id: string;
        walletId: string;
        currency: string;
        lots: LeaseLotAllocation[];
        remaining: bigint;
        reserved: bigint;
        reservedByLot: Map<string, bigint>;
      }
    | undefined;
  let lockedSupplierLease:
    | {
        id: string;
        reservation: SupplierLeaseReservation;
        claim: bigint;
      }
    | undefined;

  if (detachApiKey && hold.api_key_lease_id) {
    await lockLeaseAdvisoryTx(tx, "api_key", [hold.api_key_lease_id], nowait);
    const [kl] = await tx`
      SELECT id::text AS id, api_key_id::text AS api_key_id,
        billing_account_id::text AS billing_account_id,
        remaining_atoms::text AS remaining_atoms, state
      FROM public.api_key_leases WHERE id = ${hold.api_key_lease_id}::uuid
      FOR UPDATE ${nowait ? tx`NOWAIT` : tx``}
    `;
    if (kl?.state !== "ACTIVE") {
      throw new LeaseFundingMismatch(`API key lease ${hold.api_key_lease_id} is not active`);
    }
    const leaseRem = BigInt(String(kl.remaining_atoms));
    const klApiKeyId = String(kl.api_key_id).toLowerCase();
    const klAccountId = String(kl.billing_account_id).toLowerCase();
    if (
      !hold.api_key_id ||
      hold.api_key_id.toLowerCase() !== klApiKeyId ||
      (hold.billing_account_id && hold.billing_account_id.toLowerCase() !== klAccountId) ||
      keyReservedAtoms !== 0n ||
      hold.held_atoms > leaseRem
    ) {
      throw new LeaseFundingMismatch(`API key lease ${hold.api_key_lease_id} cannot back hold`);
    }
    lockedApiKeyLease = {
      id: hold.api_key_lease_id.toLowerCase(),
      apiKeyId: klApiKeyId,
      billingAccountId: klAccountId,
      remaining: leaseRem,
    };
  }

  if (detachWallet && hold.wallet_lease_id) {
    await lockLeaseAdvisoryTx(tx, "wallet", [hold.wallet_lease_id], nowait);
    const [wl] = await tx`
      SELECT id, wallet_id, currency, lot_allocations, remaining_atoms::text, spent_atoms::text, spent_lot_id, state
      FROM public.wallet_leases WHERE id = ${hold.wallet_lease_id}
      FOR UPDATE ${nowait ? tx`NOWAIT` : tx``}
    `;
    if (wl?.state !== "ACTIVE") {
      throw new LeaseFundingMismatch(`Wallet lease ${hold.wallet_lease_id} is not active`);
    }
    const leaseLots = (wl.lot_allocations ?? []) as LeaseLotAllocation[];
    const leaseRem = BigInt(wl.remaining_atoms);
    const spent = BigInt(wl.spent_atoms);
    const reservedByLot = walletLeaseReservations(leaseLots, leaseRem, spent, wl.spent_lot_id);
    if (
      wl.wallet_id !== hold.wallet_id ||
      hold.credit_atoms !== 0n ||
      hold.held_atoms > leaseRem ||
      !reservedByLot
    ) {
      throw new LeaseFundingMismatch(`Wallet lease ${hold.wallet_lease_id} cannot back hold`);
    }
    lockedWalletLease = {
      id: hold.wallet_lease_id,
      walletId: String(wl.wallet_id),
      currency: String(wl.currency),
      lots: leaseLots,
      remaining: leaseRem,
      reserved: leaseRem + spent,
      reservedByLot,
    };
  }

  if (detachSupplier && hold.supplier_lease_id) {
    await lockLeaseAdvisoryTx(tx, "supplier", [hold.supplier_lease_id], nowait);
    const [sl] = await tx`
      SELECT account_id, currency, cell, remaining_atoms::text, spent_atoms::text, state
      FROM public.supplier_leases WHERE id = ${hold.supplier_lease_id}
      FOR UPDATE ${nowait ? tx`NOWAIT` : tx``}
    `;
    if (!sl) {
      throw new LeaseFundingMismatch(`Supplier lease ${hold.supplier_lease_id} is not active`);
    }
    const reservation: SupplierLeaseReservation = {
      account_id: sl.account_id,
      currency: sl.currency,
      cell: Number(sl.cell),
      state: sl.state,
      remaining: BigInt(sl.remaining_atoms),
      spent: BigInt(sl.spent_atoms),
    };
    const claim = readSupplierLeaseClaim(reservation, hold.supplier_holds, hold.state);
    if (claim === null)
      throw new LeaseFundingMismatch(`Supplier lease ${hold.supplier_lease_id} cannot back hold`);
    lockedSupplierLease = {
      id: hold.supplier_lease_id,
      reservation,
      claim,
    };
  }

  if (lockedApiKeyLease) {
    const backed = await isApiKeyLeaseBacked(
      tx,
      lockedApiKeyLease.id,
      lockedApiKeyLease.apiKeyId,
      lockedApiKeyLease.billingAccountId,
      lockedApiKeyLease.remaining,
    );
    if (!backed) {
      throw new LeaseFundingMismatch(`API key lease ${lockedApiKeyLease.id} cannot back hold`);
    }
    detachedApiKeyLeaseId = lockedApiKeyLease.id;
    keyReservedAtoms = hold.held_atoms;
  }

  let walletUpdate:
    { lots: LeaseLotAllocation[]; remaining: bigint; earliest: number | null } | undefined;

  if (lockedWalletLease) {
    const backed = await isWalletLeaseBacked(
      tx,
      lockedWalletLease.id,
      lockedWalletLease.walletId,
      lockedWalletLease.remaining,
    );
    if (!backed) {
      throw new LeaseFundingMismatch(`Wallet lease ${lockedWalletLease.id} cannot back hold`);
    }
    const funding =
      options.walletFunding ??
      (await lockWalletLeaseFunding(
        tx,
        {
          walletId: lockedWalletLease.walletId,
          reserved: lockedWalletLease.reserved,
          reservedByLot: lockedWalletLease.reservedByLot,
        },
        nowait,
      ));
    if (!funding || funding.wallet.currency !== lockedWalletLease.currency) {
      throw new LeaseFundingMismatch(`Wallet lease ${lockedWalletLease.id} has unbacked lots`);
    }
    if (options.walletFunding) {
      const sharedReserves =
        options.walletFunding.sharedReserves !== undefined
          ? options.walletFunding.sharedReserves
          : (await readWalletReserves(tx, [lockedWalletLease.walletId])).get(
              lockedWalletLease.walletId,
            );
      if (
        !walletBacksSharedReservation(
          funding.wallet,
          lockedWalletLease.reserved,
          0n,
          lockedWalletLease.reservedByLot,
          funding.lotsById,
          sharedReserves,
        )
      ) {
        throw new LeaseFundingMismatch(`Wallet lease ${lockedWalletLease.id} has unbacked lots`);
      }
    }
    const leaseLots = lockedWalletLease.lots.map((lot) => ({
      ...lot,
      expires_at_ms: funding.lotsById.get(lot.lot_id)!.expires_at_ms,
    }));
    const { carved, remaining, taken } = carveFromLeaseLots(leaseLots, hold.held_atoms);
    walletUpdate = {
      lots: remaining,
      remaining: lockedWalletLease.remaining - taken,
      earliest: earliestExpiryOf(remaining),
    };
    lotAllocations = carved;
    detachedWalletLeaseId = lockedWalletLease.id;
  }

  if (lockedSupplierLease) {
    const { id, reservation, claim } = lockedSupplierLease;
    const backedSupplierLeases = await readBackedSupplierLeaseIds(tx, new Map([[id, reservation]]));
    if (!backedSupplierLeases.has(id)) {
      throw new LeaseFundingMismatch(`Supplier lease ${id} cannot back hold`);
    }
    const key = cellKey(reservation.account_id, reservation.currency, reservation.cell);
    if (options.backedSupplierCells) {
      if (!options.backedSupplierCells.has(key)) {
        throw new LeaseFundingMismatch(`Supplier lease ${id} has no funded cell`);
      }
    } else {
      const [funding] = await tx`
        SELECT reserved_atoms::text FROM public.supplier_cells
        WHERE account_id = ${reservation.account_id}::uuid AND currency = ${reservation.currency} AND cell = ${reservation.cell}
        FOR NO KEY UPDATE ${nowait ? tx`NOWAIT` : tx``}
      `;
      const required = (await readSupplierReserves(tx, [reservation])).get(key);
      if (!funding || !supplierCellBacked(BigInt(funding.reserved_atoms), required))
        throw new LeaseFundingMismatch(`Supplier lease ${id} has no funded cell`);
    }
    await tx`
      UPDATE public.supplier_leases SET remaining_atoms = ${(reservation.remaining - claim).toString()}::numeric,
        updated_at = now() WHERE id = ${id}
    `;
    detachedSupplierLeaseId = id;
    detachedSupplierAtoms = claim;
  }

  if (lockedApiKeyLease) {
    await tx`
      UPDATE public.api_key_leases
      SET remaining_atoms = ${(lockedApiKeyLease.remaining - hold.held_atoms).toString()}::numeric,
          updated_at = now()
      WHERE id = ${lockedApiKeyLease.id}::uuid
    `;
  }

  if (walletUpdate) {
    await tx`
      UPDATE public.wallet_leases SET lot_allocations = ${walletUpdate.lots}::jsonb,
        remaining_atoms = ${walletUpdate.remaining.toString()}::numeric,
        earliest_lot_expires_at = ${walletUpdate.earliest === null ? null : new Date(walletUpdate.earliest).toISOString()}::timestamptz,
        updated_at = now() WHERE id = ${detachedWalletLeaseId}
    `;
  }

  if (detachedApiKeyLeaseId || detachedWalletLeaseId || detachedSupplierLeaseId) {
    await tx`
      UPDATE public.billing_holds
      SET lot_allocations = CASE WHEN ${detachedWalletLeaseId !== null} THEN ${lotAllocations}::jsonb ELSE lot_allocations END,
          wallet_lease_id = CASE WHEN ${detachedWalletLeaseId !== null} THEN NULL ELSE wallet_lease_id END,
          supplier_lease_id = CASE WHEN ${detachedSupplierLeaseId !== null} THEN NULL ELSE supplier_lease_id END,
          key_reserved_atoms = CASE WHEN ${detachedApiKeyLeaseId !== null} THEN ${keyReservedAtoms.toString()}::numeric ELSE key_reserved_atoms END,
          api_key_lease_id = CASE WHEN ${detachedApiKeyLeaseId !== null} THEN NULL ELSE api_key_lease_id END
      WHERE request_id = ${hold.request_id}
    `;
  }

  return {
    lot_allocations: lotAllocations,
    key_reserved_atoms: keyReservedAtoms,
    detachedApiKeyLeaseId,
    detachedWalletLeaseId,
    detachedSupplierLeaseId,
    detachedSupplierAtoms,
  };
}

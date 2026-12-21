import { lockSupplierFunding } from "./supplier-coverage.ts";
import {
  allSupplierAttemptsKnown,
  manualSettlementAttempt,
  backedSupplierCells,
  decodeSupplierHolds,
  readSupplierAttemptFunding,
  readSupplierReserves,
  type StoredSupplierHoldEntry,
} from "./supplier-reservations.ts";
import { lockExactCells, type CellTarget } from "./supplier-cell-locks.ts";
import { readWalletReserves } from "./leases.ts";
import type { CommitTerminalInput, HoldLotAllocation } from "./types.ts";
import { type KeySpendRow, keySpendColumns, toKeySpendRow } from "./key-spend.ts";
import { hasApiKeyLeaseSchema } from "./key-leases.ts";
import {
  type WalletRow,
  toWalletRow,
  type LotRow,
  sortLots,
  cellKey,
  type SupplierCellRow,
  walletColumns,
  lockLots,
  timestampMs,
  parseAtoms,
  readWalletLotReservations,
  UUID_PATTERN,
} from "./funds.ts";
import type { SQL } from "bun";
import { lockLeaseAdvisoryTx } from "./lease-advisory.ts";
import { matchesSettlementAuthorization } from "./settlement-pricing.ts";

export type DirectSettlementEntry = {
  index: number;
  item: CommitTerminalInput;
  source?: "manual" | "receipt";
};
export type DetachedHold = {
  requestId: string;
  wlId: string | null;
  heldCust: bigint;
  slId: string | null;
  supAtoms: bigint;
  klId: string | null;
};

export async function hasBlockingReconciliationReceipt(
  tx: SQL,
  requestId: string,
  attempts: readonly StoredSupplierHoldEntry[],
  action: "SETTLE" | "RELEASE",
  applyingAuthorizedReceipt = false,
) {
  const closedWithoutExecution = attempts
    .filter(
      (attempt) =>
        attempt?.state === "RELEASED" &&
        typeof attempt.attempt_id === "string" &&
        UUID_PATTERN.test(attempt.attempt_id),
    )
    .map((attempt) => attempt.attempt_id);
  const settledForCustomerRelease =
    action === "RELEASE" &&
    attempts.every((attempt) => attempt?.state === "SETTLED" || attempt?.state === "RELEASED")
      ? attempts
          .filter(
            (attempt) =>
              attempt.state === "SETTLED" &&
              typeof attempt.attempt_id === "string" &&
              UUID_PATTERN.test(attempt.attempt_id),
          )
          .map((attempt) => attempt.attempt_id)
      : [];
  const [blocked] = await tx`SELECT 1 FROM public.billing_reconciliation_receipts
    WHERE request_id=${requestId} AND state<>'DISMISSED'
      AND NOT (state='PENDING' AND ${applyingAuthorizedReceipt})
      AND NOT (state='APPLIED' AND verdict='NOT_EXECUTED'
        AND attempt_id=ANY(${closedWithoutExecution}::uuid[]))
      AND NOT (state='APPLIED' AND verdict='FINAL'
        AND result IS NOT DISTINCT FROM 'supplier_settled'
        AND (${action}='SETTLE' OR attempt_id=ANY(${settledForCustomerRelease}::uuid[])))
    LIMIT 1`;
  return blocked !== undefined;
}

async function recoverSupplierSettlement(
  tx: SQL,
  item: CommitTerminalInput,
  attempt: StoredSupplierHoldEntry,
): Promise<{ atoms: string; journalId: string | null } | undefined> {
  if (attempt.resolution?.action !== "SETTLE") return;
  const atoms = attempt.resolution.supplier_cost_atoms;
  const cost = parseAtoms(atoms);
  if (
    cost === null ||
    (item.supplier_cost_atoms_override !== undefined &&
      parseAtoms(item.supplier_cost_atoms_override) !== cost)
  )
    return;
  if (cost === 0n) return { atoms, journalId: null };
  const [entry] = await tx<{ journal_id: string }[]>`
    SELECT journal_id FROM public.ledger_entries
    WHERE request_id=${item.request_id} AND side='SUPPLIER' AND ordinal=0
      AND entity_id=${attempt.account_id} AND currency=${attempt.currency}
      AND reference=${"supplier_attempt_resolution:" + attempt.attempt_id}
      AND atoms=${(-cost).toString()}::numeric
  `;
  if (entry) return { atoms, journalId: entry.journal_id };
}

export async function loadDirectSettlementState({
  tx,
  db,
  entries,
  lockAccounts,
}: {
  tx: SQL;
  db?: SQL;
  entries: readonly DirectSettlementEntry[];
  lockAccounts: boolean;
}) {
  const keyLeaseSchema = await hasApiKeyLeaseSchema(tx, db);
  const requestIds = [...new Set(entries.map(({ item }) => item.request_id))].sort();
  const holdRows = await tx`
        SELECT request_id, delivery_review, billing_account_id, wallet_id, api_key_id, enterprise_member_id, key_reserved_atoms::text,
          pricing_override_id, discount_numerator::text, discount_denominator::text,
          operation, model, held_atoms::text, credit_atoms::text,
          lot_allocations, supplier_holds::text, wallet_lease_id, supplier_lease_id, ${keyLeaseSchema ? tx`api_key_lease_id,` : tx``} state, created_at
        FROM public.billing_holds
        WHERE request_id = ANY(${requestIds}::uuid[])
        ORDER BY request_id
        FOR NO KEY UPDATE
      `;
  const holdsByReq = new Map<
    string,
    {
      request_id: string;
      billing_account_id: string;
      wallet_id: string;
      api_key_id: string | null;
      enterprise_member_id: string | null;
      key_reserved_atoms: bigint;
      pricing_override_id: string | null;
      discount_numerator: string | null;
      discount_denominator: string | null;
      operation: string;
      model: string;
      held_atoms: bigint;
      credit_atoms: bigint;
      lot_allocations: HoldLotAllocation[];
      supplier_holds: StoredSupplierHoldEntry[];
      wallet_lease_id: string | null;
      supplier_lease_id: string | null;
      api_key_lease_id: string | null;
      state: string;
      created_at_ms: number;
      pendingDeliveryReview: boolean;
    }
  >();
  for (const r of holdRows) {
    holdsByReq.set(String(r.request_id), {
      request_id: String(r.request_id),
      billing_account_id: String(r.billing_account_id),
      wallet_id: String(r.wallet_id),
      api_key_id: r.api_key_id ? String(r.api_key_id) : null,
      enterprise_member_id: r.enterprise_member_id ? String(r.enterprise_member_id) : null,
      key_reserved_atoms: BigInt(String(r.key_reserved_atoms ?? "0")),
      pricing_override_id: r.pricing_override_id ? String(r.pricing_override_id) : null,
      discount_numerator: r.discount_numerator ? String(r.discount_numerator) : null,
      discount_denominator: r.discount_denominator ? String(r.discount_denominator) : null,
      operation: String(r.operation),
      model: String(r.model),
      held_atoms: BigInt(String(r.held_atoms)),
      credit_atoms: BigInt(String(r.credit_atoms)),
      lot_allocations: (r.lot_allocations ?? []) as HoldLotAllocation[],
      supplier_holds: decodeSupplierHolds(r.supplier_holds),
      wallet_lease_id: r.wallet_lease_id ? String(r.wallet_lease_id) : null,
      supplier_lease_id: r.supplier_lease_id ? String(r.supplier_lease_id) : null,
      api_key_lease_id: r.api_key_lease_id ? String(r.api_key_lease_id) : null,
      state: String(r.state),
      created_at_ms: timestampMs(r.created_at),
      pendingDeliveryReview: Boolean(r.delivery_review),
    });
  }

  const mayHaveExistingCharge =
    holdsByReq.size < requestIds.length || [...holdsByReq.values()].some((h) => h.state !== "HELD");
  const existingChargesRaw = mayHaveExistingCharge
    ? await tx`
        SELECT id, request_id, selected_attempt_id, channel_id, supplier_currency, outcome, customer_atoms::text, funded_atoms::text, debt_atoms::text, supplier_cost_atoms::text
        FROM public.billing_charges
        WHERE request_id = ANY(${requestIds}::uuid[])
      `
    : [];
  const existingCharges = new Map<
    string,
    {
      id: string;
      selected_attempt_id: string;
      channel_id: string;
      supplier_currency: string;
      outcome: "SETTLED" | "RELEASED" | "DEBT" | "MODERATION_BLOCKED" | "UNKNOWN_RESOLVED";
      customer_atoms: string;
      funded_atoms: string;
      debt_atoms: string;
      supplier_cost_atoms: string;
    }
  >();
  for (const r of existingChargesRaw) {
    existingCharges.set(String(r.request_id), {
      id: String(r.id),
      selected_attempt_id: String(r.selected_attempt_id),
      channel_id: String(r.channel_id),
      supplier_currency: String(r.supplier_currency),
      outcome: r.outcome as
        "SETTLED" | "RELEASED" | "DEBT" | "MODERATION_BLOCKED" | "UNKNOWN_RESOLVED",
      customer_atoms: String(r.customer_atoms),
      funded_atoms: String(r.funded_atoms),
      debt_atoms: String(r.debt_atoms),
      supplier_cost_atoms: String(r.supplier_cost_atoms),
    });
  }

  const selectedAttempts = new Map<
    DirectSettlementEntry,
    {
      attempt: StoredSupplierHoldEntry;
      settled?: Awaited<ReturnType<typeof recoverSupplierSettlement>>;
    }
  >();
  const reconciliationConflicts = new Set<DirectSettlementEntry>();
  const approvedRequests = new Set<string>();
  for (const entry of entries) {
    const { item, source } = entry;
    const hold = holdsByReq.get(item.request_id);
    if (hold?.state !== "HELD" && hold?.state !== "UNKNOWN") continue;
    if (hold.pendingDeliveryReview && source !== "manual") {
      if (source || !item.diagnostics) continue;
      const [live] =
        await tx`SELECT 1 FROM public.billing_holds h JOIN public.inference_request_logs l USING(request_id)
        WHERE h.request_id=${hold.request_id} AND h.reconciliation_reason='hold_expired'
          AND h.delivery_review='{"reason":"UNCONFIRMED"}'::jsonb AND l.status IS NULL`;
      if (!live) continue;
    }
    if (!allSupplierAttemptsKnown(hold.supplier_holds)) continue;
    const attempt =
      source === "manual"
        ? manualSettlementAttempt(hold.supplier_holds)
        : hold.supplier_holds.at(-1);
    if (
      !attempt ||
      attempt.attempt_id !== item.selected_attempt_id ||
      attempt.channel_id !== item.channel_id ||
      attempt.currency !== item.supplier_currency ||
      (!source &&
        !matchesSettlementAuthorization(item, attempt, hold.billing_account_id, hold.api_key_id)) ||
      (attempt.state !== "HELD" && attempt.state !== "UNKNOWN" && attempt.state !== "SETTLED")
    )
      continue;
    if (hold.state === "UNKNOWN") {
      if (
        await hasBlockingReconciliationReceipt(
          tx,
          hold.request_id,
          hold.supplier_holds,
          "SETTLE",
          source === "receipt",
        )
      ) {
        reconciliationConflicts.add(entry);
        continue;
      }
      if (attempt.state === "SETTLED") {
        const settled = await recoverSupplierSettlement(tx, item, attempt);
        if (!settled) continue;
        selectedAttempts.set(entry, { attempt, settled });
      } else {
        selectedAttempts.set(entry, { attempt });
      }
    } else {
      if (attempt.state !== "HELD") continue;
      selectedAttempts.set(entry, { attempt });
    }
    approvedRequests.add(item.request_id);
  }

  const approvedHolds = [...holdsByReq.values()].filter((h) => approvedRequests.has(h.request_id));
  const walletReservations = new Map<string, ReadonlyMap<string, bigint>>();
  const zeroLotIds = new Set<string>();
  function recordZeroLots(reservations: ReadonlyMap<string, bigint>) {
    for (const [id, amount] of reservations) {
      if (amount === 0n) zeroLotIds.add(id);
    }
  }
  for (const hold of approvedHolds) {
    if (hold.wallet_lease_id !== null) continue;
    const reservations = readWalletLotReservations(
      hold.lot_allocations,
      hold.held_atoms - hold.credit_atoms,
    );
    if (!reservations) continue;
    walletReservations.set(hold.request_id, reservations);
    recordZeroLots(reservations);
  }
  const keyIdsWithTracking = [
    ...new Set(
      approvedHolds
        .filter(
          (h) =>
            h.api_key_id !== null && (h.key_reserved_atoms > 0n || h.api_key_lease_id !== null),
        )
        .map((h) => h.api_key_id!),
    ),
  ].sort();
  const keySpendsById = new Map<string, KeySpendRow>();
  if (keyIdsWithTracking.length > 0) {
    const lockedKeys = await tx`
      SELECT ${keySpendColumns(tx)}
      FROM public.api_keys
      WHERE id = ANY(${keyIdsWithTracking}::uuid[])
      ORDER BY id
      FOR NO KEY UPDATE
    `;
    for (const r of lockedKeys) {
      const row = toKeySpendRow(r);
      keySpendsById.set(row.id, row);
    }
  }

  const walletIds = [...new Set(approvedHolds.map((h) => h.wallet_id))].sort();
  const holdsNeedingDetach = approvedHolds.filter(
    (h) =>
      h.wallet_lease_id !== null || h.supplier_lease_id !== null || h.api_key_lease_id !== null,
  );
  const klIds = [
    ...new Set(
      holdsNeedingDetach.map((h) => h.api_key_lease_id).filter((x): x is string => x !== null),
    ),
  ].sort();
  const wlIds = [
    ...new Set(
      holdsNeedingDetach.map((h) => h.wallet_lease_id).filter((x): x is string => x !== null),
    ),
  ].sort();
  const slIds = [
    ...new Set(
      holdsNeedingDetach.map((h) => h.supplier_lease_id).filter((x): x is string => x !== null),
    ),
  ].sort();
  if (klIds.length > 0) {
    await lockLeaseAdvisoryTx(tx, "api_key", klIds);
    await tx`SELECT id FROM public.api_key_leases WHERE id = ANY(${klIds}::uuid[]) ORDER BY id FOR UPDATE`;
  }
  if (wlIds.length > 0 || walletIds.length > 0) {
    const activeWlRows =
      walletIds.length > 0
        ? await tx<{ id: string }[]>`
            SELECT id::text AS id
            FROM public.wallet_leases
            WHERE wallet_id = ANY(${walletIds}::uuid[]) AND state = 'ACTIVE'
          `
        : [];
    const targetWlIds = [...new Set([...wlIds, ...activeWlRows.map((r) => r.id)])].sort();
    if (targetWlIds.length > 0) {
      await lockLeaseAdvisoryTx(tx, "wallet", targetWlIds);
      const lockedLeases = await tx<
        {
          lot_allocations: HoldLotAllocation[] | null;
          remaining_atoms: string;
          spent_lot_id: string | null;
        }[]
      >`
        SELECT CASE WHEN id = ANY(${wlIds}::uuid[]) THEN lot_allocations END AS lot_allocations,
          remaining_atoms::text,
          CASE WHEN id = ANY(${wlIds}::uuid[]) THEN spent_lot_id::text END AS spent_lot_id
        FROM public.wallet_leases
        WHERE id = ANY(${targetWlIds}::uuid[])
        ORDER BY id
        FOR ${wlIds.length > 0 ? tx`UPDATE` : tx`NO KEY UPDATE`}
      `;
      for (const lease of lockedLeases) {
        if (!lease.lot_allocations) continue;
        const reservations = readWalletLotReservations(
          lease.lot_allocations,
          BigInt(lease.remaining_atoms),
        );
        if (reservations) recordZeroLots(reservations);
        if (lease.spent_lot_id) zeroLotIds.add(lease.spent_lot_id);
      }
    }
  }
  if (slIds.length > 0) {
    await lockLeaseAdvisoryTx(tx, "supplier", slIds);
    await tx`SELECT id FROM public.supplier_leases WHERE id = ANY(${slIds}::uuid[]) ORDER BY id FOR UPDATE`;
  }

  const lockedWallets = walletIds.length
    ? await tx`
            SELECT ${walletColumns(tx)}
            FROM public.wallets
            WHERE id = ANY(${walletIds}::uuid[])
            ORDER BY id
            FOR NO KEY UPDATE
          `
    : [];
  const walletsById = new Map<string, WalletRow>();
  for (const r of lockedWallets) {
    const w = toWalletRow(r);
    walletsById.set(w.id, w);
  }

  const lockedLots = walletIds.length
    ? await lockLots(
        tx,
        tx`wallet_id = ANY(${walletIds}::uuid[]) AND (available_atoms > 0 OR reserved_atoms > 0
          ${zeroLotIds.size > 0 ? tx`OR id = ANY(${[...zeroLotIds]}::uuid[])` : tx``})`,
      )
    : [];
  const lotsById = new Map<string, LotRow>();
  const lotsByWallet = new Map<string, LotRow[]>();
  for (const l of lockedLots) {
    lotsById.set(l.id, l);
    const list = lotsByWallet.get(l.wallet_id);
    if (list) list.push(l);
    else lotsByWallet.set(l.wallet_id, [l]);
  }
  for (const [wid, arr] of lotsByWallet) {
    const w = walletsById.get(wid)!;
    lotsByWallet.set(wid, sortLots(arr, w.policy));
  }

  const walletReserves = await readWalletReserves(tx, walletIds);
  const neededCellMap = new Map<string, CellTarget>();
  for (const h of approvedHolds) {
    for (const s of h.supplier_holds) {
      if (s.state !== "HELD" && s.state !== "UNKNOWN") continue;
      const target = readSupplierAttemptFunding(s);
      if (target)
        neededCellMap.set(cellKey(target.account_id, target.currency, target.cell), target);
    }
  }
  const neededCells = [...neededCellMap.values()];
  if (lockAccounts && neededCells.length) {
    await tx`
      SELECT id FROM public.upstream_accounts
      WHERE id = ANY(${neededCells.map((cell) => cell.account_id)}::uuid[])
      ORDER BY id
      FOR NO KEY UPDATE
    `;
  }
  const funding =
    lockAccounts && neededCells.length
      ? await lockSupplierFunding(tx, neededCells)
      : {
          roots: [],
          cells: await lockExactCells(
            tx,
            neededCells,
            entries.some((entry) => entry.source) ? "wait" : "skip",
          ),
        };
  const cellsByKey = new Map<string, SupplierCellRow>(
    funding.cells.map((cell) => [cellKey(cell.account_id, cell.currency, cell.cell), cell]),
  );

  return {
    keyLeaseSchema,
    holdsByReq,
    selectedAttempts,
    reconciliationConflicts,
    existingCharges,
    keySpendsById,
    walletsById,
    walletReservations,
    walletReserves,
    lotsById,
    lotsByWallet,
    cellsByKey,
    backedCells: backedSupplierCells(
      funding.cells,
      await readSupplierReserves(
        tx,
        neededCells.filter((cell) =>
          cellsByKey.has(cellKey(cell.account_id, cell.currency, cell.cell)),
        ),
      ),
    ),
    supplierRoots: funding.roots,
  };
}

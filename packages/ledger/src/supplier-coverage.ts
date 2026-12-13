import type { SQL } from "bun";
import { lockAvailableCells, type CellTarget } from "./supplier-cell-locks.ts";
import { MAX_ATOMS, toCellRow, type SupplierCellRow, type SupplierFundingScope } from "./funds.ts";
import type { SupplierFundingObservation } from "./supplier-funds-types.ts";

type SupplierRoot = SupplierFundingScope & { balance_atoms: string; revision: string };

export async function lockSupplierRoots(tx: SQL, pairs: readonly SupplierFundingScope[]) {
  const accountIds = pairs.map((pair) => pair.account_id);
  const currencies = pairs.map((pair) => pair.currency);
  return tx<SupplierRoot[]>`
    SELECT r.account_id, r.currency, r.balance_atoms::text, r.revision::text
    FROM public.supplier_root_balances r
    JOIN (SELECT DISTINCT * FROM unnest(${accountIds}::uuid[], ${currencies}::text[]))
      AS k(account_id, currency) USING (account_id, currency)
    ORDER BY r.account_id, r.currency FOR NO KEY UPDATE OF r
  `;
}

export async function lockSupplierFunding(
  tx: SQL,
  pairs: readonly SupplierFundingScope[],
  mode: "wait" | "defer" = "wait",
): Promise<{ roots: SupplierRoot[]; cells: SupplierCellRow[] }> {
  const roots = await lockSupplierRoots(tx, pairs);
  const accountIds = pairs.map((pair) => pair.account_id);
  const currencies = pairs.map((pair) => pair.currency);
  const scope = tx`FROM public.supplier_cells c
    JOIN (SELECT DISTINCT * FROM unnest(${accountIds}::uuid[], ${currencies}::text[]))
      AS k(account_id, currency) USING (account_id, currency)
    ORDER BY c.account_id, c.currency, c.cell`;
  if (mode === "defer") {
    const targets = await tx<CellTarget[]>`SELECT c.account_id,c.currency,c.cell ${scope}`;
    return { roots, cells: await lockAvailableCells(tx, targets) };
  }
  const rows = await tx`
    SELECT c.account_id, c.currency, c.cell, c.balance_atoms::text, c.reserved_atoms::text,
      c.spent_atoms::text, c.revision::text
    ${scope} FOR NO KEY UPDATE OF c
  `;
  return { roots, cells: rows.map((row: Record<string, unknown>) => toCellRow(row)) };
}

function moveBalance(cell: SupplierCellRow, delta: bigint) {
  cell.balance_atoms += delta;
  cell.revision += 1n;
  cell.dirty = true;
}

export function pickFundedSupplierCell(
  cells: readonly SupplierCellRow[],
  atoms: bigint,
  preferred: number,
) {
  for (let offset = 0; offset < cells.length; offset++) {
    const cell = cells[(preferred + offset) % cells.length]!;
    if (cell.balance_atoms - cell.reserved_atoms >= atoms) return cell;
  }
  return undefined;
}

export async function gatherSupplierCell(
  tx: SQL,
  cells: readonly SupplierCellRow[],
  root: SupplierRoot | undefined,
  atoms: bigint,
  preferred: number,
) {
  const rootBalance = BigInt(root?.balance_atoms ?? "0");
  let available = rootBalance;
  let target: SupplierCellRow | undefined;
  for (let offset = 0; offset < cells.length; offset++) {
    const cell = cells[(preferred + offset) % cells.length]!;
    const free = cell.balance_atoms - cell.reserved_atoms;
    available += free;
    if (cell.reserved_atoms + atoms > MAX_ATOMS) continue;
    if (!target || free > target.balance_atoms - target.reserved_atoms) target = cell;
  }
  if (available < atoms || !target) return undefined;

  const deficit = atoms - (target.balance_atoms - target.reserved_atoms);
  if (deficit <= 0n) return target;

  let remaining = deficit;
  for (const donor of cells) {
    if (remaining === 0n) break;
    if (donor === target) continue;
    const free = donor.balance_atoms - donor.reserved_atoms;
    if (free <= 0n) continue;
    const take = free < remaining ? free : remaining;
    moveBalance(donor, -take);
    remaining -= take;
  }
  if (remaining > 0n) {
    if (!root || remaining > rootBalance)
      throw new Error("Supplier funding cannot cover reservation");
    root.balance_atoms = (rootBalance - remaining).toString();
    root.revision = (BigInt(root.revision) + 1n).toString();
    await tx`UPDATE public.supplier_root_balances
      SET balance_atoms = ${root.balance_atoms}::numeric, revision = revision + 1
      WHERE account_id = ${root.account_id}::uuid AND currency = ${root.currency}`;
  }
  moveBalance(target, deficit);
  return target;
}

export function supplierFundingShortfall(
  cells: readonly SupplierCellRow[],
  root: SupplierRoot | undefined,
  rejected: bigint,
  effectiveOutputBound: number | undefined,
): SupplierFundingObservation {
  let room = 0n;
  const total = cells.reduce(
    (free, cell) => {
      const capacity = MAX_ATOMS - cell.reserved_atoms;
      if (capacity > room) room = capacity;
      return free + cell.balance_atoms - cell.reserved_atoms;
    },
    BigInt(root?.balance_atoms ?? "0"),
  );
  return {
    revision: root?.revision ?? "0",
    rejected_atoms: rejected.toString(),
    available_atoms: (total <= 0n ? 0n : total < room ? total : room).toString(),
    ...(effectiveOutputBound !== undefined && { customer_clamped: true }),
  };
}

export function coverSupplierCells(cells: SupplierCellRow[], rootBalance: bigint) {
  const free = cells.reduce(
    (total, cell) => total + cell.balance_atoms - cell.reserved_atoms,
    rootBalance,
  );
  if (free < 0n) return { covered: false, rootBalance };

  let remainingRoot = rootBalance > 0n ? rootBalance : 0n;
  let donorIndex = 0;
  function takeFromCells(amount: bigint) {
    let remaining = amount;
    while (remaining > 0n) {
      const donor = cells[donorIndex];
      if (!donor) throw new Error("Supplier funding coverage cannot be restored");
      const available = donor.balance_atoms - donor.reserved_atoms;
      if (available <= 0n) {
        donorIndex += 1;
        continue;
      }
      const take = available < remaining ? available : remaining;
      moveBalance(donor, -take);
      remaining -= take;
    }
  }
  if (rootBalance < 0n) takeFromCells(-rootBalance);
  for (const cell of cells) {
    const deficit = cell.reserved_atoms - cell.balance_atoms;
    if (deficit <= 0n) continue;
    const fromRoot = deficit < remainingRoot ? deficit : remainingRoot;
    remainingRoot -= fromRoot;
    takeFromCells(deficit - fromRoot);
    moveBalance(cell, deficit);
  }
  return { covered: true, rootBalance: remainingRoot };
}

export async function restoreSupplierCoverage(
  tx: SQL,
  roots: readonly SupplierRoot[],
  cells: Iterable<SupplierCellRow>,
) {
  const byCurrency = new Map<string, SupplierCellRow[]>();
  for (const cell of cells) {
    const key = `${cell.account_id}:${cell.currency}`;
    const group = byCurrency.get(key);
    if (group) group.push(cell);
    else byCurrency.set(key, [cell]);
  }
  const blocked: SupplierFundingScope[] = [];
  for (const group of byCurrency.values()) {
    if (!group.some((cell) => cell.balance_atoms < cell.reserved_atoms)) continue;
    const { account_id: accountId, currency } = group[0]!;
    const root = roots.find((row) => row.account_id === accountId && row.currency === currency);
    const rootBalance = BigInt(root?.balance_atoms ?? "0");
    const covered = coverSupplierCells(group, rootBalance);
    if (!covered.covered) blocked.push({ account_id: accountId, currency });
    if (covered.rootBalance !== rootBalance) {
      await tx`UPDATE public.supplier_root_balances
        SET balance_atoms = ${covered.rootBalance.toString()}::numeric, revision = revision + 1
        WHERE account_id = ${accountId}::uuid AND currency = ${currency}`;
    }
  }
  return blocked;
}

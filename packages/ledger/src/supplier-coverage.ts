import type { SQL } from "bun";
import { toCellRow, type SupplierCellRow, type SupplierFundingScope } from "./funds.ts";

type SupplierRoot = SupplierFundingScope & { balance_atoms: string };

export async function lockSupplierFunding(
  tx: SQL,
  pairs: readonly SupplierFundingScope[],
): Promise<{ roots: SupplierRoot[]; cells: SupplierCellRow[] }> {
  const accountIds = pairs.map((pair) => pair.account_id);
  const currencies = pairs.map((pair) => pair.currency);
  const roots = await tx<SupplierRoot[]>`
    SELECT r.account_id, r.currency, r.balance_atoms::text
    FROM public.supplier_root_balances r
    JOIN (SELECT DISTINCT * FROM unnest(${accountIds}::uuid[], ${currencies}::text[]))
      AS k(account_id, currency) USING (account_id, currency)
    ORDER BY r.account_id, r.currency FOR NO KEY UPDATE OF r
  `;
  const rows = await tx`
    SELECT c.account_id, c.currency, c.cell, c.balance_atoms::text, c.reserved_atoms::text,
      c.spent_atoms::text, c.revision::text
    FROM public.supplier_cells c
    JOIN (SELECT DISTINCT * FROM unnest(${accountIds}::uuid[], ${currencies}::text[]))
      AS k(account_id, currency) USING (account_id, currency)
    ORDER BY c.account_id, c.currency, c.cell FOR NO KEY UPDATE OF c
  `;
  return { roots, cells: rows.map((row: Record<string, unknown>) => toCellRow(row)) };
}

function moveBalance(cell: SupplierCellRow, delta: bigint) {
  cell.balance_atoms += delta;
  cell.revision += 1n;
  cell.dirty = true;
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

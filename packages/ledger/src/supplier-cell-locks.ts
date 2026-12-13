import type { SQL } from "bun";
import {
  postgresState,
  isTransientPgConcurrencyError,
  cellKey,
  toCellRow,
  type SupplierCellRow,
} from "./funds.ts";

export type CellTarget = {
  account_id: string;
  currency: string;
  cell: number;
};

function dedupeSortedCells(targets: CellTarget[]): CellTarget[] {
  const seen = new Set<string>();
  const out: CellTarget[] = [];
  for (const t of targets) {
    const k = cellKey(t.account_id, t.currency, t.cell);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  out.sort(
    (a, b) =>
      a.account_id.localeCompare(b.account_id) ||
      a.currency.localeCompare(b.currency) ||
      a.cell - b.cell,
  );
  return out;
}

export async function lockExactCells(
  tx: SQL,
  targets: CellTarget[],
  mode: "wait" | "skip" = "wait",
): Promise<SupplierCellRow[]> {
  if (targets.length === 0) return [];
  const sorted = dedupeSortedCells(targets);
  return lockSortedCells(tx, sorted, mode);
}

export function cellProbeDelay(attempt: number) {
  return attempt < 34 ? Math.min(32, 2 ** (attempt + 1)) : 0;
}

export async function waitForCell(db: SQL, target: CellTarget) {
  try {
    return await db.begin(async (tx) => {
      await tx`SET LOCAL lock_timeout='40ms'`;
      return (await lockExactCells(tx, [target])).length
        ? ("available" as const)
        : ("missing" as const);
    });
  } catch (error) {
    if (isTransientPgConcurrencyError(error) || postgresState(error) === "57014")
      return "busy" as const;
    throw error;
  }
}

export class SupplierCellBlocked extends Error {
  constructor(readonly target: CellTarget) {
    super("Supplier cell unavailable");
  }
}

export async function lockAvailableCells(tx: SQL, targets: CellTarget[]) {
  const sorted = dedupeSortedCells(targets);
  if (!sorted.length) return [];
  const rows = await lockSortedCells(tx, sorted, "skip");
  if (rows.length !== sorted.length) {
    const keys = new Set(rows.map((row) => cellKey(row.account_id, row.currency, row.cell)));
    const blocked = sorted.find((t) => !keys.has(cellKey(t.account_id, t.currency, t.cell)));
    if (blocked) throw new SupplierCellBlocked(blocked);
  }
  return rows;
}

export async function retryOutsideCustomerLocks<T>(
  db: SQL,
  run: () => Promise<T>,
  deadline: number,
  signal?: AbortSignal,
): Promise<T> {
  for (;;) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof SupplierCellBlocked)) throw error;
      for (let probe = 0; ; probe++) {
        if (signal?.aborted || performance.now() >= deadline) throw error;
        const delay = cellProbeDelay(probe);
        if (delay) {
          if ((await lockExactCells(db, [error.target], "skip")).length) {
            if (signal?.aborted || performance.now() >= deadline) throw error;
            break;
          }
          await Bun.sleep(Math.max(0, Math.min(delay, deadline - performance.now())));
          continue;
        }
        const state = await waitForCell(db, error.target);
        if (state === "missing" || signal?.aborted || performance.now() >= deadline) throw error;
        if (state === "available") break;
      }
    }
  }
}

export async function tryLockAllCells(tx: SQL, targets: CellTarget[]) {
  if (!targets.length) return true;
  const sorted = dedupeSortedCells(targets);
  return (await lockSortedCells(tx, sorted, "skip")).length === sorted.length;
}

async function lockSortedCells(
  tx: SQL,
  sorted: CellTarget[],
  mode: "skip" | "wait",
): Promise<SupplierCellRow[]> {
  const rows = await tx`
    SELECT c.account_id, c.currency, c.cell, c.balance_atoms::text, c.reserved_atoms::text, c.spent_atoms::text, c.revision::text
    FROM public.supplier_cells c
    JOIN unnest(
      ${sorted.map((t) => t.account_id)}::uuid[],
      ${sorted.map((t) => t.currency)}::text[],
      ${sorted.map((t) => t.cell)}::smallint[]
    ) AS u(account_id, currency, cell)
      ON c.account_id = u.account_id AND c.currency = u.currency AND c.cell = u.cell
    ORDER BY c.account_id, c.currency, c.cell
    FOR NO KEY UPDATE OF c ${mode === "skip" ? tx`SKIP LOCKED` : tx``}
  `;
  return rows.map((r: Record<string, unknown>) => toCellRow(r));
}

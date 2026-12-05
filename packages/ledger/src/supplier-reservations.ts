import type { SQL } from "bun";
import { CELL_COUNT, cellKey, parseAtoms, type SupplierCellRow } from "./funds.ts";
import type { CellTarget } from "./supplier-cell-locks.ts";
import type { SupplierHoldEntry } from "./types.ts";

export type SupplierLeaseReservation = CellTarget & {
  state: string;
  remaining: bigint;
  spent: bigint;
};

export type StoredSupplierHoldEntry = Omit<SupplierHoldEntry, "cell"> & { cell: unknown };

const parseJsonWithSource = JSON.parse as (
  source: string,
  reviver: (key: string, value: unknown, context?: { source?: string }) => unknown,
) => StoredSupplierHoldEntry[];

const rawJson = (JSON as JSON & { rawJSON: (source: string) => unknown }).rawJSON;

export function readStoredSupplierCell(source: string | null): number | null {
  if (source === null) return null;
  const integer = /^(?:"(0|[1-9][0-9]*)"|(0|[1-9][0-9]*)(?:\.0+)?)$/.exec(source);
  if (!integer) return null;
  const cell = Number(integer[1] ?? integer[2]);
  return cell < CELL_COUNT ? cell : null;
}

export function decodeSupplierHolds(source: string): StoredSupplierHoldEntry[] {
  return parseJsonWithSource(source, (key, value, context) => {
    if (key !== "cell" || typeof value !== "number") return value;
    const exact = context?.source;
    if (exact === undefined) throw new TypeError("Supplier cell JSON number source is missing");
    return readStoredSupplierCell(exact) ?? rawJson(exact);
  });
}

export function readSupplierAttemptFunding(
  attempt: StoredSupplierHoldEntry | undefined,
): (CellTarget & { atoms: bigint }) | null {
  if (
    !attempt ||
    typeof attempt.account_id !== "string" ||
    typeof attempt.currency !== "string" ||
    (typeof attempt.cell !== "number" && typeof attempt.cell !== "string") ||
    typeof attempt.held_atoms !== "string"
  )
    return null;
  const accountId = attempt.account_id.toLowerCase();
  const cell = Number(attempt.cell);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(accountId) ||
    !/^[A-Z]{3,8}$/.test(attempt.currency) ||
    !Number.isInteger(cell) ||
    cell < 0 ||
    cell >= CELL_COUNT ||
    String(cell) !== String(attempt.cell)
  ) {
    return null;
  }
  const atoms = parseAtoms(attempt.held_atoms);
  return atoms === null ? null : { account_id: accountId, currency: attempt.currency, cell, atoms };
}

function isSupplierAttemptState(state: unknown): boolean {
  return state === "HELD" || state === "UNKNOWN" || state === "SETTLED" || state === "RELEASED";
}

export function allSupplierAttemptsKnown(
  attempts: readonly (StoredSupplierHoldEntry | null | undefined)[],
): boolean {
  return attempts.every((attempt) => isSupplierAttemptState(attempt?.state));
}

export function readSupplierLeaseClaim(
  lease: SupplierLeaseReservation | undefined,
  attempts: readonly StoredSupplierHoldEntry[],
  holdState?: string,
): bigint | null {
  if (lease?.state !== "ACTIVE") return null;
  let claim = 0n;
  let live = 0;
  let activeHeld = 0;
  for (const attempt of attempts) {
    if (attempt?.state === "SETTLED" || attempt?.state === "RELEASED") continue;
    if (!isSupplierAttemptState(attempt?.state)) return null;
    const funding = readSupplierAttemptFunding(attempt);
    if (
      !funding ||
      funding.account_id !== lease.account_id ||
      funding.currency !== lease.currency ||
      funding.cell !== lease.cell
    ) {
      return null;
    }
    live++;
    if (attempt.state === "HELD") activeHeld++;
    claim += funding.atoms;
  }
  if (live === 0 || (holdState === "HELD" && activeHeld === 0)) return null;
  return claim <= lease.remaining ? claim : null;
}

export async function readBackedSupplierLeaseIds(
  tx: SQL,
  leases: ReadonlyMap<string, SupplierLeaseReservation>,
): Promise<Set<string>> {
  const remainingById = new Map<string, bigint>();
  for (const [id, lease] of leases) {
    if (lease.state === "ACTIVE") remainingById.set(id, lease.remaining);
  }
  if (remainingById.size === 0) return new Set();

  const holds = await tx<{ supplier_lease_id: string; state: string; supplier_holds: string }[]>`
    SELECT supplier_lease_id, state, supplier_holds::text FROM public.billing_holds
    WHERE supplier_lease_id = ANY(${[...remainingById.keys()]}::uuid[])
      AND state IN ('HELD', 'UNKNOWN')
  `;
  for (const hold of holds) {
    const id = hold.supplier_lease_id;
    const available = remainingById.get(id);
    if (available === undefined) continue;
    const claim = readSupplierLeaseClaim(
      leases.get(id),
      decodeSupplierHolds(hold.supplier_holds),
      hold.state,
    );
    if (claim === null || claim > available) {
      remainingById.delete(id);
    } else {
      remainingById.set(id, available - claim);
    }
  }
  return new Set(remainingById.keys());
}

export async function readSupplierReserves(
  tx: SQL,
  scopes: readonly CellTarget[],
): Promise<Map<string, bigint | null>> {
  if (scopes.length === 0) return new Map();
  const scopeValues = tx`lower(jsonb_path_query_array(h.supplier_holds,
    '$[*] ? (@.state == "HELD" || @.state == "UNKNOWN").keyvalue() ? (@.key == "account_id" || @.key == "currency" || @.key == "cell").value')::text)::jsonb`;
  const rows = await tx<(CellTarget & { reserved_atoms: string | null })[]>`
    SELECT s.account_id, s.currency, s.cell, (leases.atoms + direct.atoms)::text AS reserved_atoms
    FROM (SELECT DISTINCT * FROM unnest(${scopes.map((s) => s.account_id)}::uuid[],
      ${scopes.map((s) => s.currency)}::text[], ${scopes.map((s) => s.cell)}::smallint[])
      AS targets(account_id, currency, cell)) s
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(l.remaining_atoms + l.spent_atoms), 0) AS atoms
      FROM public.supplier_leases l
      WHERE l.account_id = s.account_id AND l.currency = s.currency AND l.cell = s.cell AND l.state = 'ACTIVE'
    ) leases
    CROSS JOIN LATERAL (
      SELECT CASE WHEN count(*) = count(claim.atoms) THEN coalesce(sum(claim.atoms), 0) END AS atoms
      FROM public.billing_holds h
      CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) AS entry
      CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(entry->'held_atoms') = 'string'
        AND entry->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$' THEN (entry->>'held_atoms')::numeric END AS atoms) claim
      WHERE h.supplier_lease_id IS NULL
        AND (h.supplier_holds @> '[{"state":"HELD"}]'::jsonb OR h.supplier_holds @> '[{"state":"UNKNOWN"}]'::jsonb)
        AND (${scopeValues} @> jsonb_build_array(s.account_id::text, lower(s.currency), s.cell)
          OR ${scopeValues} @> jsonb_build_array(s.account_id::text, lower(s.currency), s.cell::text))
        AND entry->>'state' IN ('HELD', 'UNKNOWN') AND lower(entry->>'account_id') = s.account_id::text
        AND entry->>'currency' = s.currency AND entry->'cell' IN (to_jsonb(s.cell), to_jsonb(s.cell::text))
    ) direct
  `;
  return new Map(
    rows.map((row) => [
      cellKey(row.account_id, row.currency, row.cell),
      row.reserved_atoms === null ? null : BigInt(row.reserved_atoms),
    ]),
  );
}

export function supplierCellBacked(reserved: bigint, required: bigint | null | undefined): boolean {
  return typeof required === "bigint" && reserved >= required;
}

export function backedSupplierCells(
  cells: Iterable<SupplierCellRow>,
  required: ReadonlyMap<string, bigint | null>,
): Set<string> {
  const backed = new Set<string>();
  for (const cell of cells) {
    const key = cellKey(cell.account_id, cell.currency, cell.cell);
    if (supplierCellBacked(cell.reserved_atoms, required.get(key))) backed.add(key);
  }
  return backed;
}

export function readSupplierDebits(
  attempts: readonly StoredSupplierHoldEntry[],
  cells: ReadonlyMap<string, SupplierCellRow>,
  backed: ReadonlySet<string>,
): Map<StoredSupplierHoldEntry, { cell: SupplierCellRow; atoms: bigint }> | null {
  const debits = new Map<StoredSupplierHoldEntry, { cell: SupplierCellRow; atoms: bigint }>();
  for (const attempt of attempts) {
    const funding = readSupplierAttemptFunding(attempt);
    if (!funding) return null;
    const key = cellKey(funding.account_id, funding.currency, funding.cell);
    const cell = cells.get(key);
    if (!cell || !backed.has(key)) return null;
    debits.set(attempt, { cell, atoms: funding.atoms });
  }
  return debits;
}

import type { SQL } from "bun";
import { lockSupplierFunding, restoreSupplierCoverage } from "./supplier-coverage.ts";
import {
  allSupplierAttemptsKnown,
  decodeSupplierHolds,
  readSupplierAttemptFunding,
  readSupplierReserves,
  supplierCellBacked,
} from "./supplier-reservations.ts";
import { findSupplierAttempt, settleSupplierAttempt } from "./supplier-overrun.ts";
import {
  fastUuid,
  toCellRow,
  parseAtoms,
  insertJournalLines,
  flushDirtyCells,
  isolateSupplierAccounts,
  cellKey,
} from "./funds.ts";
import type { ResolveSupplierAttemptInput, ResolveSupplierAttemptResult } from "./types.ts";

export async function resolveSupplierAttemptInTx(
  tx: SQL,
  input: Exclude<ResolveSupplierAttemptInput, { action: "CONFIRM_OVERRUN" }>,
): Promise<ResolveSupplierAttemptResult> {
  const cost = input.action === "SETTLE" ? parseAtoms(input.supplier_cost_atoms) : 0n;
  if (cost === null) return { ok: false, code: "invalid_supplier_cost" };
  const state = input.action === "SETTLE" ? "SETTLED" : "RELEASED";
  const [hold] = await tx`
      SELECT supplier_holds::text, supplier_lease_id, state FROM public.billing_holds
      WHERE request_id = ${input.request_id} FOR NO KEY UPDATE
    `;
  const attempts = hold ? decodeSupplierHolds(hold.supplier_holds) : [];
  const attempt = findSupplierAttempt(attempts, input.attempt_id);
  if (!attempt) return { ok: false, code: "supplier_attempt_not_found" };
  if (!allSupplierAttemptsKnown(attempts)) return { ok: false, code: "supplier_attempt_conflict" };
  if (attempt.resolution) {
    if (
      attempt.resolution.action === input.action &&
      attempt.resolution.evidence_ref === input.evidence_ref &&
      attempt.resolution.supplier_cost_atoms === cost.toString()
    )
      return { ok: true, replayed: true, state };
    return { ok: false, code: "supplier_attempt_conflict" };
  }
  if (
    (attempt.state !== "UNKNOWN" && !(hold!.state === "UNKNOWN" && attempt.state === "HELD")) ||
    hold!.state === "HELD" ||
    hold!.supplier_lease_id
  ) {
    return { ok: false, code: "supplier_attempt_conflict" };
  }
  const claim = readSupplierAttemptFunding(attempt);
  if (!claim) return { ok: false, code: "supplier_attempt_conflict" };
  const [local] =
    cost <= claim.atoms
      ? await tx`SELECT account_id,currency,cell,balance_atoms::text,reserved_atoms::text,spent_atoms::text,revision::text
      FROM public.supplier_cells WHERE account_id=${claim.account_id} AND currency=${claim.currency} AND cell=${claim.cell}
        AND balance_atoms+${String(claim.atoms - cost)}::numeric>=reserved_atoms FOR NO KEY UPDATE`
      : [];
  if (!local)
    await tx`SELECT id FROM public.upstream_accounts WHERE id=${claim.account_id} FOR NO KEY UPDATE`;
  const { roots, cells } = local
    ? { roots: [], cells: [toCellRow(local)] }
    : await lockSupplierFunding(tx, [claim]);
  const cell = cells.find((row) => row.cell === claim.cell);
  const required = (await readSupplierReserves(tx, [claim])).get(
    cellKey(claim.account_id, claim.currency, claim.cell),
  );
  if (!cell || !supplierCellBacked(cell.reserved_atoms, required))
    return { ok: false, code: "supplier_attempt_conflict" };
  cell.reserved_atoms -= claim.atoms;
  cell.balance_atoms -= cost;
  cell.spent_atoms += cost;
  cell.revision += 1n;
  cell.dirty = true;
  const underfundedAccounts =
    cell.balance_atoms < cell.reserved_atoms ? await restoreSupplierCoverage(tx, roots, cells) : [];
  await flushDirtyCells(tx, cells);
  await isolateSupplierAccounts(tx, underfundedAccounts);
  if (cost > 0n) {
    await tx`SELECT 1 FROM public.billing_charges WHERE request_id = ${input.request_id} LIMIT 1`;
    const journal = {
      journal_id: fastUuid(),
      side: "SUPPLIER",
      entity_id: attempt.account_id,
      request_id: input.request_id,
      reference: `supplier_attempt_resolution:${attempt.attempt_id}`,
      kind: "SUPPLIER_COST",
      currency: attempt.currency,
    } as const;
    await insertJournalLines(tx, [
      { ...journal, ordinal: 0, account: "upstream:available", atoms: -cost },
      { ...journal, ordinal: 1, account: "upstream:expense", atoms: cost },
    ]);
  }
  Object.assign(attempt, state === "SETTLED" ? settleSupplierAttempt(attempt, cost) : { state });
  attempt.resolution = {
    action: input.action,
    supplier_cost_atoms: cost.toString(),
    evidence_ref: input.evidence_ref,
    reason: input.reason,
    actor: input.actor,
  };
  await tx`
      UPDATE public.billing_holds SET supplier_holds = ${attempts}::jsonb
      WHERE request_id = ${input.request_id}
    `;
  return { ok: true, replayed: false, state };
}

import type { SQL } from "bun";
import { sql, type AnyColumn } from "drizzle-orm";
import { DomainError } from "@gateway/kernel";
import { parseAtoms } from "./funds.ts";
import { decodeSupplierHolds, type StoredSupplierHoldEntry } from "./supplier-reservations.ts";
import type {
  AdjustSupplierBalanceInput,
  ResolveSupplierAttemptInput,
  ResolveSupplierAttemptResult,
} from "./types.ts";

export type SupplierAttemptAction =
  | { action: "RELEASE" }
  | { action: "SETTLE"; supplier_cost_atoms: string }
  | {
      action: "CONFIRM_OVERRUN";
      supplier_cost_atoms: string;
      auto_adjust?: boolean | undefined;
      allow_negative?: boolean | undefined;
    };

const adjustmentPrefix = "supplier-overrun:";
const adjustmentRefPattern =
  /^([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}):([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})(?::[1-9][0-9]*)?$/;

export function findSupplierAttempt<T extends { attempt_id: string }>(
  attempts: readonly (T | null | undefined)[] | undefined,
  id: string,
) {
  const canonicalId = id.toLowerCase();
  return attempts?.find(
    (attempt): attempt is T =>
      typeof attempt?.attempt_id === "string" && attempt.attempt_id.toLowerCase() === canonicalId,
  );
}

function supplierOverrunReference(requestId: string, attemptId: string) {
  return `${adjustmentPrefix}${requestId.toLowerCase()}:${attemptId.toLowerCase()}`;
}

async function lockSupplierHolds(tx: SQL, requestId: string) {
  const [hold] = await tx<{ supplier_holds: string }[]>`
    SELECT supplier_holds::text FROM public.billing_holds
    WHERE request_id = ${requestId}::uuid FOR NO KEY UPDATE
  `;
  return hold ? decodeSupplierHolds(hold.supplier_holds) : undefined;
}

export async function lockSupplierOverrunAdjustment(tx: SQL, input: AdjustSupplierBalanceInput) {
  if (!input.external_ref.startsWith(adjustmentPrefix)) return undefined;
  const reference = adjustmentRefPattern.exec(input.external_ref.slice(adjustmentPrefix.length));
  if (!reference) {
    throw new DomainError(
      "adjustment_conflict",
      "Supplier overrun adjustment requires a request and attempt ID",
    );
  }
  const attempts = await lockSupplierHolds(tx, reference[1]!);
  const attempt = findSupplierAttempt(attempts, reference[2]!);
  if (
    !attempt?.overrun ||
    attempt.state !== "SETTLED" ||
    typeof attempt.account_id !== "string" ||
    attempt.account_id.toLowerCase() !== input.account_id.toLowerCase() ||
    attempt.currency !== input.currency
  ) {
    throw new DomainError(
      "adjustment_conflict",
      "Supplier adjustment does not match the recorded overrun",
    );
  }
  return {
    ...attempt.overrun,
    reference: supplierOverrunReference(reference[1]!, attempt.attempt_id),
  };
}

export async function supplierOverrunAdjustmentTotal(
  tx: SQL,
  accountId: string,
  currency: string,
  reference: string,
) {
  const [adjustments] = await tx<{ delta: string }[]>`
    SELECT coalesce(sum(amount_atoms), 0)::text AS delta FROM public.funding_operations
    WHERE side = 'SUPPLIER' AND kind = 'SUPPLIER_ADJUST'
      AND entity_id = ${accountId}::uuid AND currency = ${currency}
      AND (external_ref = ${reference} OR external_ref LIKE ${reference + ":%"})
  `;
  return BigInt(adjustments!.delta);
}

export type SupplierOverrun = {
  supplier_cost_atoms: string;
  excess_atoms: string;
} & (
  { state: "PENDING" } | ({ state: "REVIEWED"; reviewed_at: string } & SupplierOverrunReviewRecord)
);

type SupplierOverrunReviewRecord = {
  confirmed_cost_atoms: string;
  evidence_ref: string;
  reason: string;
  actor: string;
};

export function reviewedSupplierCost(
  tx: SQL,
  holds: SQL.Query<unknown>,
  attemptId: SQL.Query<unknown>,
) {
  return tx`(
    SELECT (attempt->'overrun'->>'confirmed_cost_atoms')::numeric
    FROM jsonb_array_elements(${holds}) attempt
    WHERE attempt->'overrun'->>'state' = 'REVIEWED'
      AND lower(attempt->>'attempt_id') = lower(${attemptId})
  )`;
}

export function reviewedSupplierCostDrizzle(holds: AnyColumn, attemptId: AnyColumn) {
  return sql`(
    SELECT (attempt->'overrun'->>'confirmed_cost_atoms')::numeric
    FROM jsonb_array_elements(${holds}) attempt
    WHERE attempt->'overrun'->>'state' = 'REVIEWED'
      AND lower(attempt->>'attempt_id') = lower(${attemptId}::text)
  )`;
}

export function settleSupplierAttempt(
  attempt: StoredSupplierHoldEntry,
  cost: bigint,
): StoredSupplierHoldEntry {
  const excess = cost - BigInt(attempt.held_atoms);
  return {
    ...attempt,
    state: "SETTLED",
    ...(excess > 0n
      ? {
          overrun: {
            state: "PENDING",
            supplier_cost_atoms: cost.toString(),
            excess_atoms: excess.toString(),
          },
        }
      : {}),
  };
}

async function nextOverrunAdjustmentRefInTx(
  tx: SQL,
  accountId: string,
  currency: string,
  reference: string,
): Promise<string> {
  const rows = await tx<{ external_ref: string }[]>`
    SELECT external_ref FROM public.funding_operations
    WHERE side = 'SUPPLIER' AND kind = 'SUPPLIER_ADJUST'
      AND entity_id = ${accountId}::uuid AND currency = ${currency}
      AND (external_ref = ${reference} OR external_ref LIKE ${reference + ":%"})
  `;
  const used = new Set(rows.map((row) => row.external_ref));
  if (!used.has(reference)) return reference;
  for (let seq = 1; seq < 100_000; seq++) {
    const candidate = `${reference}:${seq}`;
    if (!used.has(candidate)) return candidate;
  }
  throw new DomainError("adjustment_conflict", "Exhausted supplier overrun adjustment references");
}

export async function confirmSupplierOverrun(
  tx: SQL,
  input: Extract<ResolveSupplierAttemptInput, { action: "CONFIRM_OVERRUN" }>,
  adjustSupplier?: (
    tx: SQL,
    input: AdjustSupplierBalanceInput,
  ) => Promise<{ config_epoch?: number }>,
): Promise<ResolveSupplierAttemptResult> {
  const cost = parseAtoms(input.supplier_cost_atoms);
  if (cost === null) return { ok: false, code: "invalid_supplier_cost" };
  const attempts = await lockSupplierHolds(tx, input.request_id);
  const attempt = findSupplierAttempt(attempts, input.attempt_id);
  if (!attempt) return { ok: false, code: "supplier_attempt_not_found" };
  const overrun = attempt.overrun;
  if (!overrun || attempt.state !== "SETTLED")
    return { ok: false, code: "supplier_attempt_conflict" };
  if (overrun.state === "REVIEWED") {
    if (
      overrun.confirmed_cost_atoms === cost.toString() &&
      overrun.evidence_ref === input.evidence_ref &&
      overrun.reason === input.reason
    ) {
      return { ok: true, replayed: true, state: "SETTLED" };
    }
    return { ok: false, code: "supplier_attempt_conflict" };
  }
  const delta = BigInt(overrun.supplier_cost_atoms) - cost;
  const reference = supplierOverrunReference(input.request_id, attempt.attempt_id);
  if (typeof attempt.account_id !== "string" || typeof attempt.currency !== "string") {
    return { ok: false, code: "supplier_attempt_conflict" };
  }
  let bumpedEpoch: number | undefined;
  const existingAdjustment = await supplierOverrunAdjustmentTotal(
    tx,
    attempt.account_id,
    attempt.currency,
    reference,
  );
  const remainingDelta = delta - existingAdjustment;
  if (remainingDelta !== 0n) {
    if (!input.auto_adjust || !adjustSupplier) {
      return { ok: false, code: "supplier_attempt_conflict" };
    }
    const externalRef = await nextOverrunAdjustmentRefInTx(
      tx,
      attempt.account_id,
      attempt.currency,
      reference,
    );
    const reason = `Overrun adjustment (${input.evidence_ref}): ${input.reason}`.slice(0, 500);
    const adjusted = await adjustSupplier(tx, {
      account_id: attempt.account_id,
      currency: attempt.currency,
      external_ref: externalRef,
      delta_atoms: remainingDelta.toString(),
      allow_negative: Boolean(input.allow_negative),
      reason,
      actor: input.actor,
    });
    bumpedEpoch = adjusted.config_epoch;
    const verifiedTotal = await supplierOverrunAdjustmentTotal(
      tx,
      attempt.account_id,
      attempt.currency,
      reference,
    );
    if (verifiedTotal !== delta) {
      return { ok: false, code: "supplier_attempt_conflict" };
    }
  }
  attempt.overrun = {
    ...overrun,
    state: "REVIEWED",
    confirmed_cost_atoms: cost.toString(),
    evidence_ref: input.evidence_ref,
    reason: input.reason,
    actor: input.actor,
    reviewed_at: new Date().toISOString(),
  };
  await tx`UPDATE public.billing_holds SET supplier_holds = ${attempts!}::jsonb
    WHERE request_id = ${input.request_id}::uuid`;
  return {
    ok: true,
    replayed: false,
    state: "SETTLED",
    ...(bumpedEpoch !== undefined ? { config_epoch: bumpedEpoch } : {}),
  };
}

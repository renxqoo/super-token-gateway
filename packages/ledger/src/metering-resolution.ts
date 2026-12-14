import type { DeliveryWrite } from "./types-reconciliation.ts";
import type { SQL } from "bun";
import { DomainError } from "@gateway/kernel";
import type { ResolveRequestInput, ResolveSupplierAttemptInput } from "./types.ts";
import { UUID_PATTERN } from "./funds.ts";

function conflict(message: string): never {
  throw new DomainError("reconcile_required_conflict", message);
}

type MeteringOperation = ResolveRequestInput | ResolveSupplierAttemptInput;

export async function checkMeteringResolution(tx: SQL, input: MeteringOperation, sequence: number) {
  const { operation_id, evidence_ref, action, request_id } = input;
  const scope = "scope" in input ? input.scope : undefined;
  if (
    !operation_id ||
    !UUID_PATTERN.test(operation_id) ||
    !evidence_ref?.trim() ||
    evidence_ref.length > 512 ||
    !Number.isSafeInteger(input.expected_sequence) ||
    !input.reason.trim() ||
    (action === "RELEASE" && !("attempt_id" in input)
      ? scope !== "ALL" && scope !== "CUSTOMER"
      : scope !== undefined)
  )
    conflict("A decision sequence, operation ID, evidence and explicit release scope are required");
  const [original] = await tx`SELECT result,payload=${input}::jsonb AS identical
    FROM public.billing_metering_operations WHERE request_id=${request_id} AND operation_id=${operation_id}`;
  if (original) {
    if (!original.identical) conflict("Operation ID was reused with a different decision");
    return String(original.result);
  }
  if (sequence !== input.expected_sequence)
    conflict("Billing evidence changed. Refresh the request before deciding");
  if ("attempt_id" in input) return undefined;
  if (scope === "ALL") {
    const [eligible] = await tx`SELECT 1 FROM public.billing_holds h
      WHERE request_id=${request_id} AND h.delivery_review IS NULL AND h.delivery_write IS NULL
        AND jsonb_array_length(h.supplier_holds)>0
        AND NOT EXISTS (SELECT FROM jsonb_array_elements(h.supplier_holds) a
          WHERE NOT EXISTS (SELECT FROM public.billing_reconciliation_receipts r
            WHERE r.request_id=h.request_id AND r.attempt_id::text=a->>'attempt_id'
              AND r.verdict='NOT_EXECUTED' AND r.state='APPLIED'))`;
    if (!eligible)
      conflict("Full release requires proof that every supplier attempt was not executed");
  }
  if (action === "SETTLE") {
    const [hold] =
      await tx`SELECT delivery_write FROM public.billing_holds WHERE request_id=${request_id}`;
    if (!matchesDeliveryUsage(hold?.delivery_write, input.usage))
      conflict("Usage conflicts with the delivered totals");
  }
  return undefined;
}

export function matchesDeliveryUsage(
  write: DeliveryWrite | null | undefined,
  usage: ResolveRequestInput["usage"],
) {
  if (write?.reasoning_tokens !== undefined && usage?.reasoning_tokens !== write.reasoning_tokens)
    return false;
  if (write?.output_tokens !== undefined && usage?.output_tokens !== write.output_tokens)
    return false;
  if (write?.prompt_tokens === undefined) return true;
  return (
    usage?.input_tokens !== undefined &&
    usage.cached_input_tokens !== undefined &&
    BigInt(usage.input_tokens) >= BigInt(write.partition_floor?.input_tokens ?? "0") &&
    BigInt(usage.cached_input_tokens) >=
      BigInt(write.partition_floor?.cached_input_tokens ?? "0") &&
    BigInt(usage.input_tokens) + BigInt(usage.cached_input_tokens) === BigInt(write.prompt_tokens)
  );
}

export async function saveMeteringResolution(tx: SQL, input: MeteringOperation, result: string) {
  await tx`INSERT INTO public.billing_metering_operations
    (request_id,operation_id,actor,action,scope,evidence_ref,expected_sequence,payload,result)
    VALUES (${input.request_id},${input.operation_id!},${input.actor},${input.action},${"scope" in input ? (input.scope ?? null) : null},
      ${input.evidence_ref!},${input.expected_sequence!},${input}::jsonb,${result})`;
}

import type { SQL } from "bun";
import { normalizeChargeLotAllocations } from "./charge-lot-allocations.ts";
import { reduceConversationReservation } from "./conversation-reservation.ts";
import type { ChargeLotAllocation, DeliveryReview } from "./types.ts";
import type { DeliveryWrite } from "./types-reconciliation.ts";
import { withPgConcurrencyRetry } from "./funds.ts";

export type PendingDelivery = Pick<
  DeliveryWrite,
  | "attempt_id"
  | "leased"
  | "prompt_tokens"
  | "partition_floor"
  | "output_tokens"
  | "reasoning_tokens"
  | "missing_dimensions"
>;

export async function registerDelivery(tx: SQL, requestId: string, delivery: PendingDelivery) {
  const [row] = await tx`
    UPDATE public.billing_holds SET delivery_write=${{ ...delivery, write_result: "pending" }}::jsonb
    WHERE request_id=${requestId} AND state IN ('UNKNOWN','SETTLED') AND delivery_review IS NULL
      AND supplier_holds->-1->'usage_authorization' ? 'conversation_v1'
      AND supplier_holds->-1->>'attempt_id'=${delivery.attempt_id} AND delivery_write IS NULL
    RETURNING delivery_write`;
  if (row) return;
  const [record] = await tx`
    SELECT delivery_write FROM public.billing_holds WHERE request_id=${requestId}
      AND delivery_write @> ${{ ...delivery, write_result: "pending" }}::jsonb`;
  if (!record) throw new Error("Delivery registration does not match the billing hold");
}

export function createDeliveryConfirmation(db: SQL) {
  return {
    confirmDelivery(
      requestId: string,
      attemptId: string,
      pendingSequence: number,
      result: "completed" | "failed",
    ) {
      return withPgConcurrencyRetry(() =>
        db.begin(async (tx) => {
          const [hold] = await tx<{ delivery_write: DeliveryWrite | null }[]>`
          SELECT delivery_write
          FROM public.billing_holds WHERE request_id=${requestId} FOR NO KEY UPDATE`;
          const write = hold?.delivery_write;
          if (
            !write ||
            write.attempt_id !== attemptId ||
            write.pending_sequence !== pendingSequence
          )
            return false;
          if (write.write_result !== "pending") return write.write_result === result;
          const [updated] = await tx`
          UPDATE public.billing_holds SET delivery_write=delivery_write || jsonb_build_object('write_result',${result}::text)
          WHERE request_id=${requestId} RETURNING delivery_write`;
          if (
            updated?.delivery_write.write_result === "completed" &&
            write.prompt_tokens !== undefined
          )
            await tx
              .savepoint((sp) => reduceConversationReservation(sp, requestId))
              .catch(() => {
                console.error(
                  JSON.stringify({
                    event: "conversation_reservation_unchanged",
                    request_id: requestId,
                  }),
                );
              });
          return updated?.delivery_write.write_result === result;
        }),
      );
    },
    async pendingDeliverySequence(requestId: string, attemptId: string) {
      const [row] = await db`
        SELECT (delivery_write->>'pending_sequence')::integer AS sequence FROM public.billing_holds
        WHERE request_id=${requestId} AND delivery_write->>'attempt_id'=${attemptId}
          AND delivery_write->>'write_result'='pending' AND delivery_confirmation_due_at>clock_timestamp()`;
      if (!row) throw new Error("Delivery registration unavailable");
      return Number(row.sequence);
    },
  };
}

export async function recoverUnconfirmedDeliveries(db: SQL, limit: number) {
  await db`WITH due AS (
    SELECT request_id FROM public.billing_holds
    WHERE delivery_confirmation_due_at <= statement_timestamp()
    ORDER BY delivery_confirmation_due_at,request_id LIMIT ${limit} FOR NO KEY UPDATE SKIP LOCKED
  ) UPDATE public.billing_holds h SET delivery_write=delivery_write || '{"write_result":"unconfirmed"}'::jsonb
    FROM due WHERE h.request_id=due.request_id`;
  await db`WITH confirmed AS (
    SELECT h.request_id,r.attempt_id FROM public.billing_holds h
    JOIN public.billing_reconciliation_receipts r USING(request_id)
    WHERE h.state='UNKNOWN' AND h.delivery_review IS NULL AND h.delivery_write->>'write_result'='completed'
      AND h.customer_deadline_at>clock_timestamp() AND h.delivery_write->>'attempt_id'=r.attempt_id::text
      AND r.state='APPLIED' AND r.result='supplier_settled' AND r.verdict='FINAL' AND r.customer_usage IS NOT NULL
    ORDER BY r.created_at,r.attempt_id LIMIT ${limit} FOR NO KEY UPDATE OF h SKIP LOCKED
  ) UPDATE public.billing_reconciliation_receipts r SET state='PENDING', result=NULL, reviewed_at=NULL
    FROM confirmed c WHERE r.attempt_id=c.attempt_id AND r.state='APPLIED'`;
}

export async function recordSettledDeliveryReviewTombstone(
  tx: SQL,
  requestId: string,
  reason: DeliveryReview["reason"],
): Promise<boolean> {
  const [charge] = await tx<
    {
      request_id: string;
      billing_account_id: string;
      wallet_id: string;
      api_key_id: string | null;
      pricing_override_id: string | null;
      discount_numerator: string | null;
      discount_denominator: string | null;
      operation: string;
      model: string;
      usage_digest: string;
      customer_atoms: string;
      funded_atoms: string;
      primary_lot_id: string | null;
      lot_allocations: ChargeLotAllocation[];
      created_at: Date;
    }[]
  >`
    SELECT request_id::text, billing_account_id::text, wallet_id::text, api_key_id::text,
      pricing_override_id::text, discount_numerator::text, discount_denominator::text,
      operation, model, usage_digest, customer_atoms::text, funded_atoms::text,
      primary_lot_id::text, lot_allocations, created_at
    FROM public.billing_charges
    WHERE request_id = ${requestId}::uuid
    LIMIT 1
  `;
  if (!charge) return false;
  const lotAllocations = normalizeChargeLotAllocations(
    charge.lot_allocations,
    charge.primary_lot_id,
    charge.funded_atoms,
  ).map((entry) => ({
    lot_id: entry.lot_id,
    amount_atoms: entry.amount_atoms,
  }));
  const createdAt = charge.created_at.toISOString();
  const review = { reason };
  await tx`
    INSERT INTO public.billing_holds (
      request_id, billing_account_id, wallet_id, api_key_id,
      pricing_override_id, discount_numerator, discount_denominator,
      operation, model, fingerprint, held_atoms, credit_atoms,
      lot_allocations, supplier_holds, state, expires_at, created_at,
      closed_at, reconciliation_started_at, delivery_review
    ) VALUES (
      ${charge.request_id}::uuid, ${charge.billing_account_id}::uuid, ${charge.wallet_id}::uuid,
      ${charge.api_key_id}::uuid, ${charge.pricing_override_id}::uuid,
      ${charge.discount_numerator}::numeric, ${charge.discount_denominator}::numeric,
      ${charge.operation}, ${charge.model}, ${charge.usage_digest},
      ${charge.customer_atoms}::numeric, 0,
      ${lotAllocations}::jsonb, '[]'::jsonb, 'SETTLED',
      ${createdAt}::timestamptz, ${createdAt}::timestamptz, ${createdAt}::timestamptz,
      now(), ${review}::jsonb
    )
    ON CONFLICT (request_id) DO UPDATE
    SET delivery_review = COALESCE(public.billing_holds.delivery_review, EXCLUDED.delivery_review),
        reconciliation_started_at = COALESCE(public.billing_holds.reconciliation_started_at, now())
    WHERE public.billing_holds.state = 'SETTLED'
  `;
  return true;
}

export async function markSettledHoldDeliveryReview(
  tx: SQL,
  requestId: string,
  reason: DeliveryReview["reason"],
  hasHoldRow: boolean,
): Promise<{ marked: boolean; resync?: boolean }> {
  if (!hasHoldRow) {
    return {
      marked: await recordSettledDeliveryReviewTombstone(tx, requestId, reason),
      resync: false,
    };
  }
  await tx`UPDATE public.billing_holds SET delivery_review=COALESCE(delivery_review,${{ reason }}::jsonb),
    reconciliation_started_at=COALESCE(reconciliation_started_at,now()) WHERE request_id=${requestId}`;
  return { marked: true };
}

export async function recordProviderRequestId(
  db: SQL,
  requestId: string,
  attemptId: string,
  providerId: string,
): Promise<void> {
  await db`UPDATE public.billing_holds h
    SET supplier_holds=(SELECT jsonb_agg(
        CASE WHEN a.entry->>'attempt_id'=${attemptId} AND a.entry->>'provider_request_id' IS NULL
          THEN a.entry || jsonb_build_object('provider_request_id', ${providerId}::text) ELSE a.entry END
        ORDER BY a.ordinal)
      FROM jsonb_array_elements(h.supplier_holds) WITH ORDINALITY a(entry, ordinal))
    WHERE h.request_id=${requestId} AND h.state IN ('HELD','UNKNOWN')
      AND h.supplier_holds @> jsonb_build_array(jsonb_build_object('attempt_id', ${attemptId}::text))`;
}

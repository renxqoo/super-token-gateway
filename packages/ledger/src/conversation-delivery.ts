import type { SQL } from "bun";
import { reduceConversationReservation } from "./conversation-reservation.ts";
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

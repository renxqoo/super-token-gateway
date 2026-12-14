import type { SQL } from "bun";
import { notifyHoldRelease, releaseHoldInTx } from "./hold-transitions.ts";
import { HoldFundingError } from "./leases.ts";
import { isTransientPgConcurrencyError } from "./funds.ts";
import type { LeaseManager } from "./lease-manager.ts";
import { SupplierCellBlocked } from "./supplier-cell-locks.ts";

function undispatchedCancellations(sql: SQL) {
  return sql`SELECT h.request_id,h.expires_at::text FROM public.billing_holds h
    JOIN public.inference_request_logs l USING (request_id)
    JOIN public.inference_attempt_diagnostics d USING (request_id)
    WHERE h.state='HELD' AND h.expires_at>now() AND h.operation<>'videos'
      AND h.delivery_review IS NULL AND h.reconciliation_reason IS NULL
      AND h.supplier_holds->1 IS NULL AND h.supplier_holds->0->>'state'='HELD'
      AND h.supplier_holds->0->>'provider_request_id' IS NULL
      AND lower(h.supplier_holds->0->>'attempt_id')=d.attempt_id::text
      AND lower(h.supplier_holds->0->>'channel_id')=lower(d.details->>'channel_id')
      AND l.status=499 AND l.diagnostics->>'outcome'='cancelled'
      AND NOT (l.diagnostics ? 'business_output')
      AND d.details @> '{"order":1,"dispatch":"not_sent","gateway_error":{"code":"client_aborted","stage":"request_prepare"}}'
      AND d.details - ARRAY['order','dispatch','gateway_error','channel','channel_id','route_id','upstream_model',
        'provider_name','provider_version','provider_plugin_id','reservation_policy','input_reservation',
        'requested_output_tokens','reserved_output_tokens','output_limit_source']='{}'::jsonb
      AND NOT EXISTS (SELECT 1 FROM public.inference_attempt_diagnostics a
        WHERE a.request_id=h.request_id AND a.attempt_id<>d.attempt_id)
      AND NOT EXISTS (SELECT 1 FROM public.billing_reconciliation_receipts r WHERE r.request_id=h.request_id)
      AND NOT EXISTS (SELECT 1 FROM public.billing_charges c WHERE c.request_id=h.request_id)`;
}

export function createReconciliationReleases(
  db: SQL,
  notifyDetachedLocal: LeaseManager["notifyDetachedLocal"],
) {
  type CancellationCursor = { request_id: string; expires_at: string };
  let cancellationAfter: CancellationCursor | undefined;

  function retryableReleaseError(error: unknown) {
    return (
      error instanceof SupplierCellBlocked ||
      error instanceof HoldFundingError ||
      isTransientPgConcurrencyError(error)
    );
  }

  type DeadlineCursor = { request_id: string; deadline: string };
  let deadlineAfter: DeadlineCursor | undefined;

  async function releaseExpiredCustomers(limit: number) {
    if (limit <= 0) return;
    const after = deadlineAfter;
    const page = (cursor?: DeadlineCursor) => db<
      DeadlineCursor[]
    >`SELECT request_id,customer_deadline_at::text AS deadline FROM public.billing_holds
      WHERE state='UNKNOWN' AND customer_deadline_at<=statement_timestamp()
        ${cursor ? db`AND (customer_deadline_at,request_id)>(${cursor.deadline}::timestamptz,${cursor.request_id}::uuid)` : db``}
      ORDER BY customer_deadline_at,request_id LIMIT ${limit} FOR NO KEY UPDATE SKIP LOCKED`;
    let batch = await page(after);
    if (after && !batch.length) batch = await page();
    deadlineAfter = batch.length === limit ? batch.at(-1) : undefined;
    for (const { request_id } of batch) {
      try {
        const released = await db.begin(async (tx) => {
          await tx`SET LOCAL lock_timeout='40ms'`;
          const [due] =
            await tx`SELECT request_id FROM public.billing_holds WHERE request_id=${request_id}
            AND state='UNKNOWN' AND customer_deadline_at<=clock_timestamp() FOR NO KEY UPDATE SKIP LOCKED`;
          if (due) return releaseHoldInTx(tx, request_id, "CUSTOMER");
        });
        if (released) notifyHoldRelease(notifyDetachedLocal, request_id, released);
      } catch (error) {
        if (!retryableReleaseError(error)) throw error;
      }
    }
  }

  async function releaseUndispatched(limit: number) {
    const after = cancellationAfter;
    const batchSize = Math.min(limit, 16);
    const candidates = await db<CancellationCursor[]>`${undispatchedCancellations(db)}
      ORDER BY ${after ? db`(h.expires_at,h.request_id) <= (${after.expires_at}::timestamptz,${after.request_id}::uuid),` : db``}
        h.expires_at,h.request_id LIMIT ${batchSize}`;
    cancellationAfter = candidates.length === batchSize ? candidates.at(-1) : undefined;
    for (const { request_id } of candidates) {
      try {
        const release = await db.begin(async (tx) => {
          await tx`SET LOCAL lock_timeout='40ms'`;
          const [locked] = await tx`SELECT request_id FROM public.billing_holds
            WHERE request_id=${request_id} AND state='HELD' FOR NO KEY UPDATE SKIP LOCKED`;
          if (!locked) return;
          const [confirmed] =
            await tx`${undispatchedCancellations(tx)} AND h.request_id=${request_id}`;
          if (confirmed) return releaseHoldInTx(tx, request_id, "ALL", undefined, "defer");
        });
        if (release) notifyHoldRelease(notifyDetachedLocal, request_id, release);
      } catch (error) {
        if (!retryableReleaseError(error)) throw error;
      }
    }
  }

  return { releaseExpiredCustomers, releaseUndispatched };
}

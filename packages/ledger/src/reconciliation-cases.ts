import type { SQL } from "bun";
import type {
  DeliveryReview,
  ReconciliationCaseCounts,
  ReconciliationCaseQuery,
  SupplierHoldEntry,
} from "./types.ts";

export function createReconciliationCases(db: SQL) {
  return {
    async queryReconciliationCases(input: ReconciliationCaseQuery = {}) {
      const limit = Math.min(500, Math.max(1, input.limit ?? 100));
      const offset = Math.max(0, input.offset ?? 0);
      const days = Math.min(36500, Math.max(0, input.min_age_days ?? 0));
      const filter = input.filter ?? "all";
      const billingAccountId = input.billing_account_id ?? null;
      const accountId = input.account_id ? input.account_id.toLowerCase() : null;
      const channelId = input.channel_id ? input.channel_id.toLowerCase() : null;
      const requestId = input.request_id ?? null;

      const isUnknown = db`(h.state = 'UNKNOWN' OR (h.state IN ('SETTLED','RELEASED') AND h.supplier_holds @> '[{"state":"UNKNOWN"}]'))`;
      const isOverrun = db`h.supplier_holds @> '[{"overrun":{"state":"PENDING"}}]'::jsonb`;
      const deliveryPending = db`h.state IN ('UNKNOWN','SETTLED') AND h.delivery_review IS NOT NULL AND NOT (h.delivery_review ? 'decision')`;
      const overdue = db`${isUnknown} AND COALESCE(h.reconciliation_started_at,h.expires_at) <= now() - interval '15 minutes'`;
      const isReview = db`((${deliveryPending}) OR (${overdue}) OR EXISTS (SELECT 1 FROM public.billing_reconciliation_receipts r WHERE r.request_id = h.request_id AND r.state = 'REVIEW'))`;
      const candidatesCte = db`
        WITH candidates AS (
          SELECT request_id FROM public.billing_holds WHERE state = 'UNKNOWN'
          UNION
          SELECT request_id FROM public.billing_holds
          WHERE state IN ('SETTLED', 'RELEASED') AND supplier_holds @> '[{"state":"UNKNOWN"}]'
          UNION
          SELECT request_id FROM public.billing_holds
          WHERE supplier_holds @> '[{"overrun":{"state":"PENDING"}}]'::jsonb
          UNION
          SELECT request_id FROM public.billing_reconciliation_receipts WHERE state = 'REVIEW'
          UNION
          SELECT request_id FROM public.billing_holds h WHERE ${deliveryPending}
        )
      `;
      const baseScope = db`
        WHERE (h.created_at <= now() - ${days} * interval '1 day')
          AND (${billingAccountId}::uuid IS NULL OR h.billing_account_id = ${billingAccountId}::uuid)
          AND (${requestId}::uuid IS NULL OR h.request_id = ${requestId}::uuid)
          AND (${accountId}::text IS NULL OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(h.supplier_holds) a
            WHERE lower(a->>'account_id') = ${accountId}
          ))
          AND (${channelId}::text IS NULL OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(h.supplier_holds) a
            WHERE lower(a->>'channel_id') = ${channelId}
          ))
      `;
      const filterClause =
        filter === "overrun"
          ? db`AND ${isOverrun}`
          : filter === "unknown"
            ? db`AND ${isUnknown}`
            : filter === "review"
              ? db`AND ${isReview}`
              : filter === "released"
                ? db`AND h.state = 'RELEASED'`
                : db``;

      const [data, [summary]] = await Promise.all([
        db<
          {
            request_id: string;
            billing_account_id: string;
            model: string;
            operation: string;
            state: string;
            created_at: Date;
            reconciliation_started_at: Date | null;
            reconciliation_reason: string | null;
            delivery_review: DeliveryReview | null;
            metering_sequence: number | null;
            overdue: boolean;
            held_atoms: string;
            supplier_holds: SupplierHoldEntry[];
            waived_at: Date | null;
            receipts: {
              attempt_id: string;
              state: string;
              result: string | null;
              evidence_ref: string;
            }[];
          }[]
        >`${candidatesCte}
          SELECT h.request_id, h.billing_account_id, h.model, h.operation, h.state, h.created_at,
            h.reconciliation_started_at, h.reconciliation_reason,
            CASE WHEN h.state='UNKNOWN' AND h.delivery_review IS NOT NULL AND NOT (h.delivery_review ? 'usage')
              THEN COALESCE((
                SELECT h.delivery_review || jsonb_build_object('usage',r.customer_usage)
                FROM public.billing_reconciliation_receipts r
                WHERE r.request_id=h.request_id AND r.state='APPLIED' AND r.verdict='FINAL'
                  AND r.result='supplier_settled' AND r.customer_usage IS NOT NULL
                  AND r.attempt_id::text=(
                    SELECT lower(entry->>'attempt_id') FROM jsonb_array_elements(h.supplier_holds) WITH ORDINALITY AS e(entry,n)
                    WHERE entry->>'state'<>'RELEASED' ORDER BY n DESC LIMIT 1
                  )
              ),h.delivery_review) ELSE h.delivery_review END AS delivery_review, (${overdue}) AS overdue,
            CASE WHEN h.supplier_holds->-1->'usage_authorization' ? 'conversation_v1' THEN h.metering_sequence END AS metering_sequence,
            h.held_atoms::text, h.supplier_holds, w.created_at AS waived_at,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('attempt_id', r.attempt_id, 'state', r.state,
              'result', r.result, 'evidence_ref', r.evidence_ref)) FROM public.billing_reconciliation_receipts r WHERE r.request_id=h.request_id), '[]') AS receipts
          FROM candidates c
          JOIN public.billing_holds h USING (request_id)
          LEFT JOIN public.billing_reconciliation_waivers w USING (request_id)
          ${baseScope}
          ${filterClause}
          ORDER BY h.created_at, h.request_id
          LIMIT ${limit} OFFSET ${offset}`,
        db<
          {
            total: number;
            filtered_total: number;
            unknown: number;
            overrun: number;
            review: number;
            released: number;
          }[]
        >`${candidatesCte}
          SELECT
            count(*)::int AS total,
            count(*) FILTER (WHERE true ${filterClause})::int AS filtered_total,
            count(*) FILTER (WHERE ${isUnknown})::int AS unknown,
            count(*) FILTER (WHERE ${isOverrun})::int AS overrun,
            count(*) FILTER (WHERE ${isReview})::int AS review,
            count(*) FILTER (WHERE h.state = 'RELEASED')::int AS released
          FROM candidates c
          JOIN public.billing_holds h USING (request_id)
          ${baseScope}`,
      ]);

      const counts: ReconciliationCaseCounts = {
        total: Number(summary?.total ?? 0),
        unknown: Number(summary?.unknown ?? 0),
        overrun: Number(summary?.overrun ?? 0),
        review: Number(summary?.review ?? 0),
        released: Number(summary?.released ?? 0),
      };
      return {
        data,
        total: Number(summary?.filtered_total ?? 0),
        limit,
        offset,
        counts,
      };
    },

    async listReconciliationCases(limit: number, days: number) {
      const res = await this.queryReconciliationCases({ limit, min_age_days: days });
      return res.data;
    },
  };
}

import type { SQL } from "bun";
import { isTransientPgConcurrencyError, postgresState } from "./funds.ts";
import { MicroBatchQueue } from "./micro-batch.ts";

export type InferenceRequestAttempt = {
  id: string;
  channel: string;
  status: number | null;
  error_code: string | null;
  error_message: string | null;
};

export type InferenceRequestLog = {
  request_id: string;
  billing_request_id: string | null;
  billing_account_id: string | null;
  api_key_id: string | null;
  enterprise_member_id: string | null;
  started_at: string;
  duration_ms: number;
  operation: string;
  model: string | null;
  channel: string | null;
  channel_id?: string | null;
  failure_kind?: string | null;
  status: number;
  error_code: string | null;
  error_message: string | null;
  attempts: InferenceRequestAttempt[];
  response_id?: string | null;
  app_referer?: string | null;
  app_title?: string | null;
  tags?: string[];
};

type InferenceRequestLogRow = Omit<InferenceRequestLog, "started_at"> & {
  started_at: Date;
  api_key_name: string | null;
  request_user_id: string | null;
};

export type InferenceRequestLogQuery = {
  limit: number;
  request_id?: string | undefined;
  billing_account_id?: string | undefined;
  enterprise_member_id?: string | undefined;
  model?: string | undefined;
  channel?: string | undefined;
  channel_id?: string | undefined;
  failure_kind?: string | undefined;
  tag?: string | undefined;
  outcome?: "success" | "failed" | undefined;
  before_started_at?: string | undefined;
  before_request_id?: string | undefined;
};

export function createInferenceRequestLogWriter(db: SQL) {
  let pending = 0;
  let failed = 0;
  let retried = 0;
  let drainDeadline = Infinity;

  async function insert(records: InferenceRequestLog[]) {
    if (performance.now() >= drainDeadline) throw new Error("Request log drain deadline reached");
    const normalized = records.map((r) => ({
      ...r,
      channel_id: r.channel_id ?? null,
      failure_kind: r.failure_kind ?? null,
      response_id: r.response_id ?? null,
      app_referer: r.app_referer ?? null,
      app_title: r.app_title ?? null,
      tags: r.tags ?? [],
    }));
    await db.begin(async (tx) => {
      await tx`SET LOCAL statement_timeout = '1s'`;
      await tx`INSERT INTO public.inference_request_logs
        SELECT * FROM jsonb_populate_recordset(NULL::public.inference_request_logs, ${JSON.stringify(normalized)}::text::jsonb)
        ON CONFLICT DO NOTHING`;
    });
  }

  const queue = new MicroBatchQueue<InferenceRequestLog, void>(
    async (records) => {
      try {
        await insert(records);
      } catch (error) {
        const state = postgresState(error);
        if (!isTransientPgConcurrencyError(error) && state !== "57014" && !state?.startsWith("08"))
          throw error;
        retried++;
        await insert(records);
      }
      return records.map(() => undefined);
    },
    128,
    5,
    1,
    "collect-bursts",
  );

  return {
    record(row: InferenceRequestLog): void {
      const reportFailure = (reason: string) => {
        failed++;
        console.error(
          JSON.stringify({
            service: "gateway",
            event: "inference_request_log_write_failed",
            reason,
            ...row,
          }),
        );
      };
      if (pending >= 8192 || performance.now() >= drainDeadline) {
        reportFailure("writer_capacity");
        return;
      }
      pending++;
      void queue
        .enqueue(row)
        .catch((error: unknown) => reportFailure(postgresState(error) ?? "write_failed"))
        .finally(() => pending--);
    },
    metrics() {
      return [
        `gateway_inference_request_log_pending ${pending}`,
        `gateway_inference_request_log_write_failures_total ${failed}`,
        `gateway_inference_request_log_write_retries_total ${retried}`,
      ];
    },
    drain(drainMs: number) {
      drainDeadline = performance.now() + drainMs;
      return queue.drain();
    },
  };
}

export function createInferenceRequestLogReader(db: SQL) {
  return {
    async list(query: InferenceRequestLogQuery) {
      const {
        limit,
        request_id,
        billing_account_id,
        enterprise_member_id,
        model,
        channel,
        channel_id,
        failure_kind,
        tag,
        outcome,
        before_started_at,
        before_request_id,
      } = query;
      const rows = await db<InferenceRequestLogRow[]>`
        WITH page AS (
          SELECT * FROM public.inference_request_logs log
          WHERE (${request_id ?? null}::uuid IS NULL OR request_id = ${request_id ?? null}::uuid
            OR billing_request_id = ${request_id ?? null}::uuid)
            AND (${billing_account_id ?? null}::uuid IS NULL OR log.billing_account_id = ${billing_account_id ?? null}::uuid)
            AND (${enterprise_member_id ?? null}::uuid IS NULL
              OR log.enterprise_member_id = ${enterprise_member_id ?? null}::uuid
              OR (log.enterprise_member_id IS NULL AND EXISTS (
                SELECT 1 FROM public.billing_holds scope_hold
                WHERE scope_hold.request_id = COALESCE(log.billing_request_id, log.request_id)
                  AND scope_hold.billing_account_id = log.billing_account_id
                  AND scope_hold.enterprise_member_id = ${enterprise_member_id ?? null}::uuid
              )))
            AND (${model ?? null}::text IS NULL OR model = ${model ?? null})
            AND (${channel ?? null}::text IS NULL OR channel = ${channel ?? null})
            AND (${channel_id ?? null}::uuid IS NULL OR channel_id = ${channel_id ?? null}::uuid)
            AND (${failure_kind ?? null}::text IS NULL OR failure_kind = ${failure_kind ?? null})
            AND (${tag ?? null}::text IS NULL OR ${tag ?? null} = ANY(tags))
            AND (${outcome ?? null}::text IS NULL
              OR (${outcome ?? null} = 'success') = (status BETWEEN 200 AND 299 AND error_code IS NULL))
            AND (${before_started_at ?? null}::timestamptz IS NULL
              OR (started_at, request_id) < (${before_started_at ?? null}::timestamptz, ${before_request_id ?? null}::uuid))
          ORDER BY started_at DESC, request_id DESC
          LIMIT ${limit + 1}
        )
        SELECT log.request_id, log.billing_request_id, log.billing_account_id,
               COALESCE(log.enterprise_member_id, hold.enterprise_member_id) AS enterprise_member_id,
               log.started_at, log.duration_ms, log.operation, log.model, log.channel,
               log.channel_id, log.failure_kind,
               log.status, log.error_code, log.error_message, log.attempts,
               log.response_id, log.app_referer, log.app_title, log.tags,
               COALESCE(log.api_key_id, hold.api_key_id, charge.api_key_id) AS api_key_id,
               key.name AS api_key_name, member.user_id AS request_user_id
        FROM page log
        LEFT JOIN public.billing_holds hold ON (log.api_key_id IS NULL OR log.enterprise_member_id IS NULL)
          AND hold.request_id = COALESCE(log.billing_request_id, log.request_id) AND hold.billing_account_id = log.billing_account_id
        LEFT JOIN public.billing_charges charge ON log.api_key_id IS NULL AND hold.api_key_id IS NULL
          AND charge.request_id = COALESCE(log.billing_request_id, log.request_id) AND charge.billing_account_id = log.billing_account_id
        LEFT JOIN public.api_keys key ON key.billing_account_id = log.billing_account_id
          AND key.id = COALESCE(log.api_key_id, hold.api_key_id, charge.api_key_id)
        LEFT JOIN public.enterprise_members member ON member.billing_account_id = log.billing_account_id
          AND member.id = COALESCE(log.enterprise_member_id, hold.enterprise_member_id)
        ORDER BY log.started_at DESC, log.request_id DESC`;
      const extra = rows.length > limit;
      if (extra) rows.pop();
      const items = rows.map((row) => ({ ...row, started_at: row.started_at.toISOString() }));
      const tail = items.at(-1);
      return {
        items,
        next_cursor:
          extra && tail
            ? { before_started_at: tail.started_at, before_request_id: tail.request_id }
            : null,
      };
    },

    async findByResponseOrRequestId(lookupId: string, billingAccountId: string) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        lookupId,
      );
      const rows = await db<
        {
          request_id: string;
          billing_request_id: string | null;
          channel: string | null;
          duration_ms: number;
          response_id: string | null;
          app_referer: string | null;
          app_title: string | null;
          tags: string[];
          enterprise_member_id: string | null;
          status: number;
        }[]
      >`
        SELECT request_id, billing_request_id, channel, duration_ms, response_id,
               app_referer, app_title, tags, enterprise_member_id, status
        FROM public.inference_request_logs
        WHERE billing_account_id = ${billingAccountId}::uuid
          AND (
            response_id = ${lookupId}
            OR (${isUuid} AND (request_id = ${isUuid ? lookupId : null}::uuid OR billing_request_id = ${isUuid ? lookupId : null}::uuid))
          )
        ORDER BY started_at DESC
        LIMIT 1`;
      return rows[0] ?? null;
    },
  };
}

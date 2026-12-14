import { explainBilling, type ExplanationSource } from "./billing-explanation.ts";
import type { SQL } from "bun";
import { createHash } from "node:crypto";
import { isTransientPgConcurrencyError, postgresState, withPgConcurrencyRetry } from "./funds.ts";
import { MicroBatchQueue } from "./micro-batch.ts";
import {
  writeInferenceAttempts,
  type InferenceAttemptDiagnostic,
  type InferenceAttemptWrite,
} from "./inference-attempt-diagnostics.ts";

export type InferenceRequestAttempt = {
  id: string;
  channel: string;
  status: number | null;
  error_code: string | null;
  error_message: string | null;
};

export type InferenceRequestLog = {
  request_id: string;
  client_ip?: string | null;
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
  status: number | null;
  error_code: string | null;
  error_message: string | null;
  attempts: InferenceRequestAttempt[];
  response_id?: string | null;
  response_id_digest?: string;
  app_referer?: string | null;
  app_title?: string | null;
  tags?: string[];
  diagnostics?: InferenceRequestDiagnostic | null;
};

export type InferenceRequestDiagnostic = {
  outcome: "succeeded" | "truncated" | "failed" | "cancelled";
  client_http_status: number | null;
  client_transport: "http" | "sse";
  gateway_http?: { method: string; path: string; client: string | null };
  client_parameters?: Record<string, boolean | number | string>;
  business_output?: true;
  budget_rejection?: {
    currency: string;
    available_atoms: string;
    requested_atoms: string;
    minimum_atoms: string;
    minimum_output_tokens: number;
    requested_output_tokens: number;
    affordable_output_tokens: number;
  };
  terminal_error_code?: string;
  video_task?: {
    action: "poll" | "cancel" | "list";
    task_id?: string;
    submission_request_id?: string;
    status?: string;
    poll?: {
      id: string;
      channel_id: string;
      provider_plugin_id?: string;
      provider_name?: string;
      provider_version?: string;
      dispatch: "not_sent" | "uncertain" | "sent";
      upstream_status?: number;
      upstream_request_id?: string;
      upstream_business_code?: string;
      observed_task_status?: string;
      response_body_complete?: true;
      provider_error?: InferenceAttemptDiagnostic["provider_error"];
    };
  };
};

type InferenceRequestLogRow = Omit<InferenceRequestLog, "started_at" | "client_ip"> & {
  started_at: Date;
  cursor_started_at: string;
  billing_source:
    | (ExplanationSource & { charge: { customerAtoms: string; refundedAtoms: string } | null })
    | null;
  client_ip: string | null;
  api_key_name: string | null;
  request_user_id: string | null;
  billing_link_id: string | null;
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
  failed_channel_id?: string | undefined;
  tag?: string | undefined;
  outcome?: "success" | "failed" | undefined;
  before_started_at?: string | undefined;
  before_request_id?: string | undefined;
};

type RequestLogUserScope = {
  user_id: string;
  personal_keys: { billing_account_id: string; api_key_id: string }[];
};

export function createInferenceRequestLogWriter(db: SQL) {
  let pending = 0;
  let failed = 0;
  let retried = 0;
  let drainDeadline = Infinity;

  type PendingLog = { row: InferenceRequestLog; attempts: readonly InferenceAttemptWrite[] };

  async function insert(records: PendingLog[]) {
    if (performance.now() >= drainDeadline) throw new Error("Request log drain deadline reached");
    const byRequest = new Map<string, InferenceRequestLog>();
    for (const { row } of records) {
      const previous = byRequest.get(row.request_id);
      if (!previous || previous.status === null) byRequest.set(row.request_id, row);
    }
    const normalized = [...byRequest.values()].map((r) => ({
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
      await tx`INSERT INTO public.inference_request_logs AS stored
        SELECT * FROM jsonb_populate_recordset(NULL::public.inference_request_logs, ${JSON.stringify(normalized)}::text::jsonb)
        ON CONFLICT (request_id) DO UPDATE SET
          billing_request_id = EXCLUDED.billing_request_id,
          billing_account_id = EXCLUDED.billing_account_id,
          api_key_id = EXCLUDED.api_key_id,
          enterprise_member_id = EXCLUDED.enterprise_member_id,
          duration_ms = EXCLUDED.duration_ms,
          operation = EXCLUDED.operation,
          model = EXCLUDED.model,
          channel = EXCLUDED.channel,
          channel_id = EXCLUDED.channel_id,
          failure_kind = EXCLUDED.failure_kind,
          status = EXCLUDED.status,
          error_code = EXCLUDED.error_code,
          error_message = EXCLUDED.error_message,
          attempts = EXCLUDED.attempts,
          response_id = EXCLUDED.response_id,
          response_id_digest = EXCLUDED.response_id_digest,
          app_referer = EXCLUDED.app_referer,
          app_title = EXCLUDED.app_title,
          tags = EXCLUDED.tags,
          diagnostics = EXCLUDED.diagnostics
        WHERE stored.status IS NULL AND EXCLUDED.status IS NOT NULL`;
      await writeInferenceAttempts(
        tx,
        records.flatMap(({ attempts }) => attempts),
      );
    });
  }

  const queue = new MicroBatchQueue<PendingLog, void>(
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

  async function enqueue(row: InferenceRequestLog, attempts: readonly InferenceAttemptWrite[]) {
    const reportFailure = (reason: string) => {
      failed++;
      const { client_ip: _ip, ...details } = row;
      console.error(
        JSON.stringify({
          service: "gateway",
          event: "inference_request_log_write_failed",
          reason,
          ...details,
        }),
      );
    };
    if (pending >= 8192 || performance.now() >= drainDeadline) {
      reportFailure("writer_capacity");
      throw new Error("Request log writer capacity exhausted");
    }
    pending++;
    try {
      await queue.enqueue({ row, attempts });
    } catch (error) {
      reportFailure(postgresState(error) ?? "write_failed");
      throw error;
    } finally {
      pending--;
    }
  }

  return {
    async start(row: InferenceRequestLog): Promise<void> {
      await enqueue(row, []);
    },
    record(
      row: InferenceRequestLog,
      attempts: readonly InferenceAttemptWrite[] = [],
    ): Promise<void> {
      return enqueue(row, attempts).catch(() => undefined);
    },
    async cancelBeforeDelivery(requestId: string) {
      await withPgConcurrencyRetry(async () => {
        await db`UPDATE public.inference_request_logs
          SET status=499, error_code='client_aborted', error_message='Client disconnected',
            failure_kind='client_aborted',
            diagnostics=diagnostics || '{"outcome":"cancelled","client_http_status":null}'::jsonb
          WHERE request_id=${requestId} AND (billing_request_id IS NULL OR billing_request_id=request_id) AND status BETWEEN 200 AND 299
            AND diagnostics->>'client_transport'='http'
            AND diagnostics->>'business_output' IS DISTINCT FROM 'true'`;
      });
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

export function generationResponseIdDigest(id: string): string {
  return createHash("sha256").update(id, "utf16le").digest("hex");
}

export function createInferenceRequestLogReader(db: SQL) {
  return {
    async diagnostics(requestId: string) {
      const [[log], attempts] = await Promise.all([
        db<
          Pick<
            InferenceRequestLog,
            "request_id" | "status" | "error_code" | "error_message" | "attempts" | "diagnostics"
          >[]
        >`
          SELECT request_id, status, error_code, error_message, attempts, diagnostics
          FROM public.inference_request_logs WHERE request_id = ${requestId}::uuid`,
        db<{ attempt_id: string; details: InferenceAttemptDiagnostic }[]>`
          SELECT attempt_id, details FROM public.inference_attempt_diagnostics WHERE request_id = ${requestId}::uuid`,
      ]);
      const detailed = new Map(
        attempts.map(({ attempt_id, details }) => [attempt_id, { attempt_id, ...details }]),
      );
      for (const [index, attempt] of (log?.attempts ?? []).entries()) {
        if (detailed.has(attempt.id)) continue;
        detailed.set(attempt.id, {
          attempt_id: attempt.id,
          order: index + 1,
          channel: attempt.channel,
          ...(attempt.status !== null && { upstream_status: attempt.status }),
          ...(attempt.error_code && {
            legacy_error: {
              code: attempt.error_code,
              ...(attempt.error_message && { message: attempt.error_message }),
            },
          }),
        });
      }
      const request = log
        ? {
            request_id: log.request_id,
            status: log.status,
            error_code: log.error_code,
            error_message: log.error_message,
            ...log.diagnostics,
          }
        : null;
      return request || detailed.size
        ? {
            request,
            attempts: [...detailed.values()].sort((left, right) => left.order - right.order),
          }
        : null;
    },

    async list(query: InferenceRequestLogQuery, user?: RequestLogUserScope) {
      const {
        limit,
        request_id,
        billing_account_id,
        enterprise_member_id,
        model,
        channel,
        channel_id,
        failure_kind,
        failed_channel_id,
        tag,
        outcome,
        before_started_at,
        before_request_id,
      } = query;
      const requestKey = db`COALESCE(log.api_key_id, hold.api_key_id, charge.api_key_id)`;
      const identityJoins = db`
        LEFT JOIN public.billing_holds hold ON
          hold.request_id = COALESCE(log.billing_request_id, log.request_id) AND hold.billing_account_id = log.billing_account_id
        LEFT JOIN public.billing_charges charge ON
          (hold.request_id IS NULL OR (log.api_key_id IS NULL AND hold.api_key_id IS NULL))
          AND charge.request_id = COALESCE(log.billing_request_id, log.request_id) AND charge.billing_account_id = log.billing_account_id
        LEFT JOIN public.api_keys key ON key.billing_account_id = log.billing_account_id
          AND key.id = ${requestKey}
        LEFT JOIN public.enterprise_members member ON member.billing_account_id = log.billing_account_id
          AND member.id = COALESCE(log.enterprise_member_id, hold.enterprise_member_id)`;
      const userFilter = user
        ? db`AND (
            member.user_id = ${user.user_id}::uuid
            OR (member.user_id IS NULL AND EXISTS (
              SELECT 1
              FROM jsonb_to_recordset(${JSON.stringify(user.personal_keys)}::text::jsonb)
                AS personal(billing_account_id uuid, api_key_id uuid)
              WHERE personal.billing_account_id = log.billing_account_id
                AND personal.api_key_id = ${requestKey}
            ))
          )`
        : db``;
      const rows = await db<InferenceRequestLogRow[]>`
        WITH page AS (
          SELECT log.* FROM public.inference_request_logs log
          ${user ? identityJoins : db``}
          WHERE (${request_id ?? null}::uuid IS NULL OR log.request_id = ${request_id ?? null}::uuid
            OR log.billing_request_id = ${request_id ?? null}::uuid)
            AND (${billing_account_id ?? null}::uuid IS NULL OR log.billing_account_id = ${billing_account_id ?? null}::uuid)
            AND (${enterprise_member_id ?? null}::uuid IS NULL
              OR log.enterprise_member_id = ${enterprise_member_id ?? null}::uuid
              OR (log.enterprise_member_id IS NULL AND EXISTS (
                SELECT 1 FROM public.billing_holds scope_hold
                WHERE scope_hold.request_id = COALESCE(log.billing_request_id, log.request_id)
                  AND scope_hold.billing_account_id = log.billing_account_id
                  AND scope_hold.enterprise_member_id = ${enterprise_member_id ?? null}::uuid
              )))
            AND (${model ?? null}::text IS NULL OR log.model = ${model ?? null})
            AND (${channel ?? null}::text IS NULL OR log.channel = ${channel ?? null})
            AND (${channel_id ?? null}::uuid IS NULL OR log.channel_id = ${channel_id ?? null}::uuid)
            AND (${failure_kind ?? null}::text IS NULL OR log.failure_kind = ${failure_kind ?? null})
            AND (${failed_channel_id ?? null}::uuid IS NULL
              OR (log.channel_id = ${failed_channel_id ?? null}::uuid
                AND (log.error_code IS NOT NULL OR log.status >= 400))
              OR EXISTS (
                SELECT 1 FROM public.inference_attempt_diagnostics attempt
                WHERE attempt.request_id = log.request_id
                  AND attempt.details->>'channel_id' = ${failed_channel_id ?? null}
                  AND attempt.details ? 'gateway_error'
              ))
            AND (${tag ?? null}::text IS NULL OR ${tag ?? null} = ANY(log.tags))
            AND (${outcome ?? null}::text IS NULL
              OR (log.status IS NOT NULL AND
                (${outcome ?? null} = 'success') = (log.status BETWEEN 200 AND 299 AND log.error_code IS NULL)))
            AND (${before_started_at ?? null}::timestamptz IS NULL
              OR (log.started_at, log.request_id) < (${before_started_at ?? null}::timestamptz, ${before_request_id ?? null}::uuid))
            ${userFilter}
          ORDER BY log.started_at DESC, log.request_id DESC
          LIMIT ${limit + 1}
        )
        SELECT log.request_id, log.billing_request_id, log.billing_account_id,
               host(log.client_ip) AS client_ip,
               COALESCE(log.enterprise_member_id, hold.enterprise_member_id) AS enterprise_member_id,
               log.started_at, log.duration_ms, log.operation, log.model, log.channel,
               to_char(log.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_started_at,
               log.channel_id, log.failure_kind,
               log.status, log.error_code, log.error_message, log.attempts,
               log.diagnostics, COALESCE(log.billing_request_id, hold.request_id, charge.request_id) AS billing_link_id,
               CASE WHEN hold.request_id IS NOT NULL AND (log.enterprise_member_id IS NULL OR hold.enterprise_member_id=log.enterprise_member_id)
                 THEN jsonb_build_object('state',hold.state,'currency',w.currency,'heldAtoms',hold.held_atoms::text,
                   'deliveryWrite',hold.delivery_write,'deliveryReview',hold.delivery_review,'customerDeadlineAt',hold.customer_deadline_at,
                   'reconciliationReason',hold.reconciliation_reason,'charge',CASE WHEN c.id IS NOT NULL THEN
                     jsonb_build_object('customerAtoms',c.customer_atoms::text,'refundedAtoms',c.refunded_atoms::text) END)
               END AS billing_source,
               log.response_id, log.app_referer, log.app_title, log.tags,
               ${requestKey} AS api_key_id,
               key.name AS api_key_name, member.user_id AS request_user_id
        FROM page log
        ${identityJoins}
        LEFT JOIN public.wallets w ON w.id=hold.wallet_id
        LEFT JOIN public.billing_charges c ON c.request_id=hold.request_id AND c.billing_account_id=log.billing_account_id
        ORDER BY log.started_at DESC, log.request_id DESC`;
      const extra = rows.length > limit;
      if (extra) rows.pop();
      const items = rows.map(({ cursor_started_at: _cursor, billing_source, ...row }) => ({
        ...row,
        ...(billing_source && {
          billing_explanation: explainBilling(billing_source, billing_source.charge),
        }),
        started_at: row.started_at.toISOString(),
      }));
      const tail = rows.at(-1);
      return {
        items,
        next_cursor:
          extra && tail
            ? { before_started_at: tail.cursor_started_at, before_request_id: tail.request_id }
            : null,
      };
    },

    async findByResponseOrRequestId(lookupId: string, billingAccountId: string) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        lookupId,
      );
      const digest = generationResponseIdDigest(lookupId);
      const literalId = lookupId.includes("\0") ? null : lookupId;
      const rows = await db<
        {
          request_id: string;
          billing_request_id: string | null;
          channel: string | null;
          duration_ms: number;
          response_id: string | null;
          matched_digest: boolean | null;
          app_referer: string | null;
          app_title: string | null;
          tags: string[];
          enterprise_member_id: string | null;
          status: number | null;
        }[]
      >`
        SELECT request_id, billing_request_id, channel, duration_ms, response_id,
               response_id_digest = ${digest} AS matched_digest,
               app_referer, app_title, tags, enterprise_member_id, status
        FROM public.inference_request_logs
        WHERE billing_account_id = ${billingAccountId}::uuid
          AND (
            response_id = ${literalId} OR response_id_digest = ${digest}
            OR (${isUuid} AND (request_id = ${isUuid ? lookupId : null}::uuid OR billing_request_id = ${isUuid ? lookupId : null}::uuid))
          )
        ORDER BY CASE WHEN response_id = ${literalId} OR response_id_digest = ${digest} THEN 0 ELSE 1 END,
                 started_at DESC
        LIMIT 1`;
      if (!rows[0]) return null;
      const { matched_digest, ...row } = rows[0];
      if (matched_digest) row.response_id = lookupId;
      return row;
    },
  };
}

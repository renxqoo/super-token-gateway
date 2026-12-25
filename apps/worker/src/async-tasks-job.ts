import {
  reconcileAsyncTaskRefund,
  type QuotaGuard,
  type ReconcileAsyncTaskRefundResult,
} from "@gateway/billing";
import { readBounded } from "@gateway/contracts";
import {
  loadCompiledPricingPlan,
  type AsyncTaskOperation,
  type AsyncTaskStatus,
  type ChannelRoutingPolicy,
} from "@gateway/db";
import {
  buildAsyncTaskStatusUrl,
  classifyAsyncTaskPollResponse,
  resolveChannelProvider,
} from "@gateway/providers";
import {
  VertexTokens,
  createTransport,
  decryptWithKeyring,
  signUpstreamRequest,
  type EncryptionKeyring,
} from "@gateway/runtime";
import type { SQL } from "bun";
import {
  ISO_US_FMT,
  maybeCalibrateSucceededTask,
  parseAsyncRoutingPolicy,
  type CalibrationCandidateRow,
} from "./async-tasks-calibration.ts";

export { reconcileAsyncTaskRefund, type ReconcileAsyncTaskRefundResult };

export type AsyncTasksTransport = ReturnType<typeof createTransport>;

export type AsyncTasksJobOptions = {
  readonly quotaGuard: QuotaGuard | null;
  readonly keyring?: EncryptionKeyring | null | undefined;
  readonly transport?: AsyncTasksTransport | undefined;
  readonly vertexTokens?: VertexTokens | undefined;
  readonly allowPrivateUpstream?: boolean | undefined;
  readonly privateUpstreamCidrs?: readonly string[] | undefined;
  readonly pollTimeoutMs?: number | undefined;
  readonly asyncTaskMaxAgeMs?: number | undefined;
  readonly pollBatchLimit?: number | undefined;
  readonly calibrateBatchLimit?: number | undefined;
  readonly refundBatchLimit?: number | undefined;
  readonly nowMs?: (() => number) | undefined;
};

export type AsyncTasksJobSummary = {
  readonly tasksPolled: number;
  readonly tasksUpdated: number;
  readonly tasksTimedOut: number;
  readonly tasksCalibrated: number;
  readonly tasksRefunded: number;
  readonly refundedAtomsTotal: bigint;
  readonly tasksReconciled: number;
};

type ActiveTaskPollRow = {
  id: string;
  organization_id?: string;
  charge_id?: string | null;
  model_public_id?: string;
  operation?: AsyncTaskOperation;
  request_pricing_context?: Record<string, unknown> | string | null;
  created_at?: string;
  status: AsyncTaskStatus;
  channel_id: string;
  channel_key_id: string;
  upstream_task_id: string;
  provider_preset: string;
  base_url: string;
  cost_multiplier_bps?: number;
  routing_policy: ChannelRoutingPolicy | string | null;
  encrypted_secret: string;
};

type PendingRefundTaskRow = {
  id: string;
};

const DEFAULT_ASYNC_TASK_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

async function touchAsyncTaskUpdatedAt(db: SQL, taskId: string): Promise<void> {
  await db`
    UPDATE public.async_tasks
    SET updated_at = now()
    WHERE id = ${taskId}::uuid
      AND status IN ('QUEUED', 'PROCESSING')
  `;
}

export async function runAsyncTasksJob(
  db: SQL,
  options: AsyncTasksJobOptions,
): Promise<AsyncTasksJobSummary> {
  const nowFn = options.nowMs ?? (() => Date.now());
  const pollBatchLimit = Math.max(1, Math.min(200, Math.trunc(options.pollBatchLimit ?? 50)));
  const calibrateBatchLimit = Math.max(
    1,
    Math.min(200, Math.trunc(options.calibrateBatchLimit ?? 50)),
  );
  const refundBatchLimit = Math.max(1, Math.min(200, Math.trunc(options.refundBatchLimit ?? 100)));
  const pollTimeoutMs = Math.max(500, Math.trunc(options.pollTimeoutMs ?? 10_000));
  const asyncTaskMaxAgeMs = Math.max(
    1_000,
    Math.trunc(options.asyncTaskMaxAgeMs ?? DEFAULT_ASYNC_TASK_MAX_AGE_MS),
  );

  let tasksPolled = 0;
  let tasksUpdated = 0;
  let tasksCalibrated = 0;
  const calibrationCandidates = new Map<string, CalibrationCandidateRow>();

  if (options.keyring) {
    const activeRows = await db<ActiveTaskPollRow[]>`
      SELECT
        t.id,
        t.organization_id,
        t.charge_id,
        t.model_public_id,
        t.operation,
        t.request_pricing_context,
        to_char(t.created_at AT TIME ZONE 'UTC', ${ISO_US_FMT}) AS created_at,
        t.status,
        t.channel_id,
        t.channel_key_id,
        t.upstream_task_id,
        c.provider_preset,
        c.base_url,
        c.cost_multiplier_bps,
        c.routing_policy,
        k.encrypted_secret
      FROM public.async_tasks t
      JOIN public.channels c ON c.id = t.channel_id
      JOIN public.channel_keys k ON k.id = t.channel_key_id
      WHERE t.status IN ('QUEUED', 'PROCESSING')
        AND t.upstream_task_id IS NOT NULL
      ORDER BY t.updated_at ASC, t.id ASC
      LIMIT ${pollBatchLimit}
    `;

    if (activeRows.length > 0) {
      const ownsTransport = !options.transport;
      const transport = options.transport ?? createTransport(16);
      const vertexTokens = options.vertexTokens ?? new VertexTokens();
      try {
        for (const row of activeRows) {
          let secret: string;
          try {
            secret = decryptWithKeyring(
              row.encrypted_secret,
              options.keyring,
              `channel_key:${row.channel_id}:${row.channel_key_id}`,
            );
          } catch {
            await touchAsyncTaskUpdatedAt(db, row.id);
            continue;
          }
          const resolved = resolveChannelProvider(row.provider_preset, {
            base_url: row.base_url,
            routing_policy: parseAsyncRoutingPolicy(row.routing_policy),
          });
          if (!resolved) {
            await touchAsyncTaskUpdatedAt(db, row.id);
            continue;
          }
          const config = resolved.provider.config;
          let url: URL;
          try {
            url = buildAsyncTaskStatusUrl(
              resolved.baseUrl,
              config,
              row.upstream_task_id,
              row.operation ?? "videos",
            );
          } catch {
            await touchAsyncTaskUpdatedAt(db, row.id);
            continue;
          }
          if (url.origin !== new URL(resolved.baseUrl).origin) {
            await touchAsyncTaskUpdatedAt(db, row.id);
            continue;
          }

          const headers = new Headers({ accept: "application/json" });
          if (config.extra_headers) {
            for (const [k, v] of Object.entries(config.extra_headers)) {
              headers.set(k, v);
            }
          }

          const controller = new AbortController();
          const timer = setTimeout(
            () => controller.abort(new Error("poll_timeout")),
            pollTimeoutMs,
          );
          timer.unref();
          let rawBody: Record<string, unknown> | null = null;
          try {
            await signUpstreamRequest({
              auth: config.auth,
              secret,
              method: "GET",
              url,
              headers,
              body: new Uint8Array(0),
              vertexTokens,
              signal: controller.signal,
            });
            tasksPolled += 1;
            const res = await transport.fetchFast(
              url,
              {
                method: "GET",
                headers: Object.fromEntries(headers.entries()),
                signal: controller.signal,
                dispatchDeadline: performance.now() + pollTimeoutMs,
              },
              options.allowPrivateUpstream ?? false,
              options.privateUpstreamCidrs ?? [],
            );
            const status = res.fast ? res.status : res.response.status;
            const bytes = res.fast
              ? res.body
              : await readBounded(res.response.body, 1_048_576, controller.signal);
            if (status >= 200 && status < 300) {
              const parsed: unknown = JSON.parse(utf8Decoder.decode(bytes));
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                rawBody = parsed as Record<string, unknown>;
              }
            }
          } catch {
            rawBody = null;
          } finally {
            clearTimeout(timer);
          }

          if (!rawBody) {
            await touchAsyncTaskUpdatedAt(db, row.id);
            continue;
          }
          const classification = classifyAsyncTaskPollResponse(rawBody, config);
          if (!classification) {
            await touchAsyncTaskUpdatedAt(db, row.id);
            continue;
          }

          const nowIso = new Date(nowFn()).toISOString();
          if (classification.status === "SUCCEEDED") {
            const updated = await db<{ id: string }[]>`
              UPDATE public.async_tasks
              SET
                status = 'SUCCEEDED',
                refund_eligibility = 'NOT_APPLICABLE',
                result_json = ${db.json(rawBody)},
                completed_at = COALESCE(completed_at, ${nowIso}::timestamptz),
                updated_at = now()
              WHERE id = ${row.id}::uuid
                AND status IN ('QUEUED', 'PROCESSING')
              RETURNING id
            `;
            if (updated.length > 0) {
              tasksUpdated += 1;
              if (row.organization_id && row.charge_id && row.model_public_id && row.operation) {
                calibrationCandidates.set(row.id, {
                  id: row.id,
                  organization_id: row.organization_id,
                  channel_id: row.channel_id,
                  channel_key_id: row.channel_key_id,
                  charge_id: row.charge_id,
                  model_public_id: row.model_public_id,
                  operation: row.operation,
                  result_json: rawBody,
                  request_pricing_context: row.request_pricing_context,
                  created_at: row.created_at ?? nowIso,
                  cost_multiplier_bps: row.cost_multiplier_bps ?? 10_000,
                  routing_policy: row.routing_policy,
                });
              }
            }
          } else if (classification.status === "CANCELLED") {
            const updated = await db<{ id: string }[]>`
              UPDATE public.async_tasks
              SET
                status = 'CANCELLED',
                failure_category = CASE WHEN user_cancelled THEN 'USER_CANCELLED' ELSE failure_category END,
                refund_eligibility = CASE WHEN user_cancelled THEN 'DENIED_USER_CANCELLED' ELSE refund_eligibility END,
                result_json = ${db.json(rawBody)},
                completed_at = COALESCE(completed_at, ${nowIso}::timestamptz),
                updated_at = now()
              WHERE id = ${row.id}::uuid
                AND status IN ('QUEUED', 'PROCESSING')
              RETURNING id
            `;
            if (updated.length > 0) tasksUpdated += 1;
          } else if (classification.status === "FAILED") {
            const updated = await db<{ id: string }[]>`
              UPDATE public.async_tasks
              SET
                status = 'FAILED',
                failure_category = ${classification.failureCategory},
                upstream_billed = ${classification.upstreamBilled},
                result_json = ${db.json(rawBody)},
                completed_at = COALESCE(completed_at, ${nowIso}::timestamptz),
                updated_at = now()
              WHERE id = ${row.id}::uuid
                AND status IN ('QUEUED', 'PROCESSING')
              RETURNING id
            `;
            if (updated.length > 0) tasksUpdated += 1;
          } else if (classification.status !== row.status) {
            const updated = await db<{ id: string }[]>`
              UPDATE public.async_tasks
              SET
                status = ${classification.status},
                result_json = ${db.json(rawBody)},
                updated_at = now()
              WHERE id = ${row.id}::uuid
                AND status IN ('QUEUED', 'PROCESSING')
              RETURNING id
            `;
            if (updated.length > 0) tasksUpdated += 1;
          } else {
            await touchAsyncTaskUpdatedAt(db, row.id);
          }
        }
      } finally {
        if (ownsTransport) transport.close();
      }
    }
  }

  const timeoutNowMs = nowFn();
  const timeoutCutoffIso = new Date(timeoutNowMs - asyncTaskMaxAgeMs).toISOString();
  const timeoutNowIso = new Date(timeoutNowMs).toISOString();
  const timedOutRows = await db<{ id: string }[]>`
    UPDATE public.async_tasks
    SET
      status = 'FAILED',
      failure_category = 'TIMEOUT',
      completed_at = COALESCE(completed_at, ${timeoutNowIso}::timestamptz),
      updated_at = now()
    WHERE id IN (
      SELECT id
      FROM public.async_tasks
      WHERE status IN ('QUEUED', 'PROCESSING')
        AND created_at < ${timeoutCutoffIso}::timestamptz
      ORDER BY created_at ASC, id ASC
      LIMIT ${refundBatchLimit}
    )
      AND status IN ('QUEUED', 'PROCESSING')
    RETURNING id
  `;
  const tasksTimedOut = timedOutRows.length;
  tasksUpdated += tasksTimedOut;

  const uncalibratedRows = await db<CalibrationCandidateRow[]>`
    SELECT
      t.id,
      t.organization_id,
      t.channel_id,
      t.channel_key_id,
      t.charge_id,
      t.model_public_id,
      t.operation,
      t.result_json,
      t.request_pricing_context,
      to_char(t.created_at AT TIME ZONE 'UTC', ${ISO_US_FMT}) AS created_at,
      o.settlement_currency,
      o.customer_group_id,
      c.cost_multiplier_bps,
      c.routing_policy
    FROM public.async_tasks t
    JOIN public.organizations o ON o.id = t.organization_id
    LEFT JOIN public.channels c ON c.id = t.channel_id
    WHERE t.status = 'SUCCEEDED'
      AND t.charge_id IS NOT NULL
      AND t.result_json IS NOT NULL
      AND NOT (t.result_json ? 'billing_calibration')
    ORDER BY t.updated_at ASC, t.id ASC
    LIMIT ${calibrateBatchLimit}
  `;
  for (const row of uncalibratedRows) {
    calibrationCandidates.set(row.id, row);
  }

  if (calibrationCandidates.size > 0) {
    const loadedPlan = await loadCompiledPricingPlan(db);
    for (const candidate of calibrationCandidates.values()) {
      try {
        const calibrated = await maybeCalibrateSucceededTask(
          db,
          options.quotaGuard,
          candidate,
          nowFn(),
          loadedPlan,
        );
        if (calibrated) tasksCalibrated += 1;
      } catch (error) {
        console.error(
          JSON.stringify({
            service: "worker",
            event: "async_task_calibration_failed",
            task_id: candidate.id,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
  }

  const pendingRefundRows = await db<PendingRefundTaskRow[]>`
    SELECT id
    FROM public.async_tasks
    WHERE status IN ('FAILED', 'CANCELLED', 'SUCCEEDED')
      AND refund_eligibility = 'PENDING'
    ORDER BY updated_at ASC, id ASC
    LIMIT ${refundBatchLimit}
  `;

  const refundTaskIds = new Set<string>();
  for (const row of timedOutRows) refundTaskIds.add(row.id);
  for (const row of pendingRefundRows) refundTaskIds.add(row.id);

  let tasksRefunded = 0;
  let refundedAtomsTotal = 0n;
  let tasksReconciled = 0;

  for (const taskId of refundTaskIds) {
    try {
      const res = await reconcileAsyncTaskRefund(db, options.quotaGuard, taskId);
      if (res) {
        tasksReconciled += 1;
        if (res.refunded) {
          tasksRefunded += 1;
          refundedAtomsTotal += res.refundedAtoms;
        }
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          service: "worker",
          event: "async_task_refund_failed",
          task_id: taskId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  return {
    tasksPolled,
    tasksUpdated,
    tasksTimedOut,
    tasksCalibrated,
    tasksRefunded,
    refundedAtomsTotal,
    tasksReconciled,
  };
}

import {
  reconcileAsyncTaskRefund,
  type QuotaGuard,
  type ReconcileAsyncTaskRefundResult,
} from "@gateway/billing";
import { readBounded } from "@gateway/contracts";
import type { AsyncTaskStatus, ChannelRoutingPolicy } from "@gateway/db";
import {
  buildAsyncTaskStatusUrl,
  classifyAsyncTaskPollResponse,
  resolveChannelProvider,
} from "@gateway/providers";
import { createTransport, decryptWithKeyring, type EncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";

export { reconcileAsyncTaskRefund, type ReconcileAsyncTaskRefundResult };

export type AsyncTasksJobOptions = {
  readonly quotaGuard: QuotaGuard | null;
  readonly keyring?: EncryptionKeyring | null | undefined;
  readonly allowPrivateUpstream?: boolean | undefined;
  readonly privateUpstreamCidrs?: readonly string[] | undefined;
  readonly pollTimeoutMs?: number | undefined;
  readonly pollBatchLimit?: number | undefined;
  readonly refundBatchLimit?: number | undefined;
  readonly nowMs?: (() => number) | undefined;
};

export type AsyncTasksJobSummary = {
  readonly tasksPolled: number;
  readonly tasksUpdated: number;
  readonly tasksRefunded: number;
  readonly refundedAtomsTotal: bigint;
  readonly tasksReconciled: number;
};

type ActiveTaskPollRow = {
  id: string;
  status: AsyncTaskStatus;
  channel_id: string;
  channel_key_id: string;
  upstream_task_id: string;
  provider_preset: string;
  base_url: string;
  routing_policy: ChannelRoutingPolicy | string | null;
  encrypted_secret: string;
};

type PendingRefundTaskRow = {
  id: string;
};

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function parseRoutingPolicy(raw: ChannelRoutingPolicy | string | null): ChannelRoutingPolicy {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as ChannelRoutingPolicy)
        : {};
    } catch {
      return {};
    }
  }
  return raw;
}

function buildPollRequest(
  row: ActiveTaskPollRow,
  secret: string,
): {
  url: URL;
  headers: Record<string, string>;
  config: NonNullable<ReturnType<typeof resolveChannelProvider>>["provider"]["config"];
} | null {
  const resolved = resolveChannelProvider(row.provider_preset, {
    base_url: row.base_url,
    routing_policy: parseRoutingPolicy(row.routing_policy),
  });
  if (!resolved) return null;
  const config = resolved.provider.config;
  const url = buildAsyncTaskStatusUrl(resolved.baseUrl, config, row.upstream_task_id);
  if (url.origin !== new URL(resolved.baseUrl).origin) return null;
  const headers: Record<string, string> = {
    accept: "application/json",
    ...config.extra_headers,
  };
  const auth = config.auth;
  switch (auth.scheme) {
    case "none":
      return { url, headers, config };
    case "bearer":
      if (secret) headers.authorization = `Bearer ${secret}`;
      return { url, headers, config };
    case "header":
      if (secret) headers[auth.header_name] = `${auth.prefix ?? ""}${secret}`;
      return { url, headers, config };
    case "query":
      if (secret) url.searchParams.set(auth.param_name, secret);
      return { url, headers, config };
    case "azure_key":
      if (secret && !secret.startsWith("{")) {
        headers["api-key"] = secret;
        if (auth.default_api_version) {
          url.searchParams.set("api-version", auth.default_api_version);
        }
        return { url, headers, config };
      }
      return null;
    default:
      return null;
  }
}

export async function runAsyncTasksJob(
  db: SQL,
  options: AsyncTasksJobOptions,
): Promise<AsyncTasksJobSummary> {
  const nowFn = options.nowMs ?? (() => Date.now());
  const pollBatchLimit = Math.max(1, Math.min(200, Math.trunc(options.pollBatchLimit ?? 50)));
  const refundBatchLimit = Math.max(1, Math.min(200, Math.trunc(options.refundBatchLimit ?? 100)));
  const pollTimeoutMs = Math.max(500, Math.trunc(options.pollTimeoutMs ?? 10_000));

  let tasksPolled = 0;
  let tasksUpdated = 0;

  if (options.keyring) {
    const activeRows = await db<ActiveTaskPollRow[]>`
      SELECT
        t.id,
        t.status,
        t.channel_id,
        t.channel_key_id,
        t.upstream_task_id,
        c.provider_preset,
        c.base_url,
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
      const transport = createTransport(16);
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
            continue;
          }
          const target = buildPollRequest(row, secret);
          if (!target) continue;
          tasksPolled += 1;

          const controller = new AbortController();
          const timer = setTimeout(
            () => controller.abort(new Error("poll_timeout")),
            pollTimeoutMs,
          );
          timer.unref();
          let rawBody: Record<string, unknown> | null = null;
          try {
            const res = await transport.fetchFast(
              target.url,
              {
                method: "GET",
                headers: target.headers,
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

          if (!rawBody) continue;
          const classification = classifyAsyncTaskPollResponse(rawBody, target.config);
          if (!classification) continue;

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
            if (updated.length > 0) tasksUpdated += 1;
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
          }
        }
      } finally {
        transport.close();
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

  let tasksRefunded = 0;
  let refundedAtomsTotal = 0n;
  let tasksReconciled = 0;

  for (const row of pendingRefundRows) {
    try {
      const res = await reconcileAsyncTaskRefund(db, options.quotaGuard, row.id);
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
          task_id: row.id,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  return {
    tasksPolled,
    tasksUpdated,
    tasksRefunded,
    refundedAtomsTotal,
    tasksReconciled,
  };
}

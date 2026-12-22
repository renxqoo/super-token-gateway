import { parseProviderJson } from "@gateway/ai";
import { object } from "@gateway/ai/values";
import {
  parseAsyncTaskUuid,
  reconcileAsyncTaskRefund,
  type AsyncTaskRecord,
} from "@gateway/billing";
import { GatewayError, publicInferencePaths, readBounded } from "@gateway/contracts";
import type { AsyncTaskStatus } from "@gateway/db";
import {
  buildAsyncTaskCancelUrl,
  buildAsyncTaskStatusUrl,
  classifyAsyncTaskPollResponse,
  resolveChannelProvider,
} from "@gateway/providers";
import { decryptWithKeyring } from "@gateway/runtime";
import type { Hono } from "hono";
import { formatPublicAsyncTask, normalizeAsyncTaskRecord } from "./async-tasks-store.ts";
import { authenticateRequest } from "./auth.ts";
import { createKeySigner } from "./inference/ai.ts";
import type { GatewayDeps } from "./inference/types.ts";
import { formatErrorResponse } from "./proxy.ts";

const VALID_STATUSES = new Set<AsyncTaskStatus>([
  "QUEUED",
  "PROCESSING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
]);
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

type RawAsyncTaskRow = Omit<AsyncTaskRecord, "result_json"> & {
  result_json: Record<string, unknown> | string | null;
};

type ChannelKeyLookupRow = {
  provider_preset: string;
  base_url: string;
  routing_policy: Record<string, unknown> | string | null;
  encrypted_secret: string;
};

function parseRoutingPolicy(raw: Record<string, unknown> | string | null): {
  extra_headers?: Record<string, string>;
} {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as { extra_headers?: Record<string, string> })
        : {};
    } catch {
      return {};
    }
  }
  return raw as { extra_headers?: Record<string, string> };
}

async function resolveTaskUpstreamContext(
  deps: GatewayDeps,
  task: AsyncTaskRecord,
): Promise<{
  baseUrl: string;
  config: NonNullable<ReturnType<typeof resolveChannelProvider>>["provider"]["config"];
  secret: string;
} | null> {
  if (!task.channel_id || !task.channel_key_id || !task.upstream_task_id) return null;
  const snapshot = deps.snapshotStore.get();
  const cachedChannel = snapshot.channelsById.get(task.channel_id);
  const cachedKey = cachedChannel?.keys.find((k) => k.id === task.channel_key_id);
  if (cachedChannel && cachedKey) {
    return {
      baseUrl: cachedChannel.baseUrl,
      config: cachedChannel.resolvedProvider.provider.config,
      secret: cachedKey.secret,
    };
  }
  const [row] = await deps.db<ChannelKeyLookupRow[]>`
    SELECT c.provider_preset, c.base_url, c.routing_policy, k.encrypted_secret
    FROM public.channels c
    JOIN public.channel_keys k ON k.channel_id = c.id
    WHERE c.id = ${task.channel_id}::uuid
      AND k.id = ${task.channel_key_id}::uuid
    LIMIT 1
  `;
  if (!row) return null;
  const resolved = resolveChannelProvider(row.provider_preset, {
    base_url: row.base_url,
    routing_policy: parseRoutingPolicy(row.routing_policy),
  });
  if (!resolved) return null;
  try {
    const secret = decryptWithKeyring(
      row.encrypted_secret,
      deps.config.encryptionKeyring,
      `channel_key:${task.channel_id}:${task.channel_key_id}`,
    );
    return {
      baseUrl: resolved.baseUrl,
      config: resolved.provider.config,
      secret,
    };
  } catch {
    return null;
  }
}

async function pollTaskFromUpstream(
  deps: GatewayDeps,
  task: AsyncTaskRecord,
  signal: AbortSignal,
): Promise<AsyncTaskRecord> {
  if (task.status !== "QUEUED" && task.status !== "PROCESSING") return task;
  const upstreamCtx = await resolveTaskUpstreamContext(deps, task);
  if (!upstreamCtx || !task.upstream_task_id) return task;

  const url = buildAsyncTaskStatusUrl(
    upstreamCtx.baseUrl,
    upstreamCtx.config,
    task.upstream_task_id,
  );
  if (url.origin !== new URL(upstreamCtx.baseUrl).origin) return task;

  const headers = new Headers({ accept: "application/json" });
  if (upstreamCtx.config.extra_headers) {
    for (const [k, v] of Object.entries(upstreamCtx.config.extra_headers)) {
      headers.set(k, v);
    }
  }
  const signer = createKeySigner(upstreamCtx.secret, deps.vertexTokens);
  const timeoutSignal = AbortSignal.timeout(Math.min(deps.config.connectTimeoutMs, 15_000));
  const combinedSignal = AbortSignal.any([signal, timeoutSignal]);
  await signer.sign(
    upstreamCtx.config.auth,
    { method: "GET", url, headers, body: new Uint8Array(0) },
    combinedSignal,
  );

  let rawBody: Record<string, unknown> | null = null;
  try {
    const res = await deps.transport.fetchFast(
      url,
      {
        method: "GET",
        headers: Object.fromEntries(headers.entries()),
        signal: combinedSignal,
        dispatchDeadline: performance.now() + deps.config.connectTimeoutMs,
      },
      deps.config.allowPrivateUpstream,
      deps.config.privateUpstreamCidrs,
    );
    const status = res.fast ? res.status : res.response.status;
    const bytes = res.fast
      ? res.body
      : await readBounded(
          res.response.body,
          Math.min(deps.config.maxBodyBytes, 1_048_576),
          combinedSignal,
        );
    if (status < 200 || status >= 300) return task;
    rawBody = object(parseProviderJson(utf8Decoder.decode(bytes)));
  } catch {
    return task;
  }

  const classification = classifyAsyncTaskPollResponse(rawBody, upstreamCtx.config);
  if (!classification) return task;

  const nowIso = new Date(deps.nowMs()).toISOString();
  if (classification.status === "SUCCEEDED") {
    const [updated] = await deps.db<RawAsyncTaskRow[]>`
      UPDATE public.async_tasks
      SET
        status = 'SUCCEEDED',
        refund_eligibility = 'NOT_APPLICABLE',
        result_json = ${deps.db.json(rawBody)},
        completed_at = COALESCE(completed_at, ${nowIso}::timestamptz),
        updated_at = now()
      WHERE id = ${task.id}::uuid
        AND status IN ('QUEUED', 'PROCESSING')
      RETURNING
        id, request_id, charge_id, organization_id, api_key_id,
        channel_id, channel_key_id, model_public_id, operation,
        upstream_task_id, status, user_cancelled, upstream_billed,
        failure_category, refund_eligibility, refund_tx_id, result_json,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
        to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
    `;
    return updated ? normalizeAsyncTaskRecord(updated) : task;
  }

  if (classification.status === "CANCELLED") {
    const [updated] = await deps.db<RawAsyncTaskRow[]>`
      UPDATE public.async_tasks
      SET
        status = 'CANCELLED',
        failure_category = CASE WHEN user_cancelled THEN 'USER_CANCELLED' ELSE failure_category END,
        refund_eligibility = CASE WHEN user_cancelled THEN 'DENIED_USER_CANCELLED' ELSE refund_eligibility END,
        result_json = ${deps.db.json(rawBody)},
        completed_at = COALESCE(completed_at, ${nowIso}::timestamptz),
        updated_at = now()
      WHERE id = ${task.id}::uuid
        AND status IN ('QUEUED', 'PROCESSING')
      RETURNING
        id, request_id, charge_id, organization_id, api_key_id,
        channel_id, channel_key_id, model_public_id, operation,
        upstream_task_id, status, user_cancelled, upstream_billed,
        failure_category, refund_eligibility, refund_tx_id, result_json,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
        to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
    `;
    return updated ? normalizeAsyncTaskRecord(updated) : task;
  }

  if (classification.status === "FAILED") {
    const [updated] = await deps.db<RawAsyncTaskRow[]>`
      UPDATE public.async_tasks
      SET
        status = 'FAILED',
        failure_category = ${classification.failureCategory},
        upstream_billed = ${classification.upstreamBilled},
        result_json = ${deps.db.json(rawBody)},
        completed_at = COALESCE(completed_at, ${nowIso}::timestamptz),
        updated_at = now()
      WHERE id = ${task.id}::uuid
        AND status IN ('QUEUED', 'PROCESSING')
      RETURNING
        id, request_id, charge_id, organization_id, api_key_id,
        channel_id, channel_key_id, model_public_id, operation,
        upstream_task_id, status, user_cancelled, upstream_billed,
        failure_category, refund_eligibility, refund_tx_id, result_json,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
        to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
    `;
    const failedTask = updated ? normalizeAsyncTaskRecord(updated) : task;
    const reconciled = await reconcileAsyncTaskRefund(deps.db, deps.quotaGuard, failedTask.id);
    return reconciled ? reconciled.task : failedTask;
  }

  const [updated] = await deps.db<RawAsyncTaskRow[]>`
    UPDATE public.async_tasks
    SET
      status = ${classification.status},
      result_json = ${deps.db.json(rawBody)},
      updated_at = now()
    WHERE id = ${task.id}::uuid
      AND status IN ('QUEUED', 'PROCESSING')
    RETURNING
      id, request_id, charge_id, organization_id, api_key_id,
      channel_id, channel_key_id, model_public_id, operation,
      upstream_task_id, status, user_cancelled, upstream_billed,
      failure_category, refund_eligibility, refund_tx_id, result_json,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
      to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
      to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
  `;
  return updated ? normalizeAsyncTaskRecord(updated) : task;
}

async function sendBestEffortUpstreamCancel(
  deps: GatewayDeps,
  task: AsyncTaskRecord,
  signal: AbortSignal,
): Promise<void> {
  const upstreamCtx = await resolveTaskUpstreamContext(deps, task);
  if (!upstreamCtx || !task.upstream_task_id) return;
  const url = buildAsyncTaskCancelUrl(
    upstreamCtx.baseUrl,
    upstreamCtx.config,
    task.upstream_task_id,
  );
  if (url.origin !== new URL(upstreamCtx.baseUrl).origin) return;
  try {
    const headers = new Headers({ accept: "application/json" });
    if (upstreamCtx.config.extra_headers) {
      for (const [k, v] of Object.entries(upstreamCtx.config.extra_headers)) {
        headers.set(k, v);
      }
    }
    const signer = createKeySigner(upstreamCtx.secret, deps.vertexTokens);
    const timeoutSignal = AbortSignal.timeout(Math.min(deps.config.connectTimeoutMs, 5_000));
    const combinedSignal = AbortSignal.any([signal, timeoutSignal]);
    await signer.sign(
      upstreamCtx.config.auth,
      { method: "POST", url, headers, body: new Uint8Array(0) },
      combinedSignal,
    );
    const res = await deps.transport.fetchFast(
      url,
      {
        method: "POST",
        headers: Object.fromEntries(headers.entries()),
        signal: combinedSignal,
        dispatchDeadline: performance.now() + Math.min(deps.config.connectTimeoutMs, 5_000),
      },
      deps.config.allowPrivateUpstream,
      deps.config.privateUpstreamCidrs,
    );
    if (!res.fast) {
      void res.response.body?.cancel().catch(() => undefined);
    }
  } catch {
    void 0;
  }
}

export function registerAsyncTaskRoutes(app: Hono, deps: GatewayDeps): void {
  const { db, config, apiKeyCache, quotaGuard } = deps;
  const videosPath = publicInferencePaths.videos;

  app.get(videosPath, async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const apiKey = await authenticateRequest({
        headers: c.req.raw.headers,
        url: new URL(c.req.url),
        keyPepper: config.keyPepper,
        apiKeyCache,
        quotaGuard,
        checkRevocationNow: true,
      });
      const rawStatus = c.req.query("status")?.trim();
      const statusFilter = rawStatus ? (rawStatus.toUpperCase() as AsyncTaskStatus) : null;
      if (statusFilter && !VALID_STATUSES.has(statusFilter)) {
        throw new GatewayError(400, "invalid_request", `Invalid async task status: ${rawStatus}`);
      }
      const modelFilter = c.req.query("model")?.trim() || null;
      const rawLimit = Number(c.req.query("limit") ?? "20");
      const limit = Number.isFinite(rawLimit)
        ? Math.min(100, Math.max(1, Math.trunc(rawLimit)))
        : 20;
      const rawOffset = Number(c.req.query("offset") ?? "0");
      const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.trunc(rawOffset)) : 0;

      if (apiKey.allowedModels !== null && apiKey.allowedModels.length === 0) {
        return c.json({ object: "list", data: [], total: 0 });
      }
      const allowedModelsArr =
        apiKey.allowedModels !== null ? db.array([...apiKey.allowedModels], "TEXT") : null;

      const [rows, countRows] = await Promise.all([
        db<RawAsyncTaskRow[]>`
          SELECT
            id, request_id, charge_id, organization_id, api_key_id,
            channel_id, channel_key_id, model_public_id, operation,
            upstream_task_id, status, user_cancelled, upstream_billed,
            failure_category, refund_eligibility, refund_tx_id, result_json,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
            to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
          FROM public.async_tasks
          WHERE organization_id = ${apiKey.organizationId}::uuid
            AND operation = 'videos'
            AND (${statusFilter}::text IS NULL OR status = ${statusFilter})
            AND (${modelFilter}::text IS NULL OR model_public_id = ${modelFilter})
            AND (${allowedModelsArr}::text[] IS NULL OR model_public_id = ANY(${allowedModelsArr}::text[]))
          ORDER BY created_at DESC, id DESC
          LIMIT ${limit}
          OFFSET ${offset}
        `,
        db<{ total: string }[]>`
          SELECT count(*)::text AS total
          FROM public.async_tasks
          WHERE organization_id = ${apiKey.organizationId}::uuid
            AND operation = 'videos'
            AND (${statusFilter}::text IS NULL OR status = ${statusFilter})
            AND (${modelFilter}::text IS NULL OR model_public_id = ${modelFilter})
            AND (${allowedModelsArr}::text[] IS NULL OR model_public_id = ANY(${allowedModelsArr}::text[]))
        `,
      ]);

      return c.json({
        object: "list",
        data: rows.map((row) => formatPublicAsyncTask(normalizeAsyncTaskRecord(row))),
        total: Number(countRows[0]?.total ?? "0"),
      });
    } catch (error) {
      return formatErrorResponse("videos", error, requestId);
    }
  });

  app.get(`${videosPath}/:taskId`, async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const apiKey = await authenticateRequest({
        headers: c.req.raw.headers,
        url: new URL(c.req.url),
        keyPepper: config.keyPepper,
        apiKeyCache,
        quotaGuard,
        checkRevocationNow: true,
      });
      const taskUuid = parseAsyncTaskUuid(c.req.param("taskId"));
      if (!taskUuid) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      const [row] = await db<RawAsyncTaskRow[]>`
        SELECT
          id, request_id, charge_id, organization_id, api_key_id,
          channel_id, channel_key_id, model_public_id, operation,
          upstream_task_id, status, user_cancelled, upstream_billed,
          failure_category, refund_eligibility, refund_tx_id, result_json,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
          to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
        FROM public.async_tasks
        WHERE id = ${taskUuid}::uuid
          AND organization_id = ${apiKey.organizationId}::uuid
        LIMIT 1
      `;
      if (!row) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      const task = normalizeAsyncTaskRecord(row);
      if (apiKey.allowedModels !== null && !apiKey.allowedModels.includes(task.model_public_id)) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }

      if (task.status === "QUEUED" || task.status === "PROCESSING") {
        const updated = await pollTaskFromUpstream(deps, task, c.req.raw.signal);
        return c.json(formatPublicAsyncTask(updated));
      }
      if (task.status === "FAILED" && task.refund_eligibility === "PENDING") {
        const reconciled = await reconcileAsyncTaskRefund(deps.db, deps.quotaGuard, task.id);
        return c.json(formatPublicAsyncTask(reconciled ? reconciled.task : task));
      }
      return c.json(formatPublicAsyncTask(task));
    } catch (error) {
      return formatErrorResponse("videos", error, requestId);
    }
  });

  app.post(`${videosPath}/:taskId/cancel`, async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const apiKey = await authenticateRequest({
        headers: c.req.raw.headers,
        url: new URL(c.req.url),
        keyPepper: config.keyPepper,
        apiKeyCache,
        quotaGuard,
        checkRevocationNow: true,
      });
      const taskUuid = parseAsyncTaskUuid(c.req.param("taskId"));
      if (!taskUuid) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      const [row] = await db<RawAsyncTaskRow[]>`
        SELECT
          id, request_id, charge_id, organization_id, api_key_id,
          channel_id, channel_key_id, model_public_id, operation,
          upstream_task_id, status, user_cancelled, upstream_billed,
          failure_category, refund_eligibility, refund_tx_id, result_json,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
          to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
        FROM public.async_tasks
        WHERE id = ${taskUuid}::uuid
          AND organization_id = ${apiKey.organizationId}::uuid
        LIMIT 1
      `;
      if (!row) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      const existing = normalizeAsyncTaskRecord(row);
      if (
        apiKey.allowedModels !== null &&
        !apiKey.allowedModels.includes(existing.model_public_id)
      ) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }

      if (existing.status === "QUEUED" || existing.status === "PROCESSING") {
        const nowIso = new Date(deps.nowMs()).toISOString();
        const [updated] = await db<RawAsyncTaskRow[]>`
          UPDATE public.async_tasks
          SET
            user_cancelled = true,
            status = 'CANCELLED',
            failure_category = 'USER_CANCELLED',
            refund_eligibility = 'DENIED_USER_CANCELLED',
            completed_at = COALESCE(completed_at, ${nowIso}::timestamptz),
            updated_at = now()
          WHERE id = ${existing.id}::uuid
            AND organization_id = ${apiKey.organizationId}::uuid
            AND status IN ('QUEUED', 'PROCESSING')
          RETURNING
            id, request_id, charge_id, organization_id, api_key_id,
            channel_id, channel_key_id, model_public_id, operation,
            upstream_task_id, status, user_cancelled, upstream_billed,
            failure_category, refund_eligibility, refund_tx_id, result_json,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
            to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
        `;
        if (updated) {
          const cancelledTask = normalizeAsyncTaskRecord(updated);
          await sendBestEffortUpstreamCancel(deps, cancelledTask, c.req.raw.signal);
          return c.json(formatPublicAsyncTask(cancelledTask));
        }
        const [latest] = await db<RawAsyncTaskRow[]>`
          SELECT
            id, request_id, charge_id, organization_id, api_key_id,
            channel_id, channel_key_id, model_public_id, operation,
            upstream_task_id, status, user_cancelled, upstream_billed,
            failure_category, refund_eligibility, refund_tx_id, result_json,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
            to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
          FROM public.async_tasks
          WHERE id = ${existing.id}::uuid
            AND organization_id = ${apiKey.organizationId}::uuid
          LIMIT 1
        `;
        return c.json(formatPublicAsyncTask(latest ? normalizeAsyncTaskRecord(latest) : existing));
      }

      return c.json(formatPublicAsyncTask(existing));
    } catch (error) {
      return formatErrorResponse("videos", error, requestId);
    }
  });
}

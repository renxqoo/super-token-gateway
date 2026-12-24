import { extractCustomMetrics, extractRequestPricingMetrics, parseProviderJson } from "@gateway/ai";
import { object, type AttrValue, type Usage } from "@gateway/ai/values";
import {
  calibrateAsyncTaskCharge,
  parseAsyncTaskUuid,
  reconcileAsyncTaskRefund,
  type AsyncTaskRecord,
} from "@gateway/billing";
import { GatewayError, publicInferencePaths, readBounded } from "@gateway/contracts";
import type { AsyncTaskStatus } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import {
  buildAsyncTaskCancelUrl,
  buildAsyncTaskStatusUrl,
  classifyAsyncTaskPollResponse,
  resolveChannelProvider,
} from "@gateway/providers";
import { decryptWithKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import type { Hono } from "hono";
import type { GatewayHonoEnv } from "./app.ts";
import { isRestrictedMemberKey, type AuthenticatedApiKey } from "./auth.ts";
import { formatPublicAsyncTask, normalizeAsyncTaskRecord } from "./async-tasks-store.ts";
import { createKeySigner } from "./inference/ai.ts";
import type { GatewayDeps } from "./inference/types.ts";
import {
  evaluateSnapshotAtoms,
  evaluateSupplierCost,
  resolveCustomerPricingSnapshot,
  resolveSupplierPricingSnapshot,
} from "./pricing.ts";
import { authenticateAndGuardClient, formatErrorResponse } from "./proxy.ts";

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

async function loadAsyncTaskById(db: SQL, taskId: string): Promise<AsyncTaskRecord | null> {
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
    WHERE id = ${taskId}::uuid
    LIMIT 1
  `;
  return row ? normalizeAsyncTaskRecord(row) : null;
}

async function findVideoTaskForKey(
  db: SQL,
  taskUuid: string,
  apiKey: AuthenticatedApiKey,
): Promise<AsyncTaskRecord | null> {
  const rows = isRestrictedMemberKey(apiKey)
    ? await db<RawAsyncTaskRow[]>`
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
          AND operation = 'videos'
          AND api_key_id IN (
            SELECT id
            FROM public.api_keys
            WHERE organization_id = ${apiKey.organizationId}::uuid
              AND member_user_id = ${apiKey.memberUserId}::uuid
          )
        LIMIT 1
      `
    : await db<RawAsyncTaskRow[]>`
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
          AND operation = 'videos'
        LIMIT 1
      `;
  return rows[0] ? normalizeAsyncTaskRecord(rows[0]) : null;
}

async function maybeCalibrateSucceededAsyncTask(
  deps: GatewayDeps,
  task: AsyncTaskRecord,
  rawBody: Record<string, unknown>,
  nowIso: string,
): Promise<void> {
  if (!task.charge_id) return;
  const [orgRow] = await deps.db<
    { settlement_currency: SettlementCurrency; customer_group_id: string | null }[]
  >`
    SELECT settlement_currency, customer_group_id
    FROM public.organizations
    WHERE id = ${task.organization_id}::uuid
    LIMIT 1
  `;
  if (!orgRow) return;
  const snapshot = deps.snapshotStore.get();
  const parsedCreatedAtMs = Date.parse(task.created_at);
  const ratedAtMs = Number.isFinite(parsedCreatedAtMs) ? parsedCreatedAtMs : deps.nowMs();
  const ratedAtIso = Number.isFinite(parsedCreatedAtMs) ? task.created_at : nowIso;
  const channel = task.channel_id ? snapshot.channelsById.get(task.channel_id) : undefined;
  const region =
    typeof channel?.routingPolicy.region === "string" && channel.routingPolicy.region.length > 0
      ? channel.routingPolicy.region
      : undefined;
  const executionMode = task.operation === "batches" ? "BATCH" : "SYNC";
  const upstreamAccountId = task.channel_key_id ?? undefined;
  const attrs: Record<string, AttrValue> = {};
  for (const key of ["resolution", "size", "quality", "mode", "aspect_ratio", "has_audio"]) {
    const val = rawBody[key];
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
      attrs[key] = val;
    }
  }
  const customerSnap = resolveCustomerPricingSnapshot({
    plan: snapshot.pricingPlan,
    modelPublicId: task.model_public_id,
    operation: task.operation,
    currency: orgRow.settlement_currency,
    ratedAtIso,
    ratedAtMs,
    organizationId: task.organization_id,
    customerGroupId: orgRow.customer_group_id,
    executionMode,
    ...(task.channel_id ? { channelId: task.channel_id } : {}),
    ...(region ? { region } : {}),
    ...(upstreamAccountId ? { upstreamAccountId } : {}),
    ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
  });
  if (!customerSnap?.card.formula?.raw.async_calibrate) return;

  const usage: Usage = { requests: "1" };
  const rawUsage =
    rawBody.usage && typeof rawBody.usage === "object" && !Array.isArray(rawBody.usage)
      ? (rawBody.usage as Record<string, unknown>)
      : null;
  const rawSec = rawBody.seconds ?? rawBody.duration ?? rawUsage?.video_seconds;
  if (typeof rawSec === "number" && Number.isFinite(rawSec) && rawSec >= 0) {
    usage.video_seconds = String(rawSec);
  } else if (typeof rawSec === "string" && /^(0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(rawSec.trim())) {
    usage.video_seconds = rawSec.trim();
  }
  if (rawUsage) {
    for (const dim of [
      "input_tokens",
      "output_tokens",
      "cached_input_tokens",
      "reasoning_tokens",
      "images",
      "audio_seconds",
      "characters",
    ] as const) {
      const val = rawUsage[dim];
      if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
        usage[dim] = String(val);
      } else if (typeof val === "string" && /^(0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(val.trim())) {
        usage[dim] = val.trim();
      }
    }
  }
  const requestMetrics = extractRequestPricingMetrics(task.operation, rawBody);
  const customMetrics = {
    ...extractCustomMetrics(rawBody, customerSnap.card.formula.customExtractors, "request"),
    ...extractCustomMetrics(rawBody, customerSnap.card.formula.customExtractors, "response"),
  };
  const evalExtras = { requestMetrics, customMetrics, attrs };
  const actualCustomerCostAtoms = evaluateSnapshotAtoms(customerSnap, usage, undefined, evalExtras);

  let actualSupplierCostAtoms: bigint | undefined;
  let actualSupplierCostUsdAtoms: bigint | undefined;
  const supplierSnap = resolveSupplierPricingSnapshot({
    plan: snapshot.pricingPlan,
    modelPublicId: task.model_public_id,
    operation: task.operation,
    ratedAtIso,
    ratedAtMs,
    executionMode,
    ...(task.channel_id ? { channelId: task.channel_id } : {}),
    ...(region ? { region } : {}),
    ...(upstreamAccountId ? { upstreamAccountId } : {}),
    ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
  });
  if (supplierSnap) {
    const supEval = evaluateSupplierCost({
      plan: snapshot.pricingPlan,
      supplierSnapshot: supplierSnap,
      usage,
      costMultiplierBps: channel?.costMultiplierBps ?? 10_000,
      ratedAtMs,
      currencyDecimals: snapshot.currencyDecimals,
      evalExtras,
    });
    actualSupplierCostAtoms = supEval.supplierCostAtoms;
    actualSupplierCostUsdAtoms = supEval.supplierCostUsdAtoms;
  }

  await calibrateAsyncTaskCharge(deps.db, deps.quotaGuard, {
    taskId: task.id,
    actualCustomerCostAtoms,
    actualSupplierCostAtoms,
    actualSupplierCostUsdAtoms,
  });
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
    const succeededTask = updated ? normalizeAsyncTaskRecord(updated) : task;
    if (updated) {
      await maybeCalibrateSucceededAsyncTask(deps, succeededTask, rawBody, nowIso).catch(
        (error) => {
          console.error(
            JSON.stringify({
              service: "gateway",
              event: "async_task_calibration_failed",
              task_id: succeededTask.id,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        },
      );
    }
    const refreshed = await loadAsyncTaskById(deps.db, succeededTask.id);
    return refreshed ?? succeededTask;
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

export function registerAsyncTaskRoutes(app: Hono<GatewayHonoEnv>, deps: GatewayDeps): void {
  const { db } = deps;
  const videosPath = publicInferencePaths.videos;

  app.get(videosPath, async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const { apiKey } = await authenticateAndGuardClient({
        deps,
        request: c.req.raw,
        peerIp: c.env?.peerIp,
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

      const restrictedMember = isRestrictedMemberKey(apiKey);
      const [rows, countRows] = restrictedMember
        ? await Promise.all([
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
                AND api_key_id IN (
                  SELECT id
                  FROM public.api_keys
                  WHERE organization_id = ${apiKey.organizationId}::uuid
                    AND member_user_id = ${apiKey.memberUserId}::uuid
                )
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
                AND api_key_id IN (
                  SELECT id
                  FROM public.api_keys
                  WHERE organization_id = ${apiKey.organizationId}::uuid
                    AND member_user_id = ${apiKey.memberUserId}::uuid
                )
                AND (${statusFilter}::text IS NULL OR status = ${statusFilter})
                AND (${modelFilter}::text IS NULL OR model_public_id = ${modelFilter})
                AND (${allowedModelsArr}::text[] IS NULL OR model_public_id = ANY(${allowedModelsArr}::text[]))
            `,
          ])
        : await Promise.all([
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
      const { apiKey } = await authenticateAndGuardClient({
        deps,
        request: c.req.raw,
        peerIp: c.env?.peerIp,
        checkRevocationNow: true,
      });
      const taskUuid = parseAsyncTaskUuid(c.req.param("taskId"));
      if (!taskUuid) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      const task = await findVideoTaskForKey(db, taskUuid, apiKey);
      if (!task) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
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
      if (
        task.status === "SUCCEEDED" &&
        task.charge_id &&
        task.result_json &&
        typeof task.result_json === "object" &&
        !("billing_calibration" in task.result_json)
      ) {
        const nowIso = new Date(deps.nowMs()).toISOString();
        await maybeCalibrateSucceededAsyncTask(deps, task, task.result_json, nowIso).catch(
          (error) => {
            console.error(
              JSON.stringify({
                service: "gateway",
                event: "async_task_calibration_failed",
                task_id: task.id,
                error: error instanceof Error ? error.message : String(error),
              }),
            );
          },
        );
        const refreshed = await loadAsyncTaskById(db, task.id);
        return c.json(formatPublicAsyncTask(refreshed ?? task));
      }
      return c.json(formatPublicAsyncTask(task));
    } catch (error) {
      return formatErrorResponse("videos", error, requestId);
    }
  });

  app.post(`${videosPath}/:taskId/cancel`, async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const { apiKey } = await authenticateAndGuardClient({
        deps,
        request: c.req.raw,
        peerIp: c.env?.peerIp,
        checkRevocationNow: true,
      });
      const taskUuid = parseAsyncTaskUuid(c.req.param("taskId"));
      if (!taskUuid) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      const existing = await findVideoTaskForKey(db, taskUuid, apiKey);
      if (!existing) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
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
            AND operation = 'videos'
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
        const latest = await loadAsyncTaskById(db, existing.id);
        return c.json(formatPublicAsyncTask(latest ?? existing));
      }

      return c.json(formatPublicAsyncTask(existing));
    } catch (error) {
      return formatErrorResponse("videos", error, requestId);
    }
  });
}

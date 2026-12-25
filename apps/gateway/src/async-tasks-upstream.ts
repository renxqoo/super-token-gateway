import { extractCustomMetrics, extractRequestPricingMetrics, parseProviderJson } from "@gateway/ai";
import { object, type AttrValue } from "@gateway/ai/values";
import { calibrateAsyncTaskCharge, reconcileAsyncTaskRefund } from "@gateway/billing";
import { readBounded } from "@gateway/contracts";
import type { SettlementCurrency } from "@gateway/kernel";
import {
  buildAsyncTaskCancelUrl,
  buildAsyncTaskStatusUrl,
  classifyAsyncTaskPollResponse,
  resolveChannelProvider,
} from "@gateway/providers";
import { decryptWithKeyring } from "@gateway/runtime";
import {
  loadAsyncTaskById,
  markAsyncTaskCancelledFromPoll,
  markAsyncTaskFailedFromPoll,
  markAsyncTaskProgressFromPoll,
  markAsyncTaskSucceeded,
} from "./async-tasks-queries.ts";
import {
  extractCalibrationUsage,
  parseJsonObject,
  sanitizeAttrsRecord,
  sanitizeStringRecord,
  type GatewayAsyncTaskRecord,
} from "./async-tasks-store.ts";
import { createKeySigner } from "./inference/ai.ts";
import type { GatewayDeps } from "./inference/types.ts";
import {
  evaluateSnapshotAtoms,
  evaluateSupplierCost,
  resolveCustomerPricingSnapshot,
  resolveSupplierPricingSnapshot,
} from "./pricing.ts";

const MIN_POLL_COOLDOWN_MS = 2_000;
const MAX_TRACKED_POLL_TIMESTAMPS = 4_096;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

type ChannelKeyLookupRow = {
  provider_preset: string;
  base_url: string;
  routing_policy: Record<string, unknown> | string | null;
  encrypted_secret: string;
};

type TaskUpstreamContext = {
  baseUrl: string;
  config: NonNullable<ReturnType<typeof resolveChannelProvider>>["provider"]["config"];
  secret: string;
};

async function resolveTaskUpstreamContext(
  deps: GatewayDeps,
  task: GatewayAsyncTaskRecord,
): Promise<TaskUpstreamContext | null> {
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
    routing_policy: (parseJsonObject(row.routing_policy) ?? {}) as {
      extra_headers?: Record<string, string>;
    },
  });
  if (!resolved) return null;
  try {
    const secret = decryptWithKeyring(
      row.encrypted_secret,
      deps.config.encryptionKeyring,
      `channel_key:${task.channel_id}:${task.channel_key_id}`,
    );
    return { baseUrl: resolved.baseUrl, config: resolved.provider.config, secret };
  } catch {
    return null;
  }
}

async function buildSignedHeaders(
  deps: GatewayDeps,
  upstreamCtx: TaskUpstreamContext,
  method: "GET" | "POST",
  url: URL,
  signal: AbortSignal,
): Promise<Record<string, string>> {
  const headers = new Headers({ accept: "application/json" });
  if (upstreamCtx.config.extra_headers) {
    for (const [k, v] of Object.entries(upstreamCtx.config.extra_headers)) {
      headers.set(k, v);
    }
  }
  const signer = createKeySigner(upstreamCtx.secret, deps.vertexTokens);
  await signer.sign(
    upstreamCtx.config.auth,
    { method, url, headers, body: new Uint8Array(0) },
    signal,
  );
  return Object.fromEntries(headers.entries());
}

export async function maybeCalibrateSucceededAsyncTask(
  deps: GatewayDeps,
  task: GatewayAsyncTaskRecord,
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

  const storedPricingCtx = task.request_pricing_context ?? null;
  const attrs: Record<string, AttrValue> =
    storedPricingCtx !== null
      ? sanitizeAttrsRecord(storedPricingCtx.attrs)
      : sanitizeAttrsRecord({
          resolution: rawBody.resolution,
          size: rawBody.size,
          quality: rawBody.quality,
          mode: rawBody.mode,
          aspect_ratio: rawBody.aspect_ratio,
          has_audio: rawBody.has_audio,
        });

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

  const usage = extractCalibrationUsage(rawBody);

  const requestMetrics =
    storedPricingCtx !== null
      ? sanitizeStringRecord(storedPricingCtx.requestMetrics)
      : extractRequestPricingMetrics(task.operation, rawBody);
  const requestCustomMetrics =
    storedPricingCtx !== null
      ? sanitizeStringRecord(storedPricingCtx.requestCustomMetrics)
      : extractCustomMetrics(rawBody, customerSnap.card.formula.customExtractors, "request");
  const customMetrics = {
    ...requestCustomMetrics,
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

async function fetchAndApplyUpstreamPoll(
  deps: GatewayDeps,
  task: GatewayAsyncTaskRecord,
): Promise<GatewayAsyncTaskRecord> {
  const upstreamCtx = await resolveTaskUpstreamContext(deps, task);
  if (!upstreamCtx || !task.upstream_task_id) return task;

  const url = buildAsyncTaskStatusUrl(
    upstreamCtx.baseUrl,
    upstreamCtx.config,
    task.upstream_task_id,
    task.operation,
  );
  if (url.origin !== new URL(upstreamCtx.baseUrl).origin) return task;

  let rawBody: Record<string, unknown> | null = null;
  try {
    const timeoutSignal = AbortSignal.timeout(Math.min(deps.config.connectTimeoutMs, 15_000));
    const signedHeaders = await buildSignedHeaders(deps, upstreamCtx, "GET", url, timeoutSignal);
    const res = await deps.transport.fetchFast(
      url,
      {
        method: "GET",
        headers: signedHeaders,
        signal: timeoutSignal,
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
          timeoutSignal,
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
    const updated = await markAsyncTaskSucceeded(deps.db, task.id, rawBody, nowIso);
    const succeededTask = updated ?? task;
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
    return (await loadAsyncTaskById(deps.db, succeededTask.id)) ?? succeededTask;
  }

  if (classification.status === "CANCELLED") {
    return (await markAsyncTaskCancelledFromPoll(deps.db, task.id, rawBody, nowIso)) ?? task;
  }

  if (classification.status === "FAILED") {
    const failedTask =
      (await markAsyncTaskFailedFromPoll(
        deps.db,
        task.id,
        classification.failureCategory,
        classification.upstreamBilled,
        rawBody,
        nowIso,
      )) ?? task;
    const reconciled = await reconcileAsyncTaskRefund(deps.db, deps.quotaGuard, failedTask.id);
    return reconciled ? reconciled.task : failedTask;
  }

  return (
    (await markAsyncTaskProgressFromPoll(deps.db, task.id, classification.status, rawBody)) ?? task
  );
}

export function createAsyncTaskPoller(deps: GatewayDeps, minCooldownMs = MIN_POLL_COOLDOWN_MS) {
  const inFlight = new Map<string, Promise<GatewayAsyncTaskRecord>>();
  const lastPollAtMs = new Map<string, number>();

  function recordPollTimestamp(taskId: string, tsMs: number): void {
    if (lastPollAtMs.has(taskId)) {
      lastPollAtMs.delete(taskId);
    } else if (lastPollAtMs.size >= MAX_TRACKED_POLL_TIMESTAMPS) {
      const oldest = lastPollAtMs.keys().next().value;
      if (oldest !== undefined) lastPollAtMs.delete(oldest);
    }
    lastPollAtMs.set(taskId, tsMs);
  }

  return {
    poll(task: GatewayAsyncTaskRecord): Promise<GatewayAsyncTaskRecord> {
      if (task.status !== "QUEUED" && task.status !== "PROCESSING") {
        lastPollAtMs.delete(task.id);
        return Promise.resolve(task);
      }
      const pending = inFlight.get(task.id);
      if (pending) return pending;

      const prevPollMs = lastPollAtMs.get(task.id);
      if (prevPollMs !== undefined && deps.nowMs() - prevPollMs < minCooldownMs) {
        return Promise.resolve(task);
      }

      const work = fetchAndApplyUpstreamPoll(deps, task)
        .then((result) => {
          if (result.status === "QUEUED" || result.status === "PROCESSING") {
            recordPollTimestamp(task.id, deps.nowMs());
          } else {
            lastPollAtMs.delete(task.id);
          }
          return result;
        })
        .finally(() => {
          if (inFlight.get(task.id) === work) {
            inFlight.delete(task.id);
          }
        });
      inFlight.set(task.id, work);
      return work;
    },
  };
}

export async function sendBestEffortUpstreamCancel(
  deps: GatewayDeps,
  task: GatewayAsyncTaskRecord,
  signal: AbortSignal,
): Promise<void> {
  const upstreamCtx = await resolveTaskUpstreamContext(deps, task);
  if (!upstreamCtx || !task.upstream_task_id) return;
  const url = buildAsyncTaskCancelUrl(
    upstreamCtx.baseUrl,
    upstreamCtx.config,
    task.upstream_task_id,
    task.operation,
  );
  if (url.origin !== new URL(upstreamCtx.baseUrl).origin) return;
  try {
    const timeoutSignal = AbortSignal.timeout(Math.min(deps.config.connectTimeoutMs, 5_000));
    const combinedSignal = AbortSignal.any([signal, timeoutSignal]);
    const signedHeaders = await buildSignedHeaders(deps, upstreamCtx, "POST", url, combinedSignal);
    const res = await deps.transport.fetchFast(
      url,
      {
        method: "POST",
        headers: signedHeaders,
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

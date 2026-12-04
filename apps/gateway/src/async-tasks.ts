import { supportsProviderTaskQuery } from "@gateway/ledger";
import { GatewayError, object } from "@gateway/contracts";
import type {
  ApiKeyRecord,
  AsyncTaskFailureCategory,
  AsyncTaskRecord,
  AsyncTaskRefundEligibility,
  ConfigSnapshot,
  BillingAccountRecord,
  createAsyncTasksRepository,
} from "@gateway/ledger";
import {
  canRenderProviderTaskId,
  interpretAsyncTaskPoll,
  resolvePinnedProviderPlugin,
  sanitizeProviderHeaders,
} from "@gateway/plugin-engine";
import { formatProtocolError, parseProviderJson } from "@gateway/protocol";
import {
  applyAuthToRequest,
  readBounded,
  type ClusterCoordinator,
  type createTransport,
  type Lifecycle,
  type VertexTokens,
} from "@gateway/runtime";
import type { GatewayConfig } from "./config.ts";
import type { ConsoleAdmissionCheck } from "./console-admission.ts";
import {
  assertKeyNetworkAndOperation,
  authenticateRequest,
  currentSnapshot,
  billingAccountQuotaScope,
} from "./inference/auth.ts";
import type { InferenceContext } from "./inference/types.ts";
import type { ProxyRuntimeState } from "./proxy-state.ts";
import { suspendPublicRequestIdleTimeout } from "./public-request-socket.ts";
import type { SnapshotManager } from "./snapshot.ts";

export type AsyncTaskHandlerDeps = {
  config: GatewayConfig;
  checkConsoleAdmission: ConsoleAdmissionCheck;
  snapshot: SnapshotManager;
  asyncTasks: ReturnType<typeof createAsyncTasksRepository>;
  resolveRefundableFailure: ReturnType<
    typeof createAsyncTasksRepository
  >["resolveRefundableFailure"];
  cluster: ClusterCoordinator;
  transport: ReturnType<typeof createTransport>;
  vertexTokens: VertexTokens;
  lifecycle?: Lifecycle;
  state?: ProxyRuntimeState;
};

const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });
type TaskPollResult = { task: AsyncTaskRecord } | { error: unknown };
type TaskPollListener = (result: TaskPollResult) => void;
const inFlightPollsByRepo = new WeakMap<object, Map<string, Set<TaskPollListener>>>();

function getPollCoalescer(repo: object): Map<string, Set<TaskPollListener>> {
  let map = inFlightPollsByRepo.get(repo);
  if (!map) {
    map = new Map();
    inFlightPollsByRepo.set(repo, map);
  }
  return map;
}

function waitForTaskPoll(
  deps: AsyncTaskHandlerDeps,
  snap: ConfigSnapshot,
  task: AsyncTaskRecord,
  signal: AbortSignal,
): Promise<AsyncTaskRecord> {
  const disconnected = () => new GatewayError(499, "client_aborted", "Client disconnected");
  if (signal.aborted) throw disconnected();
  const coalescer = getPollCoalescer(deps.asyncTasks);
  let listeners = coalescer.get(task.id);
  if (!listeners) {
    const active = new Set<TaskPollListener>();
    coalescer.set(task.id, active);
    listeners = active;
    const finish = (result: TaskPollResult) => {
      coalescer.delete(task.id);
      for (const listener of active) listener(result);
      active.clear();
    };
    void pollUpstreamTaskOnce(deps, snap, task).then(
      (result) => finish({ task: result }),
      (error: unknown) => finish({ error }),
    );
  }
  const subscribers = listeners;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      subscribers.delete(onResult);
      reject(disconnected());
    };
    const onResult = (result: TaskPollResult) => {
      signal.removeEventListener("abort", onAbort);
      if ("error" in result) reject(result.error);
      else resolve(result.task);
    };
    subscribers.add(onResult);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function buildAsyncQueryUrl(
  baseUrl: string,
  queryPath: string,
  upstreamTaskId: string,
  queryParam?: string,
): URL {
  const base = new URL(baseUrl);
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const interpolated = queryPath.replaceAll("${task_id}", encodeURIComponent(upstreamTaskId));
  const suffix = interpolated.startsWith("/") ? interpolated : `/${interpolated}`;
  const url = new URL(`${normalizedBase}${suffix}`);
  if (url.origin !== base.origin) {
    throw new GatewayError(502, "invalid_provider_config", "Async query URL escaped base origin");
  }
  if (queryParam) {
    url.searchParams.set(queryParam, upstreamTaskId);
  }
  return url;
}

function formatTaskPayload(task: AsyncTaskRecord) {
  return {
    id: task.id,
    object: "video.task",
    request_id: task.request_id,
    charge_id: task.charge_id,
    model: task.model,
    operation: task.operation,
    upstream_task_id: task.upstream_task_id,
    status: task.status,
    user_cancelled: task.user_cancelled,
    upstream_billed: task.upstream_billed,
    failure_category: task.failure_category,
    refund_eligibility: task.refund_eligibility,
    refund_id: task.refund_id,
    result: task.result_json,
    created_at: task.created_at,
    updated_at: task.updated_at,
    completed_at: task.completed_at,
  };
}

function taskErrorResponse(c: InferenceContext, err: unknown, requestId: string): Response {
  const gw =
    err instanceof GatewayError
      ? err
      : new GatewayError(500, "internal_error", "Internal gateway error");
  return c.json(
    formatProtocolError("videos", gw.status, gw.code, gw.message, requestId),
    gw.status as 400,
    { "x-request-id": requestId },
  );
}

async function readTaskStatus(
  deps: AsyncTaskHandlerDeps,
  url: URL,
  init: Parameters<AsyncTaskHandlerDeps["transport"]["fetch"]>[1],
  signal: AbortSignal,
): Promise<Uint8Array> {
  try {
    const resp = await deps.transport.fetch(
      url,
      init,
      deps.config.allowPrivateUpstreams,
      deps.config.privateUpstreamCidrs,
    );
    if (!resp.ok) {
      await resp.body?.cancel().catch(() => undefined);
      throw new GatewayError(
        502,
        "upstream_poll_failed",
        `Upstream task status poll returned HTTP ${resp.status}`,
      );
    }
    return await readBounded(resp.body, deps.config.maxBodyBytes, signal);
  } catch (error) {
    if (error instanceof GatewayError && error.code !== "body_too_large") throw error;
    throw new GatewayError(
      502,
      "upstream_poll_failed",
      "Upstream task status response could not be read",
    );
  }
}

async function pollUpstreamTaskOnce(
  deps: AsyncTaskHandlerDeps,
  snap: ConfigSnapshot,
  task: AsyncTaskRecord,
): Promise<AsyncTaskRecord> {
  const channel = snap.channels.get(task.channel_id);
  const revisionId = task.provider_plugin_id;
  if (!channel?.enabled || !revisionId || snap.revokedPlugins.has(revisionId)) return task;

  const revisionSignal = deps.snapshot.pluginRevisionSignal(revisionId);
  const config =
    resolvePinnedProviderPlugin(revisionId, snap)?.config ??
    (await deps.asyncTasks.loadProviderConfig(revisionId));
  if (!config?.async_task_config || !supportsProviderTaskQuery(config)) return task;

  const asyncCfg = config.async_task_config;
  if (!canRenderProviderTaskId(task.upstream_task_id, asyncCfg.query_path)) {
    throw new GatewayError(
      502,
      "invalid_upstream_task",
      "Provider task ID cannot be used in query",
    );
  }
  const url = buildAsyncQueryUrl(
    channel.base_url,
    asyncCfg.query_path,
    task.upstream_task_id,
    asyncCfg.query_param,
  );
  const headers = new Headers({ accept: "application/json" });
  const extraHeaders = sanitizeProviderHeaders({
    ...config.extra_headers,
    ...channel.adapter_config.extra_headers,
  });
  for (const [k, v] of Object.entries(extraHeaders)) {
    headers.set(k, v);
  }
  const secret = deps.snapshot.decryptChannelSecret(channel);
  const dispatchDeadline = performance.now() + deps.config.attemptTimeoutMs;
  const signal = AbortSignal.any([
    revisionSignal,
    AbortSignal.timeout(deps.config.attemptTimeoutMs),
  ]);
  const method = "GET";
  try {
    signal.throwIfAborted();
    await applyAuthToRequest({
      auth: config.auth,
      secret,
      method,
      url,
      headers,
      body: new Uint8Array(0),
      vertexTokens: deps.vertexTokens,
      signal,
    });

    const rawBytes = await readTaskStatus(
      deps,
      url,
      { method, headers, signal, dispatchDeadline },
      signal,
    );
    const upstreamJson = object(parseProviderJson(utf8FatalDecoder.decode(rawBytes)));
    signal.throwIfAborted();
    const result = await applyTaskPoll(
      deps,
      task,
      upstreamJson,
      interpretAsyncTaskPoll(upstreamJson, asyncCfg),
    );
    revisionSignal.throwIfAborted();
    return result;
  } catch (error) {
    revisionSignal.throwIfAborted();
    throw error;
  }
}

async function applyTaskPoll(
  deps: AsyncTaskHandlerDeps,
  task: AsyncTaskRecord,
  upstreamJson: Record<string, unknown>,
  observation: ReturnType<typeof interpretAsyncTaskPoll>,
): Promise<AsyncTaskRecord> {
  if (observation.status === "SUCCEEDED") {
    return (
      (await deps.asyncTasks.updateFromPoll({
        id: task.id,
        status: "SUCCEEDED",
        refund_eligibility: "NOT_APPLICABLE",
        result_json: upstreamJson,
      })) ?? task
    );
  }

  if (observation.status === "FAILED") {
    if (task.user_cancelled) {
      return (
        (await deps.asyncTasks.updateFromPoll({
          id: task.id,
          status: "CANCELLED",
          failure_category: "USER_CANCELLED",
          refund_eligibility: "DENIED_USER_CANCELLED",
          result_json: upstreamJson,
        })) ?? task
      );
    }

    if (observation.evidence === "billed") {
      return (
        (await deps.asyncTasks.updateFromPoll({
          id: task.id,
          status: "FAILED",
          upstream_billed: true,
          failure_category: "UPSTREAM_BILLED",
          refund_eligibility: "DENIED_UPSTREAM_BILLED",
          result_json: upstreamJson,
        })) ?? task
      );
    }

    if (observation.evidence === "policy_or_client_error") {
      return (
        (await deps.asyncTasks.updateFromPoll({
          id: task.id,
          status: "FAILED",
          failure_category: "CONTENT_POLICY",
          refund_eligibility: "DENIED_POLICY_OR_CLIENT",
          result_json: upstreamJson,
        })) ?? task
      );
    }

    if (observation.evidence === "system_error" && task.charge_id) {
      const resolvedTask = await deps
        .resolveRefundableFailure({
          id: task.id,
          max_per_24h: deps.config.maxAutoRefundsPerBillingAccount24h ?? 5,
          result_json: upstreamJson,
          reason: `Verified upstream system failure (${observation.code})`,
        })
        .catch(() => {
          throw new GatewayError(
            503,
            "ledger_commit_failed",
            "Ledger could not confirm video refund",
          );
        });
      if (!resolvedTask) throw new GatewayError(404, "not_found", "Async task not found");
      return resolvedTask;
    }

    const category: AsyncTaskFailureCategory = "UNKNOWN";
    const eligibility: AsyncTaskRefundEligibility = "MANUAL_REVIEW";
    return (
      (await deps.asyncTasks.updateFromPoll({
        id: task.id,
        status: "FAILED",
        failure_category: category,
        refund_eligibility: eligibility,
        result_json: upstreamJson,
      })) ?? task
    );
  }

  return (
    (await deps.asyncTasks.updateFromPoll({
      id: task.id,
      status: "PROCESSING",
      result_json: upstreamJson,
    })) ?? task
  );
}

async function acquireVideoTaskQuota(
  deps: AsyncTaskHandlerDeps,
  billingAccount: BillingAccountRecord,
): Promise<() => void> {
  const permit = await deps.cluster.acquireRateLimit(
    billingAccountQuotaScope(billingAccount.id),
    { rpm: billingAccount.rpm, tpm: billingAccount.tpm, concurrency: billingAccount.concurrency },
    1,
    deps.config.attemptTimeoutMs,
  );
  if (permit.ok) return permit.release;
  if (permit.reason === "unavailable") {
    throw new GatewayError(503, "rate_limit_unavailable", "Shared request quota unavailable");
  }
  throw new GatewayError(429, `rate_limit_${permit.reason}`, "Billing account rate limit exceeded");
}

function taskKeyPolicy(
  c: InferenceContext,
  config: GatewayConfig,
  peerAddress?: string | (() => string | undefined),
) {
  return (
    task: Pick<AsyncTaskRecord, "model" | "operation">,
    key: Pick<ApiKeyRecord, "allowed_cidrs" | "models" | "operations">,
  ) => {
    assertKeyNetworkAndOperation(c, key, config, task.operation, peerAddress);
    if (key.models.length > 0 && !key.models.includes(task.model)) {
      throw new GatewayError(403, "model_not_allowed", "API key cannot access this model");
    }
  };
}

async function handleTaskStatusRequest(
  c: InferenceContext,
  deps: AsyncTaskHandlerDeps,
  peerAddress: string | (() => string | undefined) | undefined,
  run: (access: {
    requestId: string;
    snap: ReturnType<AsyncTaskHandlerDeps["snapshot"]["get"]>;
    key: ReturnType<typeof authenticateRequest>["key"];
    billingAccount: ReturnType<typeof authenticateRequest>["billingAccount"];
  }) => Promise<Response>,
): Promise<Response> {
  const requestId = crypto.randomUUID();
  const restoreSocketTimeout = suspendPublicRequestIdleTimeout(c.req.raw);
  let entered: { release: () => void } | null = null;
  let releaseLimit: (() => void) | null = null;
  try {
    entered = deps.lifecycle ? deps.lifecycle.enterCallback(() => undefined) : null;
    const snap = currentSnapshot(deps.snapshot);
    const { key, billingAccount } = authenticateRequest(
      c,
      snap,
      deps.config,
      "videos",
      peerAddress,
      deps.state,
    );
    const check = deps.checkConsoleAdmission(billingAccount, key, "status");
    if (check) await check;
    releaseLimit = await acquireVideoTaskQuota(deps, billingAccount);
    return await run({ requestId, snap, key, billingAccount });
  } catch (err) {
    return taskErrorResponse(c, err, requestId);
  } finally {
    restoreSocketTimeout?.();
    releaseLimit?.();
    entered?.release();
  }
}

export async function handleGetAsyncTask(
  c: InferenceContext,
  deps: AsyncTaskHandlerDeps,
  taskId: string,
  peerAddress?: string | (() => string | undefined),
): Promise<Response> {
  return handleTaskStatusRequest(
    c,
    deps,
    peerAddress,
    async ({ requestId, snap, key, billingAccount }) => {
      const task = await deps.asyncTasks.getTaskForKey(
        taskId,
        billingAccount.id,
        key.id,
        taskKeyPolicy(c, deps.config, peerAddress),
      );
      if (!task) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      if (task.status === "SUCCEEDED" || task.status === "FAILED" || task.status === "CANCELLED") {
        return c.json(formatTaskPayload(task), 200, { "x-request-id": requestId });
      }

      const result = await waitForTaskPoll(deps, snap, task, c.req.raw.signal);
      return c.json(formatTaskPayload(result), 200, { "x-request-id": requestId });
    },
  );
}

export async function handleListAsyncTasks(
  c: InferenceContext,
  deps: AsyncTaskHandlerDeps,
  peerAddress?: string | (() => string | undefined),
): Promise<Response> {
  return handleTaskStatusRequest(
    c,
    deps,
    peerAddress,
    async ({ requestId, key, billingAccount }) => {
      const rawLimit = Number(c.req.query("limit") ?? "20");
      const limit = Number.isFinite(rawLimit)
        ? Math.min(100, Math.max(1, Math.trunc(rawLimit)))
        : 20;
      const rawOffset = Number(c.req.query("offset") ?? "0");
      const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.trunc(rawOffset)) : 0;
      const status = c.req.query("status")?.trim();
      const tasks = await deps.asyncTasks.listTasksForKey(
        {
          billingAccountId: billingAccount.id,
          keyId: key.id,
          operation: "videos",
          ...(status ? { status: status as AsyncTaskRecord["status"] } : {}),
          limit,
          offset,
        },
        (currentKey) =>
          assertKeyNetworkAndOperation(c, currentKey, deps.config, "videos", peerAddress),
      );
      return c.json(
        { object: "list", data: tasks.items.map(formatTaskPayload), total: tasks.total },
        200,
        { "x-request-id": requestId },
      );
    },
  );
}

export async function handleCancelAsyncTask(
  c: InferenceContext,
  deps: AsyncTaskHandlerDeps,
  taskId: string,
  peerAddress?: string | (() => string | undefined),
): Promise<Response> {
  return handleTaskStatusRequest(
    c,
    deps,
    peerAddress,
    async ({ requestId, key, billingAccount }) => {
      const updated = await deps.asyncTasks.markUserCancelled(
        taskId,
        billingAccount.id,
        key.id,
        taskKeyPolicy(c, deps.config, peerAddress),
      );
      if (!updated) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      return c.json(formatTaskPayload(updated), 200, { "x-request-id": requestId });
    },
  );
}

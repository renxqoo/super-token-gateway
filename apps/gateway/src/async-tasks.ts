import type {
  ApiKeyRecord,
  AsyncTaskFailureCategory,
  AsyncTaskRecord,
  AsyncTaskRefundEligibility,
  ConfigSnapshot,
  BillingAccountRecord,
  InferenceRequestDiagnostic,
  createAsyncTasksRepository,
} from "@gateway/ledger";
import {
  supportsProviderTaskQuery,
  planTaskQuery,
  describeProviderError,
  evaluateErrorRules,
  mergeErrorDiagnostics,
  observeProviderResponse,
  providerTaskQueryError,
  safeProviderIdentifier,
  parseProviderJson,
  interpretAsyncTaskPoll,
  taskFailureCodePath,
} from "@gateway/ai";
import {
  customerAsyncTaskResult,
  GatewayError,
  readBounded,
  UpstreamPreDispatchError,
} from "@gateway/contracts";
import { ModelError, providerObject } from "@gateway/ai/values";
import { resolvePinnedProviderPlugin } from "@gateway/plugin-engine";
import type {
  ClusterCoordinator,
  createTransport,
  Lifecycle,
  VertexTokens,
} from "@gateway/runtime";
import type { GatewayConfig } from "./config.ts";
import type { ConsoleAdmissionCheck } from "./console-admission.ts";
import {
  assertKeyNetworkAndOperation,
  authenticateRequest,
  currentSnapshot,
  billingAccountQuotaScope,
} from "./inference/auth.ts";
import { createChannelSigner, providerErrorRuleDigest } from "./inference/ai.ts";
import {
  classifyUpstreamHttpRejection,
  responseHeaders,
  upstreamRejection,
  upstreamFailure,
} from "./inference/attempt/response/http.ts";
import { errorJson } from "./inference/http.ts";
import { InferenceTelemetry } from "./inference/telemetry.ts";
import { logGatewayErrorMessage, publicRequestLog } from "./inference-request-log.ts";
import { parseOrCreateTrace } from "./observability.ts";
import { utf8FatalDecoder } from "./inference/body.ts";
import type { InferenceContext, ProxyDependencies } from "./inference/types.ts";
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
} & Pick<ProxyDependencies, "metrics" | "recordInferenceRequest">;

type VideoTaskDiagnostic = NonNullable<InferenceRequestDiagnostic["video_task"]>;
type TaskPollDiagnostic = NonNullable<VideoTaskDiagnostic["poll"]>;
type TaskPollResult = { task: AsyncTaskRecord } | { error: unknown };
type TaskPollListener = (result: TaskPollResult, observation: TaskPollDiagnostic) => void;
type SharedTaskPoll = { observation: TaskPollDiagnostic; listeners: Set<TaskPollListener> };
const inFlightPollsByRepo = new WeakMap<object, Map<string, SharedTaskPoll>>();

function getPollCoalescer(repo: object): Map<string, SharedTaskPoll> {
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
  observe: (observation: TaskPollDiagnostic) => void,
): Promise<AsyncTaskRecord> {
  const disconnected = () => new GatewayError(499, "client_aborted", "Client disconnected");
  if (signal.aborted) throw disconnected();
  const coalescer = getPollCoalescer(deps.asyncTasks);
  let shared = coalescer.get(task.id);
  if (!shared) {
    const listeners = new Set<TaskPollListener>();
    const observation: TaskPollDiagnostic = {
      id: crypto.randomUUID(),
      channel_id: task.channel_id,
      dispatch: "not_sent",
      ...(task.provider_plugin_id && { provider_plugin_id: task.provider_plugin_id }),
    };
    shared = { listeners, observation };
    coalescer.set(task.id, shared);
    const finish = (result: TaskPollResult) => {
      coalescer.delete(task.id);
      for (const listener of listeners) listener(result, observation);
      listeners.clear();
    };
    const work = pollUpstreamTaskOnce(deps, snap, task.id, observation).then(
      (result) => finish({ task: result }),
      (error: unknown) => finish({ error }),
    );
    if (deps.lifecycle) void deps.lifecycle.track(work);
  }
  const { listeners, observation } = shared;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      listeners.delete(onResult);
      observe({ ...observation });
      reject(disconnected());
    };
    const onResult: TaskPollListener = (result, observation) => {
      signal.removeEventListener("abort", onAbort);
      observe(observation);
      if ("error" in result) reject(result.error);
      else resolve(result.task);
    };
    listeners.add(onResult);
    signal.addEventListener("abort", onAbort, { once: true });
  });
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
    result: customerAsyncTaskResult(task.status, task.result_json),
    created_at: task.created_at,
    updated_at: task.updated_at,
    completed_at: task.completed_at,
  };
}

async function pollUpstreamTaskOnce(
  deps: AsyncTaskHandlerDeps,
  snap: ConfigSnapshot,
  taskId: string,
  diagnostic: TaskPollDiagnostic,
): Promise<AsyncTaskRecord> {
  const task = await deps.asyncTasks.getTaskById(taskId);
  if (!task) throw new GatewayError(404, "not_found", "Async task not found");
  if (task.status !== "QUEUED" && task.status !== "PROCESSING") return task;
  const connection = await deps.asyncTasks.getTaskConnection(task.id);
  const revisionId = task.provider_plugin_id;
  if (
    !connection?.baseUrl ||
    connection.secretCiphertext === null ||
    !revisionId ||
    snap.revokedPlugins.has(revisionId)
  )
    return task;

  const revisionSignal = deps.snapshot.pluginRevisionSignal(revisionId);
  const revision =
    resolvePinnedProviderPlugin(revisionId, snap) ??
    (await deps.asyncTasks.loadProviderRevision(revisionId));
  if (!revision) return task;
  const config = revision.config;
  if (!config.async_task_config || !supportsProviderTaskQuery(config)) return task;

  diagnostic.provider_name = revision.name;
  diagnostic.provider_version = revision.version;
  const asyncCfg = config.async_task_config;
  const { method, url, headers } = planTaskQuery({
    baseUrl: connection.baseUrl,
    query: asyncCfg,
    providerHeaders: config.extra_headers,
    channelHeaders: connection.adapterConfig?.extra_headers,
    upstreamTaskId: task.upstream_task_id,
  });
  const secret = deps.snapshot.decryptStoredChannelSecret(
    connection.secretCiphertext,
    task.channel_id,
  );
  const dispatchDeadline = performance.now() + deps.config.attemptTimeoutMs;
  const timeout = AbortSignal.timeout(deps.config.attemptTimeoutMs);
  const signal = AbortSignal.any([revisionSignal, timeout]);
  try {
    signal.throwIfAborted();
    await createChannelSigner(secret, deps.vertexTokens).sign(
      config.auth,
      { method, url, headers, body: new Uint8Array(0) },
      signal,
    );

    diagnostic.dispatch = "uncertain";
    let response: Response;
    try {
      response = await deps.transport.fetch(
        url,
        {
          method,
          headers,
          signal,
          dispatchDeadline,
          onTiming(phase) {
            if (phase === "request_written") diagnostic.dispatch = "sent";
          },
        },
        deps.config.allowPrivateUpstreams,
        deps.config.privateUpstreamCidrs,
      );
    } catch (error) {
      if (error instanceof UpstreamPreDispatchError) {
        diagnostic.dispatch = "not_sent";
        if (error.code === "upstream_capacity")
          throw new GatewayError(
            503,
            "upstream_capacity",
            "Upstream connection capacity unavailable",
          );
        if (error.code !== "upstream_not_dispatched")
          throw new GatewayError(503, "upstream_unreachable", "Could not reach upstream");
        throw upstreamRejection("timeout");
      }
      throw upstreamFailure(error, timeout.aborted).error;
    }
    diagnostic.dispatch = "sent";
    diagnostic.upstream_status = response.status;
    const errorConfig = mergeErrorDiagnostics(
      config.error_diagnostics,
      connection.adapterConfig?.error_diagnostics,
    );
    const requestIdHeader = errorConfig?.request_id_header;
    const upstreamRequestId = safeProviderIdentifier(
      (requestIdHeader && response.headers.get(requestIdHeader)) ||
        response.headers.get("x-request-id") ||
        response.headers.get("request-id"),
    );
    if (upstreamRequestId) diagnostic.upstream_request_id = upstreamRequestId;

    const headerCode = errorConfig?.code_header
      ? safeProviderIdentifier(response.headers.get(errorConfig.code_header))
      : undefined;
    if (headerCode) {
      diagnostic.upstream_business_code = headerCode;
      if (!response.ok) diagnostic.provider_error = { code: headerCode, source: "header" };
    }
    const body = await readTaskPollBody(response, deps.config.maxBodyBytes, signal, diagnostic);
    const rules = [
      ...("error_rules" in config ? (config.error_rules ?? []) : []),
      ...(connection.adapterConfig?.error_rules ?? []),
    ];
    const observation = body && response.ok ? interpretAsyncTaskPoll(body, asyncCfg) : undefined;
    const failedTask = observation?.status === "FAILED";
    const failureCodePath = failedTask && body ? taskFailureCodePath(body, asyncCfg) : undefined;
    const matched = evaluateErrorRules(response.status, body, rules, failureCodePath);
    const independentQueryError =
      body && providerTaskQueryError(body, failureCodePath, errorConfig);
    const taskFailureOnly = failedTask && !matched && !independentQueryError;
    const observationCodePath = taskFailureOnly
      ? (failureCodePath ?? asyncCfg.error_code_path ?? errorConfig?.code_path ?? "error_code")
      : (errorConfig?.code_path ?? asyncCfg.error_code_path ?? "error_code");
    const observedError = observeVideoProviderError(
      body,
      {
        code_path: observationCodePath,
        ...(!taskFailureOnly && errorConfig?.ok_values ? { ok_values: errorConfig.ok_values } : {}),
      },
      matched ?? undefined,
      !response.ok || failedTask,
    );
    if (observedError) {
      const providerError = observedError;
      if (!matched && independentQueryError?.code) providerError.code = independentQueryError.code;
      if (!providerError.code && headerCode) {
        providerError.code = headerCode;
        providerError.source = "header";
      }
      const summary = describeProviderError(errorConfig, headerCode, body);
      const rule =
        providerError.rule_index === undefined ? undefined : rules[providerError.rule_index];
      diagnostic.provider_error = {
        ...providerError,
        ...(summary && summary.code === providerError.code && { summary: summary.summary }),
        ...(rule && { rule_digest: providerErrorRuleDigest(rule) }),
      };
    }
    if (!response.ok) {
      throw upstreamRejection(
        classifyUpstreamHttpRejection(response.status, matched?.retry_kind).kind,
      );
    }
    signal.throwIfAborted();
    if (!body || !observation)
      throw new GatewayError(502, "invalid_upstream", "Upstream returned no task status");
    if (matched || independentQueryError || (!failedTask && observedError))
      throw upstreamRejection(matched?.retry_kind ?? "retryable");
    if (observation.status === "UNOBSERVED")
      throw new GatewayError(502, "invalid_upstream", "Upstream returned no task status");
    diagnostic.observed_task_status = observation.status;
    const result = failedTask
      ? {
          status: "FAILED",
          ...(diagnostic.provider_error?.code && { error_code: diagnostic.provider_error.code }),
        }
      : body;
    const updated = await applyTaskPoll(deps, task, result, observation);
    revisionSignal.throwIfAborted();
    return updated;
  } catch (error) {
    revisionSignal.throwIfAborted();
    if (
      timeout.aborted &&
      diagnostic.observed_task_status === undefined &&
      (diagnostic.upstream_status === undefined ||
        (diagnostic.upstream_status >= 200 && diagnostic.upstream_status < 300))
    )
      throw upstreamRejection("timeout");
    throw error;
  }
}

function observeVideoProviderError(
  body: Record<string, unknown> | undefined,
  diagnostics: Parameters<typeof observeProviderResponse>[3],
  matched: Parameters<typeof observeProviderResponse>[4],
  failed: boolean,
) {
  try {
    return observeProviderResponse("videos", body, undefined, diagnostics, matched, failed)
      .provider_error;
  } catch {
    return observeProviderResponse("videos", body, undefined, undefined, matched, failed)
      .provider_error;
  }
}

async function readTaskPollBody(
  response: Response,
  maxBodyBytes: number,
  signal: AbortSignal,
  diagnostic: TaskPollDiagnostic,
): Promise<Record<string, unknown> | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = await readBounded(
      response.body,
      response.ok ? maxBodyBytes : Math.min(maxBodyBytes, 8192),
      signal,
    );
  } catch (error) {
    if (!response.ok) return undefined;
    if (error instanceof ModelError && error.code === "body_too_large")
      throw new GatewayError(
        502,
        "invalid_upstream",
        "Upstream response exceeds the configured size limit",
      );
    throw upstreamFailure(error, false).error;
  }
  diagnostic.response_body_complete = true;
  try {
    return providerObject(parseProviderJson(utf8FatalDecoder.decode(bytes)));
  } catch (error) {
    if (!response.ok) return undefined;
    if (error instanceof TypeError)
      throw new GatewayError(502, "invalid_upstream_json", "Provider returned invalid UTF-8");
    throw error;
  }
}

async function applyTaskPoll(
  deps: AsyncTaskHandlerDeps,
  task: AsyncTaskRecord,
  result: Record<string, unknown>,
  observation: Exclude<ReturnType<typeof interpretAsyncTaskPoll>, { status: "UNOBSERVED" }>,
): Promise<AsyncTaskRecord> {
  if (observation.status === "SUCCEEDED") {
    return (
      (await deps.asyncTasks.updateFromPoll({
        id: task.id,
        status: "SUCCEEDED",
        refund_eligibility: "NOT_APPLICABLE",
        result_json: result,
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
          result_json: result,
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
          result_json: result,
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
          result_json: result,
        })) ?? task
      );
    }

    if (observation.evidence === "system_error" && task.charge_id) {
      const resolvedTask = await deps
        .resolveRefundableFailure({
          id: task.id,
          max_per_24h: deps.config.maxAutoRefundsPerBillingAccount24h ?? 5,
          result_json: result,
          reason: `Verified upstream system failure (${safeProviderIdentifier(observation.code) ?? "configured code"})`,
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
        result_json: result,
      })) ?? task
    );
  }

  return (
    (await deps.asyncTasks.updateFromPoll({
      id: task.id,
      status: "PROCESSING",
      result_json: result,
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
  action: VideoTaskDiagnostic["action"],
  run: (access: {
    requestHeaders: Record<string, string>;
    snap: ReturnType<AsyncTaskHandlerDeps["snapshot"]["get"]>;
    key: ReturnType<typeof authenticateRequest>["key"];
    billingAccount: ReturnType<typeof authenticateRequest>["billingAccount"];
    trackTask: (task: AsyncTaskRecord) => void;
    diagnostic: VideoTaskDiagnostic;
  }) => Promise<Response>,
): Promise<Response> {
  const requestLog = publicRequestLog(c.req.raw);
  const requestId = requestLog?.id ?? crypto.randomUUID();
  const trace = parseOrCreateTrace(c.req.raw.headers.get("traceparent") ?? undefined);
  const telemetry = new InferenceTelemetry(
    deps,
    "videos",
    requestId,
    trace,
    requestLog?.started ?? performance.now(),
    requestLog,
  );
  const diagnostic: VideoTaskDiagnostic = { action };
  telemetry.observeVideoTask(diagnostic);
  deps.metrics.requestsTotal++;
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
    telemetry.setRequestIdentity(key);
    const check = deps.checkConsoleAdmission(billingAccount, key, "status");
    if (check) await check;
    releaseLimit = await acquireVideoTaskQuota(deps, billingAccount);
    const response = await run({
      requestHeaders: responseHeaders(requestId, trace),
      snap,
      key,
      billingAccount,
      diagnostic,
      trackTask: (task) => trackVideoTask(telemetry, diagnostic, task),
    });
    telemetry.emitAccessLog(response.status, null);
    return response;
  } catch (error) {
    const failure =
      error instanceof ModelError
        ? error
        : new GatewayError(500, "internal_error", "Internal gateway error");
    telemetry.emitAccessLog(failure.status, failure.code, logGatewayErrorMessage(failure.message));
    return errorJson(c, "videos", failure, requestId, trace);
  } finally {
    restoreSocketTimeout?.();
    releaseLimit?.();
    entered?.release();
  }
}

function trackVideoTask(
  telemetry: InferenceTelemetry,
  diagnostic: VideoTaskDiagnostic,
  task: AsyncTaskRecord,
): void {
  diagnostic.task_id = task.id;
  diagnostic.submission_request_id = task.request_id;
  diagnostic.status = task.status;
  telemetry.setModel(task.model);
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
    "poll",
    async ({ requestHeaders, snap, key, billingAccount, trackTask, diagnostic }) => {
      const task = await deps.asyncTasks.getTaskForKey(
        taskId,
        billingAccount.id,
        key.id,
        taskKeyPolicy(c, deps.config, peerAddress),
      );
      if (!task) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      trackTask(task);
      if (task.status !== "QUEUED" && task.status !== "PROCESSING")
        return c.json(formatTaskPayload(task), 200, requestHeaders);

      const result = await waitForTaskPoll(deps, snap, task, c.req.raw.signal, (observation) => {
        diagnostic.poll = observation;
      });
      trackTask(result);
      return c.json(formatTaskPayload(result), 200, requestHeaders);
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
    "list",
    async ({ requestHeaders, key, billingAccount }) => {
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
        requestHeaders,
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
    "cancel",
    async ({ requestHeaders, key, billingAccount, trackTask }) => {
      const updated = await deps.asyncTasks.markUserCancelled(
        taskId,
        billingAccount.id,
        key.id,
        taskKeyPolicy(c, deps.config, peerAddress),
      );
      if (!updated) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      trackTask(updated);
      return c.json(formatTaskPayload(updated), 200, requestHeaders);
    },
  );
}

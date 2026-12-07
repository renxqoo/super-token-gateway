import { ModelError, sanitizeHttpErrorStatus, isConversationalOperation } from "@gateway/ai/values";
import type { RequestFailureKind } from "@gateway/kernel";
import {
  GatewayError,
  readBounded,
  UpstreamPreDispatchError,
  type FastUpstreamResult,
  type UpstreamTimingObserver,
} from "@gateway/contracts";
import {
  classifyUpstreamErrorSubcode,
  evaluateErrorRules,
  formatProtocolError,
  isReviewedOperation,
  parseProviderJson,
  type PreparedUpstreamRequest,
} from "@gateway/ai";
import type {
  AttemptAccounting,
  AttemptAdmission,
  AttemptCandidate,
  AttemptContext,
  AttemptDiagnostics,
  AttemptPricing,
  AttemptRequest,
  AttemptRouting,
  AttemptSettle,
  AttemptSignals,
  AttemptTelemetry,
  RetryAttempt,
} from "./host.ts";
import { channelFailureKind } from "./observation.ts";
import { utf8FatalDecoder } from "../body.ts";
import {
  classifyRequestFailureKind,
  getHeaderValue,
  isRetryableStatus,
  parseRetryAfterMs,
  publicAdaptiveThinkingMessage,
  responseHeaders,
  upstreamFailure,
  upstreamRejectionCode,
} from "./response/http.ts";
import { inspectStreamPrelude } from "./response/stream-prelude.ts";
import { respondToStream } from "./response/stream.ts";
import { handleUnaryResponse } from "./response/unary.ts";
import type { DispatchLease, ModelTransport, OutboundRequest } from "./transport.ts";
import { respondClientAborted } from "./outcome.ts";

const jsonContentType = /^application\/(?:json|[^;\s]+\+json)(?:\s*;|$)/i;

export type ResponseDiagnostics = AttemptDiagnostics & {
  bodyLimit: number;
  codePathDiagnostics: boolean;
  logDiagnostics: boolean;
};

export type AttemptExecutionRouting = AttemptRouting & {
  recordDialFailure(): void;
  preDispatchError(error: UpstreamPreDispatchError): GatewayError;
};

export type AttemptExecution = {
  request: AttemptRequest;
  resources: AttemptAdmission;
  telemetry: AttemptTelemetry;
  accounting: AttemptAccounting;
  attempt: AttemptSignals;
  candidate: AttemptCandidate;
  pricing: AttemptPricing;
  routing: AttemptExecutionRouting;
  prepared: PreparedUpstreamRequest;
  pluginSignal: AbortSignal;
  preRequestAudit: AttemptContext["preRequestAudit"];
  chars: number | undefined;
  authorizedImages: number | undefined;
  settle: AttemptSettle;
  startedAt: number;
  connectTimeoutMs?: number | undefined;
  attemptTimeoutMs: number;
  baseAttemptTimeoutMs: number;
  streamIdleTimeoutMs?: number | undefined;
  deferRateLimitCooldown?: boolean | undefined;
  unaryClientAbortGraceMs: number;
  requireExecutionEvidence: boolean;
  supplierRequiresEvidence: boolean;
  retryBeforeStreamOutput?: boolean;
  firstContentDeadlineRequired?: boolean | undefined;
  dispatch: DispatchLease | undefined;
  transport: ModelTransport;
  admitDispatch(): Promise<Response> | undefined;
  afterHeaders(
    status: number,
    headers: Headers | Record<string, string>,
  ): ResponseDiagnostics | Promise<ResponseDiagnostics>;
};

export async function executeAttempt(input: AttemptExecution): Promise<Response | RetryAttempt> {
  const {
    request,
    resources,
    telemetry,
    accounting,
    attempt,
    candidate,
    routing,
    prepared,
    pluginSignal,
    startedAt,
  } = input;
  const { c, deps, operation, isStream } = request;
  const releaseCustomerBeforeHeaders =
    isStream &&
    isConversationalOperation(operation) &&
    deps.config.streamEstimatedSettlement !== false;
  let fastResult: FastUpstreamResult;
  let transportStarted = false;
  let receivedResponseHeaders = false;
  let connected = false;
  let connectTimedOut = false;
  let cancelConnectTimer: (() => void) | undefined;
  try {
    telemetry.setStage("transport");
    pluginSignal.throwIfAborted();
    const rejected = input.admitDispatch();
    if (rejected) return await rejected;
    const unaryGraceMs = isStream ? 0 : input.unaryClientAbortGraceMs;
    if (unaryGraceMs > 0 && input.dispatch) {
      attempt.enablePostDispatchClientAbortGrace(unaryGraceMs);
    }
    const upstreamRequest: OutboundRequest = {
      method: "POST",
      headers: prepared.headers,
      body: prepared.body as BodyInit,
      onCancelRegister: attempt.onCancelRegister,
      dispatchDeadline: performance.now() + input.attemptTimeoutMs,
    };
    if (prepared.headersValidated) upstreamRequest.headersValidated = true;
    const timingObserver = telemetry.transportObserver;
    const hasConnectTimer =
      request.state?.deadlines !== undefined &&
      input.connectTimeoutMs !== undefined &&
      input.connectTimeoutMs > 0 &&
      input.connectTimeoutMs < input.attemptTimeoutMs;
    const clearConnectTimer = () => {
      connected = true;
      cancelConnectTimer?.();
      cancelConnectTimer = undefined;
    };
    if (hasConnectTimer) {
      cancelConnectTimer = request.state.deadlines.schedule(input.connectTimeoutMs!, () => {
        if (connected || attempt.aborted) return;
        connectTimedOut = true;
        attempt.abort(
          new UpstreamPreDispatchError("upstream_connect", "Upstream connect timed out"),
        );
      });
    }
    const baseObserver =
      unaryGraceMs > 0 && !input.dispatch
        ? graceTimingObserver(attempt, unaryGraceMs, timingObserver)
        : releaseCustomerBeforeHeaders
          ? (phase: Parameters<UpstreamTimingObserver>[0], at: number) => {
              if (phase === "response_headers") receivedResponseHeaders = true;
              timingObserver?.(phase, at);
            }
          : timingObserver;
    if (hasConnectTimer || baseObserver) {
      upstreamRequest.onTiming = (phase, at) => {
        if (
          phase === "connection_ready" ||
          phase === "request_written" ||
          phase === "response_headers"
        ) {
          clearConnectTimer();
        }
        baseObserver?.(phase, at);
      };
    }
    transportStarted = true;
    accounting.setDispatched(true);
    telemetry.noteRoutingDispatch("possible");
    fastResult = input.dispatch
      ? await input.dispatch.fetchFast(upstreamRequest)
      : await input.transport.send(prepared.url, upstreamRequest);
    clearConnectTimer();
    if (unaryGraceMs > 0 && !attempt.hasPostDispatchGrace) {
      attempt.enablePostDispatchClientAbortGrace(unaryGraceMs);
    }
  } catch (err) {
    cancelConnectTimer?.();
    cancelConnectTimer = undefined;
    const isPreDispatch =
      err instanceof UpstreamPreDispatchError || (connectTimedOut && !connected);
    if (operation === "videos" && transportStarted && !isPreDispatch) {
      resources.setVideoAdmissionRetained(true);
    }
    attempt.finishExchange();
    if (isPreDispatch) {
      accounting.setDispatched(false);
      telemetry.noteRoutingDispatch("not_sent");
    }
    if (pluginSignal.aborted) throw pluginSignal.reason;
    if (!transportStarted && err instanceof ModelError && err.code === "no_route") {
      routing.channel.release();
      return { outcome: "FAILED", error: err };
    }
    const quotaLost = resources.quotaLost(true);
    if (resources.interrupted(true)) {
      routing.channel.release();
      routing.releaseBackups();
      const releaseCustomer =
        transportStarted &&
        !isPreDispatch &&
        releaseCustomerBeforeHeaders &&
        !receivedResponseHeaders &&
        c.req.raw.signal.aborted &&
        !resources.serverInterrupted(true);
      await accounting.finalizeHold(
        isPreDispatch && !accounting.unknownAttempt
          ? "release"
          : releaseCustomer
            ? "release_customer"
            : "unknown",
      );
      throw resources.admissionError(quotaLost);
    }
    const preDispatchErr =
      err instanceof UpstreamPreDispatchError
        ? err
        : connectTimedOut
          ? new UpstreamPreDispatchError("upstream_connect", "Upstream connect timed out")
          : null;
    const classified = preDispatchErr ? routing.preDispatchError(preDispatchErr) : null;
    const failure = upstreamFailure(preDispatchErr ?? err, attempt.aborted);
    const healthFailureKind: RequestFailureKind = connectTimedOut
      ? "connect_error"
      : (classifyRequestFailureKind(failure.diagnosticCode) ??
        (attempt.aborted ? "first_content_timeout" : "stream_interrupted"));
    telemetry.setFailureKind?.(healthFailureKind);
    telemetry.recordAttemptFailure(
      failure.diagnosticCode,
      channelFailureKind(failure.diagnosticCode),
      undefined,
      isPreDispatch ? "pre_dispatch" : "transport",
    );
    deps.healthCollector?.recordAttemptOutcome({
      channelId: candidate.channel.id,
      model: request.model.name,
      success: false,
      failureKind: healthFailureKind,
    });
    request.state?.adaptiveRouting?.observeChannel(candidate.channel.id, false);
    if (isPreDispatch && preDispatchErr) {
      const kind = preDispatchErr.code;
      deps.metrics.recordUpstreamError(candidate.channel.name, kind);
      if (kind === "upstream_connect" || kind === "upstream_tls" || kind === "upstream_dns") {
        routing.recordDialFailure();
      }
      routing.channel.release();
    } else {
      deps.metrics.recordUpstreamError(candidate.channel.name, failure.metricKind);
      routing.channel.fail("retryable", undefined, performance.now() - startedAt);
    }
    const outcome = isPreDispatch ? "FAILED" : "UNKNOWN";
    if (outcome === "UNKNOWN") accounting.noteUnknownAttempt();
    return { outcome, error: classified ?? failure.error, failureKind: healthFailureKind };
  }

  const upstreamResp = fastResult.fast ? null : fastResult.response;
  telemetry.noteRoutingDispatch("sent");
  const upstreamStatus = fastResult.fast ? fastResult.status : fastResult.response.status;
  const videoMayHaveStarted =
    operation === "videos" &&
    (upstreamStatus < 400 || upstreamStatus === 408 || upstreamStatus >= 500);
  if (videoMayHaveStarted) resources.setVideoAdmissionRetained(true);
  const upstreamHeaders = fastResult.fast ? fastResult.headers : fastResult.response.headers;
  const observed = input.afterHeaders(upstreamStatus, upstreamHeaders);
  const diagnostics = observed instanceof Promise ? await observed : observed;

  if (pluginSignal.aborted) {
    attempt.dispose();
    void upstreamResp?.body?.cancel(pluginSignal.reason).catch(() => undefined);
    throw pluginSignal.reason;
  }
  const latencyMs = performance.now() - startedAt;
  telemetry.setLatency(latencyMs);
  if (upstreamStatus < 200 || upstreamStatus >= 300) {
    return rejectUpstreamStatus(input, {
      fastResult,
      upstreamResp,
      upstreamStatus,
      upstreamHeaders,
      diagnostics,
      videoMayHaveStarted,
      latencyMs,
    });
  }

  const upstreamContentType =
    (fastResult.fast
      ? fastResult.contentType || getHeaderValue(fastResult.headers, "content-type")
      : fastResult.response.headers.get("content-type")) ?? "application/json";
  const isUpstreamSse = upstreamContentType.toLowerCase().includes("text/event-stream");
  const isUpstreamJson = jsonContentType.test(upstreamContentType);
  if (!isStream && !isUpstreamJson && isReviewedOperation(operation)) {
    telemetry.setStage("http_response");
    attempt.finishExchange();
    await upstreamResp?.body?.cancel().catch(() => undefined);
    throw new GatewayError(
      502,
      "invalid_upstream",
      isUpstreamSse
        ? "Upstream returned SSE for a non-streaming request"
        : "Upstream returned a non-JSON response",
    );
  }
  const isFakeJsonOnStream =
    isStream && !isUpstreamSse && isUpstreamJson && !prepared.streamFraming.binary;

  const context: AttemptContext = {
    request,
    resources,
    telemetry,
    accounting,
    attempt,
    candidate,
    pricing: input.pricing,
    prepared,
    pluginSignal,
    upstreamResp,
    fastResult,
    upstreamStatus,
    upstreamContentType,
    isUpstreamSse,
    isUpstreamJson,
    isFakeJsonOnStream,
    latencyMs,
    startedAt,
    chars: input.chars,
    authorizedImages: input.authorizedImages,
    preRequestAudit: input.preRequestAudit,
    settle: input.settle,
    rejectedOutcome: routing.rejectedOutcome,
    releaseBackups: routing.releaseBackups,
    channel: routing.channel,
    holdChannel: routing.holdChannel,
    describeFailure: diagnostics.describeFailure,
    describeEventFailure: diagnostics.describeEventFailure,
  };
  if (operation === "videos" || (!isStream && !isUpstreamSse) || isFakeJsonOnStream) {
    return handleUnaryResponse(context);
  }

  const isWasmStreamProvider =
    prepared.resolvedProvider.kind === "WASM" &&
    prepared.resolvedProvider.config.hooks.includes("adapt_stream_event") &&
    isConversationalOperation(operation);
  const tracedUpstreamProtocol =
    prepared.upstreamProtocol ??
    (!isWasmStreamProvider && isConversationalOperation(operation) ? operation : null);
  const prelude = await inspectStreamPrelude(
    context,
    isWasmStreamProvider,
    tracedUpstreamProtocol,
    input.retryBeforeStreamOutput,
    input.firstContentDeadlineRequired,
  );
  if ("outcome" in prelude) return prelude;

  routing.releaseBackups();
  return respondToStream(
    context,
    prelude.upstreamBody,
    tracedUpstreamProtocol,
    prelude.wasmPrelude,
    isWasmStreamProvider,
    input.streamIdleTimeoutMs ?? input.baseAttemptTimeoutMs,
    prelude.fastSseBody,
  );
}

function graceTimingObserver(
  attempt: AttemptSignals,
  graceMs: number,
  timingObserver: UpstreamTimingObserver | undefined,
): UpstreamTimingObserver {
  return (phase, at) => {
    if (
      phase === "connection_ready" ||
      phase === "request_written" ||
      phase === "response_headers"
    ) {
      attempt.enablePostDispatchClientAbortGrace(graceMs);
    }
    timingObserver?.(phase, at);
  };
}

async function rejectUpstreamStatus(
  input: AttemptExecution,
  response: {
    fastResult: FastUpstreamResult;
    upstreamResp: Response | null;
    upstreamStatus: number;
    upstreamHeaders: Headers | Record<string, string>;
    diagnostics: ResponseDiagnostics;
    videoMayHaveStarted: boolean;
    latencyMs: number;
  },
): Promise<Response | RetryAttempt> {
  const { request, resources, telemetry, accounting, attempt, candidate, routing, prepared } =
    input;
  const { c, deps, operation, requestId, trace } = request;
  const { fastResult, upstreamResp, upstreamStatus, upstreamHeaders, diagnostics, latencyMs } =
    response;
  const { describeFailure, bodyLimit: diagnosticBodyLimit, logDiagnostics } = diagnostics;
  telemetry.setStage("http_response");
  let detail = describeFailure?.();
  let confirmedNotExecuted = false;
  const contentType = getHeaderValue(upstreamHeaders, "content-type") ?? "";
  const jsonError = jsonContentType.test(contentType);
  const rules = prepared.mergedOverrides.error_rules;
  const needsEvidence =
    (input.requireExecutionEvidence ||
      input.supplierRequiresEvidence ||
      response.videoMayHaveStarted) &&
    rules.some(
      (rule) =>
        rule.execution === "NOT_EXECUTED" && rule.when_http_status?.includes(upstreamStatus),
    );
  const needsDiagnostic =
    !detail &&
    describeFailure &&
    diagnosticBodyLimit > 0 &&
    (diagnostics.codePathDiagnostics || (logDiagnostics && upstreamStatus >= 400));
  const needsSubcodeInspection =
    upstreamStatus === 400 ||
    upstreamStatus === 401 ||
    upstreamStatus === 402 ||
    upstreamStatus === 403 ||
    upstreamStatus === 429;
  let parsedErrorBody: unknown;
  if (jsonError && (needsEvidence || needsDiagnostic || needsSubcodeInspection)) {
    const evidenceLimit = Math.min(deps.config.maxBodyBytes, 8192);
    const bodyLimit = needsEvidence
      ? evidenceLimit
      : Math.max(diagnosticBodyLimit, needsSubcodeInspection ? 4096 : 0);
    try {
      const signal = attempt.signal();
      const bytes = fastResult.fast
        ? fastResult.body
        : (deps.transport.bufferedBody(fastResult.response) ??
          (needsEvidence || logDiagnostics || needsSubcodeInspection
            ? await readBounded(
                fastResult.response.body,
                bodyLimit,
                needsEvidence ? signal : AbortSignal.any([signal, AbortSignal.timeout(200)]),
              )
            : undefined));
      signal.throwIfAborted();
      if (bytes?.byteLength && bytes.byteLength <= bodyLimit) {
        const body = parseProviderJson(utf8FatalDecoder.decode(bytes));
        parsedErrorBody = body;
        if (needsEvidence)
          confirmedNotExecuted =
            evaluateErrorRules(upstreamStatus, body, rules)?.execution === "NOT_EXECUTED";
        if (bytes.byteLength <= diagnosticBodyLimit) detail ??= describeFailure?.(body);
      }
    } catch {
      confirmedNotExecuted = false;
    }
  }
  if (response.videoMayHaveStarted && confirmedNotExecuted) {
    resources.setVideoAdmissionRetained(false);
  }
  if (input.pluginSignal.aborted) {
    attempt.dispose();
    void upstreamResp?.body?.cancel(input.pluginSignal.reason).catch(() => undefined);
    throw input.pluginSignal.reason;
  }
  if (input.requireExecutionEvidence && resources.interrupted(true)) {
    attempt.dispose();
    void upstreamResp?.body?.cancel().catch(() => undefined);
    routing.channel.release();
    routing.releaseBackups();
    await accounting.finalizeHold("unknown");
    throw resources.admissionError(resources.quotaLost(true));
  }
  const subcode = needsSubcodeInspection
    ? classifyUpstreamErrorSubcode(upstreamStatus, parsedErrorBody)
    : null;
  const baseRetryKind = isRetryableStatus(upstreamStatus);
  const effectiveRetryKind: "rate_limit" | "auth_error" | "quota_depleted" | "retryable" | null =
    subcode === "upstream_quota_depleted"
      ? "quota_depleted"
      : subcode === "auth_error"
        ? "auth_error"
        : baseRetryKind;
  const healthFailureKind: RequestFailureKind =
    effectiveRetryKind === "quota_depleted"
      ? "upstream_quota_depleted"
      : effectiveRetryKind === "auth_error"
        ? "auth_error"
        : effectiveRetryKind === "rate_limit"
          ? "rate_limited_429"
          : effectiveRetryKind === "retryable"
            ? "upstream_5xx"
            : "client_error";
  telemetry.setFailureKind?.(healthFailureKind);
  telemetry.recordAttemptFailure(
    "upstream_http_error",
    effectiveRetryKind === "quota_depleted"
      ? "auth_error"
      : (effectiveRetryKind ??
          (upstreamStatus >= 400 && upstreamStatus < 500 ? "client_error" : "other")),
    detail,
  );
  attempt.dispose();
  void upstreamResp?.body?.cancel().catch(() => undefined);
  resources.clearChannelLimit();
  const outcome = routing.rejectedOutcome(confirmedNotExecuted);
  if (effectiveRetryKind) {
    const quarantine =
      candidate.channel.routing_policy?.quarantine &&
      typeof candidate.channel.routing_policy.quarantine === "object"
        ? (candidate.channel.routing_policy.quarantine as Record<string, unknown>)
        : undefined;
    const retryAfterMs = parseRetryAfterMs(getHeaderValue(upstreamHeaders, "retry-after"));
    deps.metrics.recordUpstreamError(candidate.channel.name, `http_${upstreamStatus}`);
    deps.healthCollector?.recordAttemptOutcome({
      channelId: candidate.channel.id,
      model: request.model.name,
      success: false,
      failureKind: healthFailureKind,
    });
    request.state?.adaptiveRouting?.observeChannel(candidate.channel.id, false);
    if (effectiveRetryKind === "quota_depleted") {
      const quotaMs =
        typeof quarantine?.quota_depleted_ms === "number" ? quarantine.quota_depleted_ms : 300_000;
      routing.channel.fail("quota_depleted", quotaMs, latencyMs);
    } else if (effectiveRetryKind === "auth_error") {
      const authMs =
        typeof quarantine?.auth_error_ms === "number" ? quarantine.auth_error_ms : undefined;
      routing.channel.fail("auth_error", authMs, latencyMs);
    } else if (effectiveRetryKind === "rate_limit") {
      if (!input.deferRateLimitCooldown) {
        routing.channel.fail("rate_limit", retryAfterMs, latencyMs);
      }
    } else {
      routing.channel.fail("retryable", retryAfterMs, latencyMs);
    }
    return {
      outcome,
      statusCode: upstreamStatus,
      retryAfterMs,
      failureKind: healthFailureKind,
      error: new GatewayError(
        effectiveRetryKind === "rate_limit" ? 429 : 502,
        upstreamRejectionCode(effectiveRetryKind),
        `Upstream returned HTTP ${upstreamStatus}`,
      ),
    };
  }
  routing.channel.release();
  routing.releaseBackups();
  await accounting.finishFailedRequest();
  if (c.req.raw.signal.aborted) return respondClientAborted(telemetry);
  const clientStatus = sanitizeHttpErrorStatus(upstreamStatus, 502);
  const rejected = clientStatus === upstreamStatus;
  const code = rejected ? "upstream_client_error" : "upstream_error";
  const adaptiveThinkingMessage =
    operation === "messages" && upstreamStatus === 400
      ? publicAdaptiveThinkingMessage(detail, candidate.route.upstream_model)
      : undefined;
  telemetry.emitAccessLog(clientStatus, code);
  return c.json(
    formatProtocolError(
      operation,
      clientStatus,
      code,
      rejected
        ? (adaptiveThinkingMessage ?? `Upstream rejected request with HTTP ${upstreamStatus}`)
        : `Upstream returned HTTP ${upstreamStatus}`,
      requestId,
    ),
    clientStatus,
    responseHeaders(requestId, trace),
  );
}

import { ModelError, isConversationalOperation } from "@gateway/ai/values";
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
  classifyUpstreamSemanticError,
  formatProtocolError,
  inspectProviderUnaryResponse,
  isReviewedOperation,
  parseProviderJson,
  type MatchedProviderError,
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
  classifyUpstreamHttpRejection,
  parseRetryAfterMs,
  publicAdaptiveThinkingMessage,
  responseHeaders,
  upstreamFailure,
  upstreamRejection,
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
  firstContentDeadlineMs?: number | undefined;
  baseAttemptTimeoutMs: number;
  streamIdleTimeoutMs?: number | undefined;
  deferRateLimitCooldown?: boolean | undefined;
  isFailover?: boolean | undefined;
  unaryClientAbortGraceMs: number;
  requireExecutionEvidence: boolean;
  supplierRequiresEvidence: boolean;
  retryBeforeStreamOutput?: boolean;
  firstContentDeadlineRequired?: boolean | undefined;
  dispatch: DispatchLease | undefined;
  transport: ModelTransport;
  admitDispatch(): Promise<Response | RetryAttempt | undefined> | undefined;
  markProviderSend?(): void;
  markProviderNotSent?(): Promise<void>;
  startDispatch?(): RetryAttempt | undefined;
  finishDispatch?(possiblySent: boolean): Promise<void> | undefined;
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
  const dispatchDeadline = Math.min(
    startedAt + input.attemptTimeoutMs,
    input.firstContentDeadlineMs ?? Infinity,
  );
  let fastResult: FastUpstreamResult;
  let transportStarted = false;
  let receivedResponseHeaders = false;
  let connected = false;
  let connectTimedOut = false;
  let cancelConnectTimer: (() => void) | undefined;
  try {
    telemetry.setStage("transport");
    pluginSignal.throwIfAborted();
    if (attempt.aborted) throw attempt.reason;
    const rejected = input.admitDispatch();
    if (rejected) {
      const result = await rejected;
      pluginSignal.throwIfAborted();
      if (attempt.aborted) throw attempt.reason;
      if (result) return result;
    }
    if (performance.now() >= dispatchDeadline) {
      throw new GatewayError(504, "upstream_timeout", "Request exceeded first-byte timeout budget");
    }
    const stopped = input.startDispatch?.();
    if (stopped) {
      await input.finishDispatch?.(false);
      return stopped;
    }
    input.markProviderSend?.();
    const unaryGraceMs = isStream ? 0 : input.unaryClientAbortGraceMs;
    if (unaryGraceMs > 0 && input.dispatch) {
      attempt.enablePostDispatchClientAbortGrace(unaryGraceMs);
    }
    const upstreamRequest: OutboundRequest = {
      method: "POST",
      headers: prepared.headers,
      body: prepared.body as BodyInit,
      onCancelRegister: attempt.onCancelRegister,
      dispatchDeadline,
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
    input.finishDispatch?.(true);
    if (unaryGraceMs > 0 && !attempt.hasPostDispatchGrace) {
      attempt.enablePostDispatchClientAbortGrace(unaryGraceMs);
    }
  } catch (err) {
    cancelConnectTimer?.();
    cancelConnectTimer = undefined;
    const isPreDispatch =
      !transportStarted ||
      err instanceof UpstreamPreDispatchError ||
      (connectTimedOut && !connected);
    const cancellation = input.finishDispatch?.(!isPreDispatch);
    if (cancellation) await cancellation;
    if (operation === "videos" && transportStarted && !isPreDispatch) {
      resources.setVideoAdmissionRetained(true);
    }
    attempt.finishExchange();
    if (isPreDispatch) {
      await input.markProviderNotSent?.();
      accounting.setDispatched(false);
      accounting.noteRejectedAttempt();
      telemetry.noteRoutingDispatch("not_sent");
    }
    if (pluginSignal.aborted) throw pluginSignal.reason;
    if (
      !transportStarted &&
      err instanceof ModelError &&
      (err.code === "no_route" || err.code === "upstream_timeout")
    ) {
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
    if (!transportStarted && attempt.aborted) {
      routing.channel.release();
      return { outcome: "FAILED", error: upstreamFailure(err, true).error };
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
    deferRateLimitCooldown: input.deferRateLimitCooldown,
    isFailover: input.isFailover,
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
    ...(diagnostics.observePreludeCorrelation && {
      observePreludeCorrelation: diagnostics.observePreludeCorrelation,
    }),
    observeResponse: diagnostics.observeResponse,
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
  const { c, billingAccount, deps, operation, requestId, trace } = request;
  const { fastResult, upstreamResp, upstreamStatus, upstreamHeaders, diagnostics, latencyMs } =
    response;
  const { describeFailure, bodyLimit: diagnosticBodyLimit, logDiagnostics } = diagnostics;
  telemetry.setStage("http_response");
  let detail = describeFailure?.();
  let matched: MatchedProviderError | null = null;
  let confirmedNotExecuted = false;
  const contentType = getHeaderValue(upstreamHeaders, "content-type") ?? "";
  const jsonError = jsonContentType.test(contentType);
  const rules = prepared.mergedOverrides.error_rules;
  const hasApplicableRules = rules.some((rule) => rule.when_http_status?.includes(upstreamStatus));
  const hasWasmHook =
    prepared.resolvedProvider.kind === "WASM" &&
    prepared.resolvedProvider.config.hooks.includes("adapt_response");
  const needsClassification = hasApplicableRules || hasWasmHook;
  const needsEvidence =
    input.requireExecutionEvidence ||
    input.supplierRequiresEvidence ||
    response.videoMayHaveStarted;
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
    upstreamStatus === 413 ||
    upstreamStatus === 422 ||
    upstreamStatus === 429;
  let parsedErrorBody: unknown;
  if (
    jsonError &&
    (needsClassification ||
      needsDiagnostic ||
      logDiagnostics ||
      needsSubcodeInspection ||
      diagnostics.observePreludeCorrelation)
  ) {
    const bodyLimit = Math.min(
      deps.config.maxBodyBytes,
      needsClassification ? 8192 : Math.max(diagnosticBodyLimit, needsSubcodeInspection ? 4096 : 0),
    );
    try {
      const attemptSignal = attempt.signal();
      const signal = needsClassification
        ? attemptSignal
        : AbortSignal.any([attemptSignal, AbortSignal.timeout(200)]);
      const bytes = fastResult.fast
        ? fastResult.body
        : (deps.transport.bufferedBody(fastResult.response) ??
          (needsClassification ||
          logDiagnostics ||
          needsSubcodeInspection ||
          diagnostics.observePreludeCorrelation
            ? await readBounded(fastResult.response.body, bodyLimit, signal)
            : undefined));
      signal.throwIfAborted();
      if (bytes?.byteLength && bytes.byteLength <= bodyLimit) {
        telemetry.observeAttempt({ response_body_complete: true });
        const body = parseProviderJson(utf8FatalDecoder.decode(bytes));
        parsedErrorBody = body;
        if (body && typeof body === "object" && !Array.isArray(body)) {
          const fields = body as Record<string, unknown>;
          try {
            if (needsClassification) {
              const inspected = await inspectProviderUnaryResponse(
                prepared,
                operation,
                candidate.route.upstream_model,
                { status: upstreamStatus, headers: upstreamHeaders, body: fields },
                () => ({ tenantId: billingAccount.id, signal }),
              );
              signal.throwIfAborted();
              matched = inspected.error;
              if (needsEvidence) confirmedNotExecuted = matched?.execution === "NOT_EXECUTED";
            }
          } finally {
            diagnostics.observeResponse(fields, undefined, matched ?? undefined);
          }
        }
        if (bytes.byteLength <= diagnosticBodyLimit) detail ??= describeFailure?.(body);
      }
    } catch {
      void 0;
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
  const semanticError =
    subcode === null && (!matched?.retry_kind || matched.retry_kind === "client_error")
      ? classifyUpstreamSemanticError(upstreamStatus, parsedErrorBody)
      : null;
  const { kind, retryKind, failureKind } = classifyUpstreamHttpRejection(
    upstreamStatus,
    subcode === "upstream_quota_depleted"
      ? "quota_depleted"
      : (matched?.retry_kind ?? (semanticError ? "client_error" : undefined)),
  );
  const canSemanticFallback =
    (semanticError === "context_window_exceeded" && request.hasContextWindowFallback === true) ||
    (semanticError === "content_policy_violation" && request.hasContentPolicyFallback === true);
  if (canSemanticFallback) confirmedNotExecuted = true;
  const adaptiveThinkingMessage =
    kind === "client_error" && operation === "messages" && upstreamStatus === 400
      ? publicAdaptiveThinkingMessage(detail, candidate.route.upstream_model)
      : undefined;
  const baseRejection = upstreamRejection(kind, adaptiveThinkingMessage);
  const rejection = canSemanticFallback
    ? new GatewayError(
        upstreamStatus === 413 ? 413 : 400,
        semanticError === "context_window_exceeded"
          ? "context_length_exceeded"
          : "content_policy_violation",
        typeof detail === "string" ? detail : baseRejection.message,
      )
    : baseRejection;
  telemetry.recordAttemptFailure(rejection.code, failureKind, detail);
  attempt.dispose();
  void upstreamResp?.body?.cancel().catch(() => undefined);
  resources.clearChannelLimit();
  const outcome = routing.rejectedOutcome(confirmedNotExecuted);
  if (retryKind && retryKind !== "client_error") {
    const healthFailureKind: RequestFailureKind =
      retryKind === "quota_depleted"
        ? "upstream_quota_depleted"
        : retryKind === "auth_error"
          ? "auth_error"
          : retryKind === "rate_limit"
            ? "rate_limited_429"
            : "upstream_5xx";
    telemetry.setFailureKind?.(healthFailureKind);
    const quarantine =
      candidate.channel.routing_policy?.quarantine &&
      typeof candidate.channel.routing_policy.quarantine === "object"
        ? (candidate.channel.routing_policy.quarantine as Record<string, unknown>)
        : undefined;
    const retryAfterMs =
      matched?.retry_after_ms ?? parseRetryAfterMs(getHeaderValue(upstreamHeaders, "retry-after"));
    deps.metrics.recordUpstreamError(candidate.channel.name, `http_${upstreamStatus}`);
    deps.healthCollector?.recordAttemptOutcome({
      channelId: candidate.channel.id,
      model: request.model.name,
      success: false,
      failureKind: healthFailureKind,
    });
    request.state?.adaptiveRouting?.observeChannel(candidate.channel.id, false);
    if (retryKind === "quota_depleted") {
      const quotaMs =
        typeof quarantine?.quota_depleted_ms === "number" ? quarantine.quota_depleted_ms : 300_000;
      routing.channel.fail("quota_depleted", quotaMs, latencyMs);
    } else if (retryKind === "auth_error") {
      const authMs =
        typeof quarantine?.auth_error_ms === "number" ? quarantine.auth_error_ms : undefined;
      routing.channel.fail("auth_error", authMs, latencyMs);
    } else if (retryKind === "rate_limit") {
      if (!input.deferRateLimitCooldown) {
        routing.channel.fail("rate_limit", retryAfterMs, latencyMs);
      }
    } else {
      routing.channel.fail("retryable", retryAfterMs, latencyMs);
    }
    return {
      outcome,
      retryAfterMs,
      failureKind: healthFailureKind,
      error: rejection,
    };
  }
  routing.channel.release();
  if (canSemanticFallback && semanticError) {
    deps.healthCollector?.recordAttemptOutcome({
      channelId: candidate.channel.id,
      model: request.model.name,
      success: false,
      failureKind: "client_error",
    });
    return {
      outcome,
      failureKind: "client_error",
      error: rejection,
      semanticFallback: semanticError,
    };
  }
  routing.releaseBackups();
  await accounting.finishFailedRequest();
  const aborted = c.req.raw.signal.aborted;
  if (aborted || failureKind === "client_error") {
    deps.healthCollector?.recordAttemptOutcome({
      channelId: candidate.channel.id,
      model: request.model.name,
      success: false,
      failureKind: aborted ? "client_aborted" : "client_error",
    });
  }
  if (aborted) return respondClientAborted(telemetry);
  telemetry.emitAccessLog(rejection.status, rejection.code);
  return c.json(
    formatProtocolError(operation, rejection.status, rejection.code, rejection.message, requestId),
    rejection.status,
    responseHeaders(requestId, trace),
  );
}

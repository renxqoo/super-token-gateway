import { ModelError, isConversationalOperation } from "@gateway/ai/values";
import {
  GatewayError,
  readBounded,
  UpstreamPreDispatchError,
  type FastUpstreamResult,
  type UpstreamTimingObserver,
} from "@gateway/contracts";
import {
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
  attemptTimeoutMs: number;
  baseAttemptTimeoutMs: number;
  unaryClientAbortGraceMs: number;
  requireExecutionEvidence: boolean;
  supplierRequiresEvidence: boolean;
  retryBeforeStreamOutput?: boolean;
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
    if (unaryGraceMs > 0 && !input.dispatch) {
      upstreamRequest.onTiming = graceTimingObserver(attempt, unaryGraceMs, timingObserver);
    } else if (releaseCustomerBeforeHeaders) {
      upstreamRequest.onTiming = (phase, at) => {
        if (phase === "response_headers") receivedResponseHeaders = true;
        timingObserver?.(phase, at);
      };
    } else if (timingObserver) {
      upstreamRequest.onTiming = timingObserver;
    }
    transportStarted = true;
    accounting.setDispatched(true);
    telemetry.noteRoutingDispatch("possible");
    fastResult = input.dispatch
      ? await input.dispatch.fetchFast(upstreamRequest)
      : await input.transport.send(prepared.url, upstreamRequest);
    if (unaryGraceMs > 0 && !attempt.hasPostDispatchGrace) {
      attempt.enablePostDispatchClientAbortGrace(unaryGraceMs);
    }
  } catch (err) {
    const isPreDispatch = err instanceof UpstreamPreDispatchError;
    if (operation === "videos" && transportStarted && !isPreDispatch) {
      resources.setVideoAdmissionRetained(true);
    }
    attempt.finishExchange();
    if (isPreDispatch) {
      accounting.setDispatched(false);
      accounting.noteRejectedAttempt();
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
    const classified = isPreDispatch ? routing.preDispatchError(err) : null;
    const failure = upstreamFailure(err, attempt.aborted);
    telemetry.recordAttemptFailure(
      failure.diagnosticCode,
      channelFailureKind(failure.diagnosticCode),
      undefined,
      isPreDispatch ? "pre_dispatch" : "transport",
    );
    if (isPreDispatch) {
      const kind = err.code;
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
    return { outcome, error: classified ?? failure.error };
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
  );
  if ("outcome" in prelude) return prelude;

  routing.releaseBackups();
  return respondToStream(
    context,
    prelude.upstreamBody,
    tracedUpstreamProtocol,
    prelude.wasmPrelude,
    isWasmStreamProvider,
    input.baseAttemptTimeoutMs,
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
  if (jsonError && (needsClassification || needsDiagnostic || logDiagnostics)) {
    const bodyLimit = needsClassification
      ? Math.min(deps.config.maxBodyBytes, 8192)
      : diagnosticBodyLimit;
    try {
      const attemptSignal = attempt.signal();
      const signal = needsClassification
        ? attemptSignal
        : AbortSignal.any([attemptSignal, AbortSignal.timeout(200)]);
      const bytes = fastResult.fast
        ? fastResult.body
        : (deps.transport.bufferedBody(fastResult.response) ??
          (needsClassification || logDiagnostics
            ? await readBounded(fastResult.response.body, bodyLimit, signal)
            : undefined));
      signal.throwIfAborted();
      if (bytes?.byteLength && bytes.byteLength <= bodyLimit) {
        telemetry.observeAttempt({ response_body_complete: true });
        const body = parseProviderJson(utf8FatalDecoder.decode(bytes));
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
  const { kind, retryKind, failureKind } = classifyUpstreamHttpRejection(
    upstreamStatus,
    matched?.retry_kind,
  );
  const adaptiveThinkingMessage =
    kind === "client_error" && operation === "messages" && upstreamStatus === 400
      ? publicAdaptiveThinkingMessage(detail, candidate.route.upstream_model)
      : undefined;
  const rejection = upstreamRejection(kind, adaptiveThinkingMessage);
  telemetry.recordAttemptFailure(rejection.code, failureKind, detail);
  attempt.dispose();
  void upstreamResp?.body?.cancel().catch(() => undefined);
  resources.clearChannelLimit();
  const outcome = routing.rejectedOutcome(confirmedNotExecuted);
  if (retryKind && retryKind !== "client_error") {
    const retryAfterMs =
      matched?.retry_after_ms ?? parseRetryAfterMs(getHeaderValue(upstreamHeaders, "retry-after"));
    deps.metrics.recordUpstreamError(candidate.channel.name, `http_${upstreamStatus}`);
    routing.channel.fail(retryKind, retryAfterMs, latencyMs);
    return { outcome, error: rejection };
  }
  routing.channel.release();
  routing.releaseBackups();
  await accounting.finishFailedRequest();
  if (c.req.raw.signal.aborted) return respondClientAborted(telemetry);
  telemetry.emitAccessLog(rejection.status, rejection.code);
  return c.json(
    formatProtocolError(operation, rejection.status, rejection.code, rejection.message, requestId),
    rejection.status,
    responseHeaders(requestId, trace),
  );
}

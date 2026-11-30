import { isConversationalOperation } from "@gateway/plugin-engine";
import { GatewayError } from "@gateway/contracts";
import { describeProviderError, evaluateErrorRules } from "@gateway/plugin-engine";
import { formatProtocolError, parseProviderJson } from "@gateway/protocol";
import { readBounded, UpstreamPreDispatchError } from "@gateway/runtime";
import type { FastUpstreamResult } from "@gateway/runtime";
import type { EffectiveCustomerPrice } from "../pricing.ts";
import {
  parseRetryAfterMs,
  prepareUpstreamRequest,
  tryPrepareUpstreamRequestSync,
} from "../upstream.ts";
import type { PreparedUpstreamRequest } from "../upstream-payload.ts";
import { isReviewedOperation } from "../upstream-stream.ts";
import type { InferenceRequest } from "./types.ts";
import {
  responseHeaders,
  isRetryableStatus,
  getHeaderValue,
  sanitizeHttpErrorStatus,
  upstreamFailure,
} from "./http.ts";
import { utf8FatalDecoder } from "./body.ts";
import type { RouteInput, RouteOutputAdmission } from "./policy.ts";
import { channelFailureKind } from "./telemetry.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { InferenceResources } from "./resources.ts";
import type { InferenceAccounting } from "./accounting.ts";
import type { InferenceRoutes } from "./candidates.ts";
import {
  isRouteCompatibilityError,
  type UpstreamPreparation,
  type DispatchReservation,
} from "./upstream-attempt.ts";
import type { AttemptResponse, RetryAttempt } from "./attempt-response.ts";
import { rejectedAttemptOutcome, supplierReconciliation } from "./failover-policy.ts";
import { handleUnaryResponse } from "./unary.ts";
import { inspectStreamPrelude } from "./stream-prelude.ts";
import { respondToStream } from "./stream.ts";

const jsonContentType = /^application\/(?:json|[^;\s]+\+json)(?:\s*;|$)/i;

export async function dispatchInferenceAttempt(
  request: InferenceRequest,
  resources: InferenceResources,
  telemetry: InferenceTelemetry,
  accounting: InferenceAccounting,
  routes: InferenceRoutes,
  reservation: DispatchReservation,
  preparation: UpstreamPreparation,
  output: RouteOutputAdmission,
  options: {
    cursor: number;
    attemptId: string;
    attemptNumber: number;
    attemptTimeoutMs: number;
    baseAttemptTimeoutMs: number;
    preparedAttempt: PreparedUpstreamRequest | null;
    attemptInput: RouteInput;
    candBilling: EffectiveCustomerPrice;
    hasIdempotencyKey: boolean;
  },
): Promise<Response | RetryAttempt> {
  const { c, deps, operation, requestId, trace, isStream, isMultipartOp, routing } = request;
  const { requireExecutionEvidence } = routing.failover;
  const {
    cursor,
    attemptId: activeAttemptId,
    attemptNumber,
    attemptTimeoutMs,
    baseAttemptTimeoutMs,
    preparedAttempt,
    attemptInput,
    candBilling,
    hasIdempotencyKey,
  } = options;
  const {
    body: attemptBody,
    measurement,
    chars,
    pluginSignal,
    audit: preRequestAudit,
  } = attemptInput;
  const entry = routes.selected[cursor]!;
  const cand = entry.route;
  const hasBackup = cursor + 1 < routes.selected.length;
  const singleRoute = routes.selected.length === 1;
  const releaseBackups = () => routes.releaseUnusedProbes(cursor + 1);
  const releaseProbe = () => routes.releaseProbeFor(cand.channel.id);
  const completeProbe = () => routes.markProbeCompleted(cand.channel.id);
  const { upstreamOptions } = preparation;
  const { admitOutputPolicy, rejectOutputPolicy } = output;
  const attempt = resources.startAttempt(pluginSignal, attemptTimeoutMs);
  const startedAt = performance.now();
  telemetry.beginAttempt(
    cand.channel.name,
    cand.route.id,
    activeAttemptId,
    attemptNumber,
    startedAt,
    reservation.timing,
  );
  const { providerIdHeader, requiresEvidence } = supplierReconciliation(cand);
  const rejectedOutcome = (notExecuted = false) => {
    const outcome = rejectedAttemptOutcome(
      notExecuted,
      requireExecutionEvidence || requiresEvidence || resources.videoAdmissionRetained,
    );
    if (outcome === "UNKNOWN") accounting.noteUnknownAttempt();
    return outcome;
  };
  let routingAttempt = deps.router.beginAttempt(cand.channel.id, entry.probe);
  let upstreamSuccessObserved = false;
  const observeAttemptFailure = (
    kind: "retryable" | "rate_limit" | "auth_error",
    retryAfterMs?: number,
    latencyMs?: number,
  ) => deps.router.recordFailure(cand.channel.id, kind, retryAfterMs, latencyMs, routingAttempt);
  const observeAttemptSuccess = (latencyMs: number) => {
    if (upstreamSuccessObserved) return;
    upstreamSuccessObserved = deps.router.recordSuccess(cand.channel.id, latencyMs, routingAttempt);
    if (upstreamSuccessObserved && routingAttempt.probe) {
      routingAttempt = deps.router.beginAttempt(cand.channel.id);
    }
  };
  let fastResult: FastUpstreamResult;
  let prepared: Awaited<ReturnType<typeof prepareUpstreamRequest>>;
  let transportStarted = false;
  let receivedResponseHeaders = false;
  const releaseCustomerBeforeHeaders =
    isStream &&
    isConversationalOperation(operation) &&
    deps.config.streamEstimatedSettlement !== false;
  try {
    pluginSignal.throwIfAborted();
    if (resources.interrupted(true)) throw resources.admissionError(resources.quotaLost(true));
    if (preparedAttempt) {
      prepared = preparedAttempt;
    } else {
      const canMutateClientBody =
        singleRoute &&
        cand.route.plugin_pipeline.length === 0 &&
        !hasIdempotencyKey &&
        !isMultipartOp;
      const meteredValidation =
        candBilling.meteredAllowedServiceTier || candBilling.meteredAllowedHostedTools
          ? {
              ...(candBilling.meteredAllowedServiceTier
                ? { requiredServiceTier: candBilling.meteredAllowedServiceTier }
                : {}),
              ...(candBilling.meteredAllowedHostedTools
                ? { allowedHostedTools: candBilling.meteredAllowedHostedTools }
                : {}),
            }
          : undefined;
      const options = upstreamOptions(cand, attemptBody, canMutateClientBody, meteredValidation);
      prepared =
        tryPrepareUpstreamRequestSync(options) ??
        (await prepareUpstreamRequest({ ...options, signal: attempt.signal() }));
    }
    const admission = deps.checkConsoleAdmission(request.billingAccount, request.key);
    if (admission) await admission;
  } catch (err) {
    if (err instanceof GatewayError && /^(?:conversion_loss$|provider_)/.test(err.code)) {
      telemetry.recordAttemptFailure(err.code);
    }
    attempt.finishExchange();
    pluginSignal.throwIfAborted();
    if (hasBackup && isRouteCompatibilityError(err)) {
      releaseProbe();
      return { outcome: "FAILED", error: err };
    }
    if (
      err instanceof GatewayError &&
      (err.code === "provider_capacity_unavailable" || err.code === "provider_plugin_fault")
    ) {
      releaseProbe();
      releaseBackups();
      await accounting.finishFailedRequest();
      throw err;
    }
    if (
      err instanceof GatewayError &&
      (err.code === "provider_plugin_unavailable" || err.code === "provider_adapter_failed")
    ) {
      deps.metrics.recordUpstreamError(cand.channel.name, err.code);
      observeAttemptFailure("retryable", undefined, performance.now() - startedAt);
      completeProbe();
      return { outcome: "FAILED", error: err };
    }
    releaseProbe();
    releaseBackups();
    await accounting.finishFailedRequest();
    throw err;
  }

  try {
    telemetry.setStage("transport");
    pluginSignal.throwIfAborted();
    if (!deps.router.peekAvailable(cand.channel.id, entry.probe)) {
      throw new GatewayError(503, "no_route", "No healthy channel available for this model");
    }
    const unavailablePolicy = admitOutputPolicy(cand);
    if (unavailablePolicy) {
      attempt.dispose();
      return await rejectOutputPolicy(unavailablePolicy);
    }
    if (resources.interrupted(true)) {
      attempt.finishExchange();
      releaseProbe();
      releaseBackups();
      await accounting.finishFailedRequest();
      throw resources.admissionError(resources.quotaLost(true));
    }
    const unaryGraceMs = !isStream ? (deps.config.unaryClientAbortGraceMs ?? 600_000) : 0;
    if (unaryGraceMs > 0 && reservation.dispatch) {
      attempt.enablePostDispatchClientAbortGrace(unaryGraceMs);
    }
    const upstreamRequest: Parameters<typeof deps.transport.fetchFast>[1] = {
      method: "POST",
      headers: prepared.headers,
      body: prepared.body as BodyInit,
      onCancelRegister: attempt.onCancelRegister,
      dispatchDeadline: performance.now() + attemptTimeoutMs,
    };
    if (prepared.headersValidated) upstreamRequest.headersValidated = true;
    const timingObserver = telemetry.transportObserver;
    if (unaryGraceMs > 0 && !reservation.dispatch) {
      upstreamRequest.onTiming = (phase, at) => {
        if (
          phase === "connection_ready" ||
          phase === "request_written" ||
          phase === "response_headers"
        ) {
          attempt.enablePostDispatchClientAbortGrace(unaryGraceMs);
        }
        timingObserver?.(phase, at);
      };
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
    fastResult = reservation.dispatch
      ? await reservation.dispatch.fetchFast(upstreamRequest)
      : await deps.transport.fetchFast(
          prepared.url,
          upstreamRequest,
          deps.config.allowPrivateUpstreams,
          deps.config.privateUpstreamCidrs,
        );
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
      telemetry.noteRoutingDispatch("not_sent");
    }
    if (pluginSignal.aborted) throw pluginSignal.reason;
    if (!transportStarted && err instanceof GatewayError && err.code === "no_route") {
      releaseProbe();
      return { outcome: "FAILED", error: err };
    }
    const quotaLost = resources.quotaLost(true);
    if (resources.interrupted(true)) {
      releaseProbe();
      releaseBackups();
      const releaseCustomer =
        transportStarted &&
        !isPreDispatch &&
        releaseCustomerBeforeHeaders &&
        !receivedResponseHeaders &&
        request.c.req.raw.signal.aborted &&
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
    const classified = isPreDispatch ? reservation.preDispatchGatewayError(err) : null;
    const failure = upstreamFailure(err, attempt.aborted);
    telemetry.recordAttemptFailure(
      failure.diagnosticCode,
      channelFailureKind(failure.diagnosticCode),
      undefined,
      isPreDispatch ? "pre_dispatch" : "transport",
    );
    if (isPreDispatch) {
      const kind = err.code;
      deps.metrics.recordUpstreamError(cand.channel.name, kind);
      if (kind === "upstream_connect" || kind === "upstream_tls" || kind === "upstream_dns") {
        deps.router.recordDialFailure(cand.channel.id, routingAttempt);
      }
      releaseProbe();
    } else {
      deps.metrics.recordUpstreamError(cand.channel.name, failure.metricKind);
      deps.router.recordDialFailure(cand.channel.id, routingAttempt);
      releaseProbe();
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
  const diagnostics = deps.traceQueue ? prepared.mergedOverrides.error_diagnostics : undefined;
  const describeFailure = diagnostics?.summaries
    ? (body?: unknown) => {
        try {
          return describeProviderError(
            diagnostics,
            diagnostics.code_header
              ? getHeaderValue(upstreamHeaders, diagnostics.code_header.toLowerCase())
              : null,
            body,
          );
        } catch {
          deps.metrics.traceCaptureFailures++;
          return undefined;
        }
      }
    : undefined;
  const diagnosticBodyLimit = deps.config.traceExport?.errorBodyMaxBytes ?? 8192;
  const describeEventFailure =
    describeFailure && diagnostics?.code_path
      ? (data: string) => {
          if (data.length > diagnosticBodyLimit || Buffer.byteLength(data) > diagnosticBodyLimit)
            return describeFailure();
          try {
            return describeFailure(JSON.parse(data));
          } catch {
            return describeFailure();
          }
        }
      : undefined;
  telemetry.requestTrace?.observeHeaders(upstreamStatus);
  const diagnosticIdHeader = diagnostics?.request_id_header ?? providerIdHeader;
  if (diagnosticIdHeader && deps.traceQueue) {
    const providerId = getHeaderValue(upstreamHeaders, diagnosticIdHeader.toLowerCase());
    if (
      providerId &&
      /^[A-Za-z0-9._:-]{1,128}$/.test(providerId) &&
      !/^(?:sk[_-]|eyJ)/.test(providerId)
    ) {
      telemetry.requestTrace?.bindProviderRequestId(providerId);
    }
  }
  const upstreamOk = upstreamStatus >= 200 && upstreamStatus < 300;
  if (providerIdHeader) {
    const providerId = getHeaderValue(upstreamHeaders, providerIdHeader.toLowerCase());
    if (providerId && /^[A-Za-z0-9._:/-]{1,256}$/.test(providerId)) {
      const persistenceStarted = telemetry.routingProcessingStart;
      await accounting.rememberProviderRequestId(activeAttemptId, providerId);
      telemetry.excludeRoutingProcessing(persistenceStarted);
    }
  }

  if (pluginSignal.aborted) {
    attempt.dispose();
    void upstreamResp?.body?.cancel(pluginSignal.reason).catch(() => undefined);
    throw pluginSignal.reason;
  }
  const latencyMs = performance.now() - startedAt;
  telemetry.setLatency(latencyMs);
  if (!upstreamOk) {
    telemetry.setStage("http_response");
    let detail = describeFailure?.();
    let confirmedNotExecuted = false;
    const contentType = getHeaderValue(upstreamHeaders, "content-type") ?? "";
    const jsonError = jsonContentType.test(contentType);
    const rules = prepared.mergedOverrides.error_rules;
    if (
      (requireExecutionEvidence || requiresEvidence || videoMayHaveStarted) &&
      jsonError &&
      rules.some(
        (rule) =>
          rule.execution === "NOT_EXECUTED" && rule.when_http_status?.includes(upstreamStatus),
      )
    ) {
      const maxEvidenceBytes = Math.min(deps.config.maxBodyBytes, 8192);
      try {
        const signal = attempt.signal();
        const bytes = fastResult.fast
          ? fastResult.body
          : (deps.transport.bufferedBody(fastResult.response) ??
            (await readBounded(fastResult.response.body, maxEvidenceBytes, signal)));
        signal.throwIfAborted();
        if (bytes?.byteLength && bytes.byteLength <= maxEvidenceBytes) {
          const body = parseProviderJson(utf8FatalDecoder.decode(bytes));
          confirmedNotExecuted =
            evaluateErrorRules(upstreamStatus, body, rules)?.execution === "NOT_EXECUTED";
          detail ??= describeFailure?.(body);
        }
      } catch {
        confirmedNotExecuted = false;
      }
    }
    if (videoMayHaveStarted && confirmedNotExecuted) resources.setVideoAdmissionRetained(false);
    if (!detail && describeFailure && diagnostics?.code_path && diagnosticBodyLimit > 0) {
      const bytes = fastResult.fast
        ? fastResult.body
        : deps.transport.bufferedBody(fastResult.response);
      if (bytes?.byteLength && bytes.byteLength <= diagnosticBodyLimit && jsonError) {
        try {
          detail = describeFailure(JSON.parse(utf8FatalDecoder.decode(bytes)));
        } catch {
          detail = undefined;
        }
      }
    }
    if (pluginSignal.aborted) {
      attempt.dispose();
      void upstreamResp?.body?.cancel(pluginSignal.reason).catch(() => undefined);
      throw pluginSignal.reason;
    }
    if (requireExecutionEvidence && resources.interrupted(true)) {
      attempt.dispose();
      void upstreamResp?.body?.cancel().catch(() => undefined);
      releaseProbe();
      releaseBackups();
      await accounting.finalizeHold("unknown");
      throw resources.admissionError(resources.quotaLost(true));
    }
    const retryKind = isRetryableStatus(upstreamStatus);
    telemetry.recordAttemptFailure(
      "upstream_http_error",
      retryKind ?? (upstreamStatus >= 400 && upstreamStatus < 500 ? "client_error" : "other"),
      detail,
    );
    attempt.dispose();
    void upstreamResp?.body?.cancel().catch(() => undefined);
    resources.clearChannelLimit();
    const outcome = rejectedOutcome(confirmedNotExecuted);
    if (retryKind) {
      const retryAfterHdr = fastResult.fast
        ? getHeaderValue(fastResult.headers, "retry-after")
        : fastResult.response.headers.get("retry-after");
      const retryAfterMs = parseRetryAfterMs(retryAfterHdr);
      deps.metrics.recordUpstreamError(cand.channel.name, `http_${upstreamStatus}`);
      observeAttemptFailure(retryKind, retryAfterMs, latencyMs);
      completeProbe();
      return {
        outcome,
        error: new GatewayError(
          upstreamStatus === 429 ? 429 : 502,
          retryKind === "rate_limit"
            ? "upstream_rate_limited"
            : retryKind === "auth_error"
              ? "upstream_auth_error"
              : "upstream_error",
          `Upstream returned HTTP ${upstreamStatus}`,
        ),
      };
    }
    releaseProbe();
    releaseBackups();
    await accounting.finishFailedRequest();
    if (c.req.raw.signal.aborted) {
      telemetry.emitAccessLog(499, "client_aborted");
      return new Response(null, { status: 499 });
    }
    const clientStatus = sanitizeHttpErrorStatus(upstreamStatus, 502);
    const rejected = clientStatus === upstreamStatus;
    const code = rejected ? "upstream_client_error" : "upstream_error";
    telemetry.emitAccessLog(clientStatus, code);
    return c.json(
      formatProtocolError(
        operation,
        clientStatus,
        code,
        rejected
          ? `Upstream rejected request with HTTP ${upstreamStatus}`
          : `Upstream returned HTTP ${upstreamStatus}`,
        requestId,
      ),
      clientStatus as 400,
      responseHeaders(requestId, trace),
    );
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

  const context: AttemptResponse = {
    request,
    resources,
    telemetry,
    accounting,
    attempt,
    candidate: cand,
    customer: candBilling,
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
    chars,
    authorizedImages: measurement.images,
    preRequestAudit,
    settle: accounting.bindSettlement(activeAttemptId, cand, candBilling, chars, pluginSignal),
    rejectedOutcome,
    releaseBackups,
    releaseProbe,
    completeProbe,
    observeAttemptSuccess,
    observeAttemptFailure,
    describeFailure,
    describeEventFailure,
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
  const prelude = await inspectStreamPrelude(context, isWasmStreamProvider, tracedUpstreamProtocol);
  if ("outcome" in prelude) return prelude;

  releaseBackups();
  return respondToStream(
    context,
    prelude.upstreamBody,
    tracedUpstreamProtocol,
    prelude.wasmPrelude,
    isWasmStreamProvider,
    () => routes.takeProbe(cand.channel.id),
    baseAttemptTimeoutMs,
    prelude.fastSseBody,
  );
}

import {
  classifyUpstreamErrorSubcode,
  evaluateErrorRules,
  formatProtocolError,
  parseProviderJson,
  prepareUpstreamRequest,
} from "@gateway/ai";
import { ModelError } from "@gateway/ai/values";
import { GatewayError, readBounded, type FastUpstreamResult } from "@gateway/contracts";
import { quoteReservationAtoms } from "../pricing.ts";
import { stripRoutingExtensions, type DispatchCandidate } from "../routing.ts";
import { resolveActiveFallbackSubsidy, type SubsidyReservationToken } from "../subsidy.ts";
import type { RequestAccounting } from "./accounting.ts";
import { getCachedKeySigner } from "./ai.ts";
import { handleStreamResponse } from "./attempt/response/stream.ts";
import { handleUnaryResponse } from "./attempt/response/unary.ts";
import {
  candidateRouteKey,
  sanitizeUpstreamContentType,
  type AttemptRetrySignal,
  type GatewayDeps,
  type RequestContext,
} from "./types.ts";

const utf8LenientDecoder = new TextDecoder("utf-8");

function readHeader(headers: Headers | Record<string, string>, name: string): string | null {
  if (headers instanceof Headers) return headers.get(name);
  const direct = headers[name];
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return null;
}

function parseRetryAfterMs(headers: Headers | Record<string, string>): number | undefined {
  const raw = readHeader(headers, "retry-after")?.trim();
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.trunc(seconds * 1000);
  }
  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - Date.now();
    if (delta > 0) return delta;
  }
  return undefined;
}

function isSseContentType(contentType: string): boolean {
  const mime = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return mime === "text/event-stream" || mime === "application/vnd.amazon.eventstream";
}

function applyRetryHealthEffects(
  deps: GatewayDeps,
  candidate: DispatchCandidate,
  retry: AttemptRetrySignal,
): void {
  deps.metrics.recordFailover(retry.reason);
  if (retry.reason === "rate_limit") {
    deps.router.recordKeyRateLimit(candidate.channelKey.id, retry.retryAfterMs);
    return;
  }
  if (retry.reason === "auth_error") {
    deps.router.recordKeyFailure(candidate.channelKey.id, "auth", retry.code);
    return;
  }
  deps.router.recordKeyFailure(
    candidate.channelKey.id,
    retry.reason === "network" ? "network" : "5xx",
    retry.code,
  );
  deps.router.recordChannelFailure(candidate.route.channelId);
}

async function readErrorBody(
  result: FastUpstreamResult,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (result.fast) {
    return result.body.byteLength > maxBytes ? result.body.subarray(0, maxBytes) : result.body;
  }
  try {
    return await readBounded(result.response.body, maxBytes, signal);
  } catch {
    void result.response.body?.cancel().catch(() => undefined);
    return new Uint8Array(0);
  }
}

async function finishDraining(
  ctx: RequestContext,
  accounting: RequestAccounting,
  candidate: DispatchCandidate,
): Promise<Response> {
  await accounting.releaseOnFailure({
    candidate,
    latencyMs: performance.now() - ctx.decoded.startedAtMs,
    errorCode: "gateway_draining",
  });
  return new Response(
    JSON.stringify(
      formatProtocolError(
        ctx.decoded.operation,
        503,
        "gateway_draining",
        "Gateway is shutting down",
        ctx.requestId,
      ),
    ),
    {
      status: 503,
      headers: {
        "content-type": "application/json",
        "x-request-id": ctx.requestId,
      },
    },
  );
}

function recordAttempt(
  ctx: RequestContext,
  candidate: DispatchCandidate,
  details: {
    status: number;
    latencyMs: number;
    ttftMs?: number | null;
    retryKind?: string | null;
    errorCode?: string | null;
  },
): void {
  if (!ctx.attempts) return;
  ctx.attempts.push({
    channel_id: candidate.route.channelId,
    channel_key_hint: candidate.channelKey.secretHint,
    upstream_model: candidate.route.upstreamModelId,
    status: details.status,
    latency_ms: Math.max(0, Math.trunc(details.latencyMs)),
    ttft_ms:
      details.ttftMs !== undefined && details.ttftMs !== null
        ? Math.max(0, Math.trunc(details.ttftMs))
        : null,
    retry_kind: details.retryKind ?? null,
    error_code: details.errorCode ?? null,
  });
}

function mapTopUpRejectError(reason: string): GatewayError {
  switch (reason) {
    case "FROZEN_DEBT":
      return new GatewayError(
        402,
        "account_frozen_debt",
        "Organization wallet is frozen due to negative cash balance",
      );
    case "KEY_SPEND_LIMIT_EXCEEDED":
      return new GatewayError(402, "spend_limit_exceeded", "API key spend limit exceeded");
    case "MEMBER_ALLOCATION_EXCEEDED":
    case "MEMBER_UNHYDRATED":
      return new GatewayError(
        402,
        "member_allocation_exceeded",
        "Member allocation exceeded or inactive",
      );
    default:
      return new GatewayError(
        402,
        "insufficient_balance",
        "Insufficient organization balance for unsubsidized fallback",
      );
  }
}

async function prepareFallbackAttempt(input: {
  deps: GatewayDeps;
  ctx: RequestContext;
  primaryCandidate: DispatchCandidate;
  candidate: DispatchCandidate;
  currentHoldAtoms: bigint;
}): Promise<{ newHoldAtoms: bigint; subsidyToken: SubsidyReservationToken | null }> {
  const { deps, ctx, primaryCandidate, candidate, currentHoldAtoms } = input;
  if (candidate.route.id === primaryCandidate.route.id) {
    return { newHoldAtoms: currentHoldAtoms, subsidyToken: null };
  }
  const candKey = candidateRouteKey(candidate.model.id, candidate.route.channelId);
  const candSnap =
    ctx.admitted.customerSnapshotsByRouteKey?.get(candKey) ??
    ctx.admitted.customerSnapshotsByModelId.get(candidate.model.id) ??
    null;
  if (!candSnap) return { newHoldAtoms: currentHoldAtoms, subsidyToken: null };
  const candEst = quoteReservationAtoms(
    candSnap,
    ctx.decoded.reservationMeasurement,
    ctx.admitted.effectiveOutputBound,
  );
  if (candEst <= currentHoldAtoms) {
    return { newHoldAtoms: currentHoldAtoms, subsidyToken: null };
  }

  const delta = candEst - currentHoldAtoms;
  const activeSubsidy = resolveActiveFallbackSubsidy(
    primaryCandidate.route,
    candidate.route,
    ctx.apiKey.organizationId,
  );
  let subsidyToken: SubsidyReservationToken | null = null;
  let subsidyCovered = 0n;
  if (activeSubsidy) {
    const primaryKey = candidateRouteKey(
      primaryCandidate.model.id,
      primaryCandidate.route.channelId,
    );
    const primarySnap =
      ctx.admitted.customerSnapshotsByRouteKey?.get(primaryKey) ??
      ctx.admitted.customerSnapshotsByModelId.get(primaryCandidate.model.id) ??
      null;
    const primaryEst = primarySnap
      ? quoteReservationAtoms(
          primarySnap,
          ctx.decoded.reservationMeasurement,
          ctx.admitted.effectiveOutputBound,
        )
      : ctx.admitted.maxEstAtoms;
    const estDiff = candEst > primaryEst ? candEst - primaryEst : 0n;
    if (estDiff > 0n) {
      subsidyToken = deps.subsidyTracker.tryReserve(
        activeSubsidy.budgetKey,
        estDiff,
        activeSubsidy.policy,
        deps.nowMs(),
      );
      if (subsidyToken) {
        subsidyCovered = subsidyToken.amountAtoms;
      }
    }
  }

  const uncoveredDelta = delta > subsidyCovered ? delta - subsidyCovered : 0n;
  if (uncoveredDelta <= 0n) {
    return { newHoldAtoms: currentHoldAtoms, subsidyToken };
  }

  let topUp;
  try {
    topUp = await deps.quotaGuard.topUpHold(
      ctx.apiKey.organizationId,
      ctx.requestId,
      uncoveredDelta,
      {
        minBalanceAtoms: ctx.admitted.minBalanceAtoms ?? 0n,
        spendLimitAtoms: ctx.apiKey.spendLimitAtoms,
      },
    );
  } catch (error) {
    if (subsidyToken) deps.subsidyTracker.release(subsidyToken);
    throw error;
  }
  if (topUp.status !== "OK") {
    if (subsidyToken) deps.subsidyTracker.release(subsidyToken);
    throw mapTopUpRejectError(topUp.reason);
  }
  return { newHoldAtoms: topUp.newHoldAtoms, subsidyToken };
}

export async function dispatchInference(input: {
  deps: GatewayDeps;
  ctx: RequestContext;
  accounting: RequestAccounting;
  candidates: readonly DispatchCandidate[];
  primaryCandidate?: DispatchCandidate | undefined;
}): Promise<Response> {
  const { deps, ctx, accounting, candidates } = input;
  const { decoded } = ctx;
  const primaryCandidate = input.primaryCandidate ?? candidates[0];
  let currentHoldAtoms = ctx.admitted.lease.holdAtoms;
  let lastError: AttemptRetrySignal | null = null;
  let lastBalanceError: GatewayError | null = null;

  for (let i = 0; i < candidates.length; i++) {
    if (accounting.isFinalized) break;
    const candidate = candidates[i]!;
    accounting.releaseSubsidyReservation();
    if (ctx.clientSignal.aborted) {
      await accounting.releaseOnFailure({
        candidate,
        latencyMs: performance.now() - decoded.startedAtMs,
        errorCode: "client_aborted",
      });
      ctx.recordRequestLog?.({
        channelId: candidate.route.channelId,
        modelPublicId: candidate.model.publicId,
        httpStatus: 499,
        durationMs: performance.now() - decoded.startedAtMs,
        errorCode: "client_aborted",
        errorMessage: "Client disconnected",
      });
      return new Response(null, { status: 499 });
    }
    if (ctx.drainSignal.aborted) {
      return finishDraining(ctx, accounting, candidate);
    }

    if (primaryCandidate && candidate.route.id !== primaryCandidate.route.id) {
      try {
        const preparedFallback = await prepareFallbackAttempt({
          deps,
          ctx,
          primaryCandidate,
          candidate,
          currentHoldAtoms,
        });
        currentHoldAtoms = preparedFallback.newHoldAtoms;
        accounting.setSubsidyReservation(preparedFallback.subsidyToken);
        lastBalanceError = null;
      } catch (error) {
        if (error instanceof GatewayError && error.status === 402) {
          recordAttempt(ctx, candidate, {
            status: error.status,
            latencyMs: 0,
            retryKind: "insufficient_balance",
            errorCode: error.code,
          });
          lastBalanceError = error;
          continue;
        }
        await accounting.releaseOnFailure({
          candidate,
          latencyMs: performance.now() - decoded.startedAtMs,
          errorCode: error instanceof ModelError ? error.code : "insufficient_balance",
        });
        throw error;
      }
    }

    const attemptStartedAtMs = performance.now();
    const attemptController = new AbortController();
    const timeoutMs = deps.config.firstContentTimeoutMs;
    const attemptTimer = setTimeout(() => {
      attemptController.abort(new Error("upstream_attempt_timeout"));
    }, timeoutMs);
    attemptTimer.unref();
    const onClientAbort = () => attemptController.abort(ctx.clientSignal.reason);
    const onDrainAbort = () => attemptController.abort(ctx.drainSignal.reason);
    ctx.clientSignal.addEventListener("abort", onClientAbort, { once: true });
    ctx.drainSignal.addEventListener("abort", onDrainAbort, { once: true });
    if (ctx.drainSignal.aborted) onDrainAbort();
    let handedOffResponse = false;

    try {
      const outboundBody = stripRoutingExtensions(
        decoded.clientBody,
        decoded.operation,
        candidate.model.publicId,
        decoded.routing.enableThinking,
      );
      const signer = getCachedKeySigner(candidate.channelKey, deps.vertexTokens);
      const prepared = await prepareUpstreamRequest({
        binding: candidate.route.binding,
        signer,
        operation: decoded.operation,
        clientBody: outboundBody,
        clientHeaders: decoded.clientHeaders,
        ...(ctx.admitted.effectiveOutputBound > 0
          ? { outputBound: ctx.admitted.effectiveOutputBound }
          : {}),
        ...(decoded.multipartEntries ? { multipartEntries: decoded.multipartEntries } : {}),
        isStream: decoded.isStream,
        includeTokenCount: false,
        estimateInputTokens: false,
        alreadyValidated: true,
        ...(decoded.operation === "videos" ? { unboundProviderRelease: true } : {}),
        signal: attemptController.signal,
      });

      const fetchInit = {
        method: "POST",
        headers: prepared.headers,
        body: prepared.body as BodyInit,
        signal: attemptController.signal,
        dispatchDeadline: performance.now() + deps.config.connectTimeoutMs,
        ...(prepared.headersValidated ? { headersValidated: true } : {}),
      };
      const syncDispatch = deps.transport.tryPrepareDispatchSync(
        prepared.url,
        deps.config.allowPrivateUpstream,
        deps.config.privateUpstreamCidrs,
      );
      const fastResult = syncDispatch
        ? await syncDispatch.fetchFast(fetchInit)
        : await deps.transport.fetchFast(
            prepared.url,
            fetchInit,
            deps.config.allowPrivateUpstream,
            deps.config.privateUpstreamCidrs,
          );

      const upstreamStatus = fastResult.fast ? fastResult.status : fastResult.response.status;
      const upstreamHeaders = fastResult.fast ? fastResult.headers : fastResult.response.headers;
      const upstreamContentType = fastResult.fast
        ? fastResult.contentType
        : (fastResult.response.headers.get("content-type") ?? "");

      if (upstreamStatus >= 400) {
        const errorBytes = await readErrorBody(
          fastResult,
          Math.min(deps.config.maxBodyBytes, 65_536),
          attemptController.signal,
        );
        let parsedErrorBody: unknown;
        try {
          const text = utf8LenientDecoder.decode(errorBytes);
          if (text.trimStart().startsWith("{")) parsedErrorBody = parseProviderJson(text);
        } catch {
          parsedErrorBody = undefined;
        }
        const matchedRule = evaluateErrorRules(
          upstreamStatus,
          parsedErrorBody,
          prepared.mergedOverrides.error_rules,
        );
        const subcode = classifyUpstreamErrorSubcode(upstreamStatus, parsedErrorBody);

        if (upstreamStatus === 429 || matchedRule?.retry_kind === "rate_limit") {
          const retry: AttemptRetrySignal = {
            kind: "retry",
            status: 429,
            code: "rate_limited",
            message: "Upstream rate limit exceeded",
            reason: "rate_limit",
            retryAfterMs: matchedRule?.retry_after_ms ?? parseRetryAfterMs(upstreamHeaders),
          };
          recordAttempt(ctx, candidate, {
            status: upstreamStatus,
            latencyMs: performance.now() - attemptStartedAtMs,
            retryKind: retry.reason,
            errorCode: retry.code,
          });
          applyRetryHealthEffects(deps, candidate, retry);
          lastError = retry;
          continue;
        }

        if (
          upstreamStatus === 401 ||
          upstreamStatus === 402 ||
          upstreamStatus === 403 ||
          subcode === "auth_error" ||
          subcode === "upstream_quota_depleted" ||
          matchedRule?.retry_kind === "auth_error" ||
          matchedRule?.retry_kind === "quota_depleted"
        ) {
          const retry: AttemptRetrySignal = {
            kind: "retry",
            status: upstreamStatus,
            code: subcode ?? `upstream_http_${upstreamStatus}`,
            message: "Upstream key authentication or quota error",
            reason: "auth_error",
          };
          recordAttempt(ctx, candidate, {
            status: upstreamStatus,
            latencyMs: performance.now() - attemptStartedAtMs,
            retryKind: retry.reason,
            errorCode: retry.code,
          });
          applyRetryHealthEffects(deps, candidate, retry);
          lastError = retry;
          continue;
        }

        if (upstreamStatus >= 500 || matchedRule?.retry_kind === "retryable") {
          const retry: AttemptRetrySignal = {
            kind: "retry",
            status: upstreamStatus,
            code: `upstream_http_${upstreamStatus}`,
            message: `Upstream returned HTTP ${upstreamStatus}`,
            reason: "upstream_5xx",
          };
          recordAttempt(ctx, candidate, {
            status: upstreamStatus,
            latencyMs: performance.now() - attemptStartedAtMs,
            retryKind: retry.reason,
            errorCode: retry.code,
          });
          applyRetryHealthEffects(deps, candidate, retry);
          lastError = retry;
          continue;
        }

        const totalLatency = performance.now() - decoded.startedAtMs;
        recordAttempt(ctx, candidate, {
          status: upstreamStatus,
          latencyMs: performance.now() - attemptStartedAtMs,
          errorCode: `upstream_client_${upstreamStatus}`,
        });
        await accounting.releaseOnFailure({
          candidate,
          latencyMs: totalLatency,
          errorCode: `upstream_client_${upstreamStatus}`,
        });
        ctx.recordRequestLog?.({
          channelId: candidate.route.channelId,
          modelPublicId: candidate.model.publicId,
          httpStatus: upstreamStatus,
          durationMs: totalLatency,
          errorCode: `upstream_client_${upstreamStatus}`,
          errorMessage: `Upstream returned HTTP ${upstreamStatus}`,
        });
        const responseContentType =
          errorBytes.byteLength > 0
            ? sanitizeUpstreamContentType(
                upstreamContentType,
                "application/json",
                "application/octet-stream",
              )
            : "application/json";
        return new Response(
          errorBytes.byteLength > 0
            ? (errorBytes as BodyInit)
            : JSON.stringify(
                formatProtocolError(
                  decoded.operation,
                  upstreamStatus,
                  "upstream_client_error",
                  `Upstream returned HTTP ${upstreamStatus}`,
                  ctx.requestId,
                ),
              ),
          {
            status: upstreamStatus,
            headers: {
              "content-type": responseContentType,
              "x-request-id": ctx.requestId,
              "x-gateway-channel": candidate.route.channel.name,
            },
          },
        );
      }

      if (decoded.isStream && isSseContentType(upstreamContentType)) {
        clearTimeout(attemptTimer);
        ctx.clientSignal.removeEventListener("abort", onClientAbort);
        ctx.drainSignal.removeEventListener("abort", onDrainAbort);
        const streamRes = await handleStreamResponse({
          deps,
          ctx,
          accounting,
          candidate,
          primaryCandidate,
          prepared,
          fastResult,
          upstreamStatus,
          attemptStartedAtMs,
          abortUpstream: (reason) => attemptController.abort(reason),
        });
        if (streamRes.kind === "response") {
          handedOffResponse = true;
          return streamRes.response;
        }
        if (accounting.isFinalized) {
          throw new GatewayError(streamRes.status, streamRes.code, streamRes.message);
        }
        if (ctx.drainSignal.aborted) {
          return finishDraining(ctx, accounting, candidate);
        }
        recordAttempt(ctx, candidate, {
          status: streamRes.status,
          latencyMs: performance.now() - attemptStartedAtMs,
          retryKind: streamRes.reason,
          errorCode: streamRes.code,
        });
        applyRetryHealthEffects(deps, candidate, streamRes);
        lastError = streamRes;
        continue;
      }

      const unaryRes = await handleUnaryResponse({
        deps,
        ctx,
        accounting,
        candidate,
        primaryCandidate,
        prepared,
        fastResult,
        upstreamStatus,
        upstreamContentType,
        upstreamHeaders,
        attemptStartedAtMs,
        attemptSignal: attemptController.signal,
      });
      if (unaryRes.kind === "response") {
        handedOffResponse = true;
        return unaryRes.response;
      }
      if (accounting.isFinalized) {
        throw new GatewayError(unaryRes.status, unaryRes.code, unaryRes.message);
      }
      if (ctx.drainSignal.aborted) {
        return finishDraining(ctx, accounting, candidate);
      }
      recordAttempt(ctx, candidate, {
        status: unaryRes.status,
        latencyMs: performance.now() - attemptStartedAtMs,
        retryKind: unaryRes.reason,
        errorCode: unaryRes.code,
      });
      applyRetryHealthEffects(deps, candidate, unaryRes);
      lastError = unaryRes;
    } catch (error) {
      if (accounting.isFinalized) throw error;
      if (ctx.clientSignal.aborted) {
        await accounting.releaseOnFailure({
          candidate,
          latencyMs: performance.now() - decoded.startedAtMs,
          errorCode: "client_aborted",
        });
        return new Response(null, { status: 499 });
      }
      if (ctx.drainSignal.aborted) {
        return finishDraining(ctx, accounting, candidate);
      }
      if (
        error instanceof ModelError &&
        ((error.status >= 400 && error.status < 500) ||
          error.code.startsWith("moderation_") ||
          error.code.startsWith("policy_"))
      ) {
        recordAttempt(ctx, candidate, {
          status: error.status,
          latencyMs: performance.now() - attemptStartedAtMs,
          errorCode: error.code,
        });
        await accounting.releaseOnFailure({
          candidate,
          latencyMs: performance.now() - decoded.startedAtMs,
          errorCode: error.code,
        });
        throw error;
      }
      const retry: AttemptRetrySignal = {
        kind: "retry",
        status: error instanceof ModelError ? error.status : 502,
        code: error instanceof ModelError ? error.code : "upstream_network_error",
        message: error instanceof Error ? error.message : "Upstream request failed",
        reason: "network",
      };
      recordAttempt(ctx, candidate, {
        status: retry.status,
        latencyMs: performance.now() - attemptStartedAtMs,
        retryKind: retry.reason,
        errorCode: retry.code,
      });
      applyRetryHealthEffects(deps, candidate, retry);
      lastError = retry;
    } finally {
      clearTimeout(attemptTimer);
      ctx.clientSignal.removeEventListener("abort", onClientAbort);
      ctx.drainSignal.removeEventListener("abort", onDrainAbort);
      if (!handedOffResponse) {
        accounting.releaseSubsidyReservation();
      }
    }
  }

  if (lastBalanceError) {
    await accounting.releaseOnFailure({
      candidate: candidates[0],
      latencyMs: performance.now() - decoded.startedAtMs,
      errorCode: lastBalanceError.code,
    });
    throw lastBalanceError;
  }

  await accounting.releaseOnFailure({
    candidate: candidates[0],
    latencyMs: performance.now() - decoded.startedAtMs,
    errorCode: lastError?.code ?? "no_healthy_channel",
  });
  throw new GatewayError(
    lastError?.status === 429 ? 429 : 503,
    lastError?.code ?? "no_healthy_channel",
    lastError?.message ?? "No healthy upstream channel or key available",
  );
}

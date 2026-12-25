import {
  countImageArtifacts,
  createProviderUnaryBody,
  estimateTokensFromPlaintext,
  extractCustomMetrics,
  extractResponseText,
  formatProtocolError,
  inspectProviderUnaryResponse,
  isProviderFailureResponse,
  isReviewedOperation,
  observeUnaryPlaintext,
  parseProviderJson,
  replaceResponseText,
  stringifyExact,
  type PlaintextStats,
  type PreparedUpstreamRequest,
} from "@gateway/ai";
import { isImageOperation, ModelError, object, type Usage } from "@gateway/ai/values";
import { GatewayError, readBounded, type FastUpstreamResult } from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import { formatAtomsToDecimal } from "@gateway/kernel";
import { extractUpstreamAsyncTaskId, normalizeInitialAsyncTaskStatus } from "@gateway/providers";
import {
  formatPublicAsyncTask,
  persistVideoAsyncTask,
  updateAsyncTaskChargeId,
  type AsyncTaskRequestPricingContext,
  type GatewayAsyncTaskRecord,
} from "../../../async-tasks-store.ts";
import { buildRateLimitResponseHeaders } from "../../../rate-limit-headers.ts";
import type { DispatchCandidate } from "../../../routing.ts";
import type { RequestAccounting } from "../../accounting.ts";
import {
  sanitizeUpstreamContentType,
  type AttemptResult,
  type GatewayDeps,
  type RequestContext,
} from "../../types.ts";

const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });

export type HandleUnaryInput = {
  readonly deps: GatewayDeps;
  readonly ctx: RequestContext;
  readonly accounting: RequestAccounting;
  readonly candidate: DispatchCandidate;
  readonly primaryCandidate?: DispatchCandidate | undefined;
  readonly prepared: PreparedUpstreamRequest;
  readonly fastResult: FastUpstreamResult;
  readonly upstreamStatus: number;
  readonly upstreamContentType: string;
  readonly upstreamHeaders: Headers | Record<string, string>;
  readonly attemptStartedAtMs: number;
  readonly attemptSignal: AbortSignal;
};

function isJsonContentType(contentType: string): boolean {
  const mime = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return mime === "application/json" || mime.endsWith("+json");
}

function mapRetryKind(retryKind: string): "rate_limit" | "auth_error" | "upstream_5xx" {
  if (retryKind === "rate_limit") return "rate_limit";
  if (retryKind === "auth_error" || retryKind === "quota_depleted") return "auth_error";
  return "upstream_5xx";
}

function parseVideoSeconds(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return String(raw);
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(trimmed) && Number(trimmed) > 0) return trimmed;
  }
  return undefined;
}

function videoDurationFields(
  rawUsage: Usage | undefined,
  rawJson: Record<string, unknown>,
  clientBody: Record<string, unknown>,
  isVideo: boolean,
): Partial<Usage> {
  if (!isVideo || rawUsage?.video_seconds !== undefined) return {};
  const sec = parseVideoSeconds(rawJson.seconds ?? clientBody.seconds ?? clientBody.duration);
  if (sec === undefined) return {};
  const ms = Math.round(Number(sec) * 1000);
  return {
    video_seconds: sec,
    ...(Number.isSafeInteger(ms) && ms > 0 ? { video_ms: String(ms) } : {}),
  };
}

function buildFallbackUsage(
  rawUsage: Usage | undefined,
  estimatedInputTokens: number,
  rawJson: Record<string, unknown>,
  clientBody: Record<string, unknown>,
  prepared: PreparedUpstreamRequest,
  imageCount: number | undefined,
  isVideo: boolean,
): Usage {
  const videoFields = videoDurationFields(rawUsage, rawJson, clientBody, isVideo);
  if (
    rawUsage &&
    (rawUsage.input_tokens !== undefined ||
      rawUsage.output_tokens !== undefined ||
      rawUsage.video_seconds !== undefined ||
      rawUsage.audio_seconds !== undefined ||
      rawUsage.images !== undefined)
  ) {
    return {
      ...rawUsage,
      ...videoFields,
      ...(imageCount !== undefined && rawUsage.images === undefined
        ? { images: String(imageCount) }
        : {}),
    };
  }
  if (videoFields.video_seconds !== undefined) {
    return {
      ...rawUsage,
      ...videoFields,
    };
  }
  const protocol = prepared.upstreamProtocol;
  let estimatedOut = 0;
  if (protocol) {
    const stats: PlaintextStats = { asciiChars: 0, nonAsciiChars: 0, chunks: 0 };
    observeUnaryPlaintext(stats, protocol, rawJson, prepared.mergedOverrides.chatReasoningPath);
    if (stats.chunks > 0) {
      estimatedOut = estimateTokensFromPlaintext(stats.asciiChars, stats.nonAsciiChars);
    }
  }
  return {
    ...rawUsage,
    input_tokens: rawUsage?.input_tokens ?? String(Math.max(0, estimatedInputTokens)),
    output_tokens: rawUsage?.output_tokens ?? String(Math.max(0, estimatedOut)),
    ...(imageCount !== undefined && rawUsage?.images === undefined
      ? { images: String(imageCount) }
      : {}),
  };
}

export async function handleUnaryResponse(input: HandleUnaryInput): Promise<AttemptResult> {
  const {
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
    attemptSignal,
  } = input;
  const { decoded, apiKey } = ctx;

  let respBytes: Uint8Array;
  try {
    if (fastResult.fast) {
      if (fastResult.body.byteLength > deps.config.maxBodyBytes) {
        throw new GatewayError(
          502,
          "invalid_upstream",
          "Upstream response exceeds configured size limit",
        );
      }
      respBytes = fastResult.body;
    } else {
      respBytes = await readBounded(
        fastResult.response.body,
        deps.config.maxBodyBytes,
        attemptSignal,
      );
    }
  } catch (error) {
    if (ctx.clientSignal.aborted) {
      await accounting.releaseOnFailure({
        candidate,
        latencyMs: performance.now() - decoded.startedAtMs,
        errorCode: "client_aborted",
      });
      return { kind: "response", response: new Response(null, { status: 499 }) };
    }
    if (ctx.drainSignal.aborted) {
      await accounting.releaseOnFailure({
        candidate,
        latencyMs: performance.now() - decoded.startedAtMs,
        errorCode: "gateway_draining",
      });
      return {
        kind: "response",
        response: new Response(
          JSON.stringify(
            formatProtocolError(
              decoded.operation,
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
        ),
      };
    }
    return {
      kind: "retry",
      status: 502,
      code: "upstream_read_failed",
      message: error instanceof Error ? error.message : "Failed to read upstream response",
      reason: "network",
    };
  }

  const latencyMs = performance.now() - attemptStartedAtMs;
  const successStatus = upstreamStatus >= 200 && upstreamStatus < 300 ? upstreamStatus : 200;
  const isNullBodyStatus = successStatus === 204 || successStatus === 205;

  if (!isJsonContentType(upstreamContentType) || (isNullBodyStatus && respBytes.byteLength === 0)) {
    const usage: Usage = {
      input_tokens: String(decoded.estimatedInputTokens),
      output_tokens: "0",
      ...(decoded.inputCharacters !== undefined ? { characters: decoded.inputCharacters } : {}),
    };
    const settled = await accounting.settleSuccess({
      candidate,
      primaryCandidate,
      usage,
      latencyMs,
      ttftMs: latencyMs,
    });
    deps.router.recordKeySuccess(candidate.channelKey.id);
    deps.router.recordChannelSuccess(candidate.route.channelId, latencyMs);
    if (deps.requestLogWriter.mode === "full") {
      ctx.attempts?.push({
        channel_id: candidate.route.channelId,
        channel_key_hint: candidate.channelKey.secretHint,
        upstream_model: candidate.route.upstreamModelId,
        status: successStatus,
        latency_ms: Math.max(0, Math.trunc(latencyMs)),
        ttft_ms: Math.max(0, Math.trunc(latencyMs)),
        retry_kind: null,
        error_code: null,
      });
      ctx.recordRequestLog?.({
        chargeId: settled.result.chargeId,
        channelId: candidate.route.channelId,
        modelPublicId: candidate.model.publicId,
        httpStatus: successStatus,
        durationMs: performance.now() - decoded.startedAtMs,
        ttftMs: latencyMs,
      });
    }
    const headers: Record<string, string> = {
      "content-type": sanitizeUpstreamContentType(
        upstreamContentType,
        "application/octet-stream",
        "application/octet-stream",
      ),
      "x-request-id": ctx.requestId,
      "x-gateway-channel": candidate.route.channel.name,
      "x-gateway-cost-decimal": formatAtomsToDecimal(settled.customerCostAtoms, {
        currency: apiKey.orgSettlementCurrency,
        decimalsMap: ctx.snapshot.currencyDecimals,
      }),
      "x-gateway-cost-currency": apiKey.orgSettlementCurrency,
      ...buildRateLimitResponseHeaders(ctx.admitted.rateLimit, false),
    };
    return {
      kind: "response",
      response: new Response(isNullBodyStatus ? null : (respBytes as BodyInit), {
        status: successStatus,
        headers,
      }),
    };
  }

  let rawJson: Record<string, unknown>;
  try {
    rawJson = object(parseProviderJson(utf8FatalDecoder.decode(respBytes)));
  } catch {
    return {
      kind: "retry",
      status: 502,
      code: "invalid_upstream_json",
      message: "Upstream returned invalid JSON payload",
      reason: "upstream_5xx",
    };
  }

  const inspected = inspectProviderUnaryResponse(prepared, {
    status: upstreamStatus,
    headers: upstreamHeaders,
    body: rawJson,
  });
  if (inspected.error) {
    if (inspected.error.retry_kind === "client_error") {
      await accounting.releaseOnFailure({
        candidate,
        latencyMs,
        errorCode: "upstream_client_error",
      });
      return {
        kind: "response",
        response: new Response(respBytes as BodyInit, {
          status: upstreamStatus >= 400 ? upstreamStatus : 400,
          headers: {
            "content-type": "application/json",
            "x-request-id": ctx.requestId,
          },
        }),
      };
    }
    return {
      kind: "retry",
      status: 502,
      code: inspected.error.retry_kind,
      message: "Upstream reported a retryable logical error",
      reason: mapRetryKind(inspected.error.retry_kind),
      retryAfterMs: inspected.error.retry_after_ms,
    };
  }

  const source = prepared.upstreamProtocol ?? decoded.operation;
  if (isProviderFailureResponse(rawJson, source)) {
    return {
      kind: "retry",
      status: 502,
      code: "upstream_failure",
      message: "Upstream returned a failure response",
      reason: "upstream_5xx",
    };
  }

  let unary: ReturnType<typeof createProviderUnaryBody>;
  let rawUsage: Usage | undefined;
  let clientJson: Record<string, unknown>;
  let responseModified: boolean;
  let binaryResponse: ReturnType<
    ReturnType<typeof createProviderUnaryBody>["render"]
  >["binaryResponse"];
  try {
    unary = createProviderUnaryBody(prepared, rawJson, decoded.clientBody);
    rawUsage = unary.readUsage();
    const rendered = unary.render(decoded.operation, candidate.model.publicId, rawUsage);
    clientJson = rendered.body;
    responseModified = rendered.modified;
    binaryResponse = rendered.binaryResponse;
  } catch (error) {
    if (error instanceof ModelError) {
      if (error.status >= 400 && error.status < 500) {
        await accounting.releaseOnFailure({
          candidate,
          latencyMs,
          errorCode: error.code,
        });
        throw error;
      }
      return {
        kind: "retry",
        status: error.status,
        code: error.code,
        message: error.message,
        reason: "upstream_5xx",
      };
    }
    throw error;
  }

  const imageCount = isImageOperation(decoded.operation)
    ? countImageArtifacts(clientJson.data)
    : undefined;
  const usage = buildFallbackUsage(
    rawUsage,
    decoded.estimatedInputTokens,
    rawJson,
    decoded.clientBody,
    prepared,
    imageCount,
    decoded.operation === "videos",
  );

  let blockedStatus = 400;
  let blockedCode = "content_blocked";
  let blockedMessage: string | undefined;
  if (
    !binaryResponse &&
    isReviewedOperation(decoded.operation) &&
    (deps.config.piiGuardMode !== "off" || deps.moderationWebhook !== null)
  ) {
    let respText = extractResponseText(
      clientJson,
      decoded.operation,
      prepared.mergedOverrides.chatReasoningPath,
    );
    if (respText.length > 0 && deps.config.piiGuardMode !== "off") {
      const checked = deps.piiGuard.inspect(respText);
      if (checked.action === "blocked") {
        blockedMessage = `Response blocked by PII guard policy (${checked.findings[0]?.rule ?? "pii_detected"})`;
      } else if (checked.action === "redacted" && checked.text !== respText) {
        clientJson = replaceResponseText(
          clientJson,
          decoded.operation,
          respText,
          checked.text,
          ctx.requestId,
          prepared.mergedOverrides.chatReasoningPath,
        );
        respText = checked.text;
        responseModified = true;
      }
    }
    if (!blockedMessage && respText.length > 0 && deps.moderationWebhook) {
      const decision = await deps.moderationWebhook.check(
        {
          request_id: ctx.requestId,
          stage: "response",
          model: candidate.model.publicId,
          operation: decoded.operation,
          organization_id: apiKey.organizationId,
          text: respText,
        },
        attemptSignal,
      );
      if (decision.action === "block") {
        blockedStatus = decision.http_status;
        blockedCode = decision.rule_code;
        blockedMessage = decision.message;
      } else if (decision.action === "redact" && decision.text !== respText) {
        clientJson = replaceResponseText(
          clientJson,
          decoded.operation,
          respText,
          decision.text,
          ctx.requestId,
          prepared.mergedOverrides.chatReasoningPath,
        );
        responseModified = true;
      }
    }
  }

  const upstreamVideoTaskId =
    decoded.operation === "videos" && !blockedMessage && !binaryResponse
      ? extractUpstreamAsyncTaskId(rawJson, prepared.resolvedProvider.config)
      : null;
  const videoTaskUuid = upstreamVideoTaskId !== null ? fastUuidV7() : null;
  const responseId =
    videoTaskUuid !== null
      ? `task_${videoTaskUuid}`
      : typeof clientJson.id === "string"
        ? clientJson.id
        : typeof rawJson.id === "string"
          ? rawJson.id
          : typeof rawJson.response_id === "string"
            ? rawJson.response_id
            : null;
  const activeCustomerSnap = accounting.getCustomerSnapshot(candidate);
  const responseExtractors = activeCustomerSnap?.card.formula?.customExtractors;
  const responseCustomMetrics =
    responseExtractors && responseExtractors.length > 0
      ? extractCustomMetrics(rawJson, responseExtractors, "response")
      : undefined;
  const mergedCustomMetrics =
    ctx.admitted.requestCustomMetrics || responseCustomMetrics
      ? {
          ...ctx.admitted.requestCustomMetrics,
          ...responseCustomMetrics,
        }
      : undefined;

  const plannedChargeId = videoTaskUuid !== null ? fastUuidV7() : undefined;
  let persistedTask: GatewayAsyncTaskRecord | null = null;
  if (videoTaskUuid !== null && upstreamVideoTaskId !== null) {
    const requestPricingContext: AsyncTaskRequestPricingContext | null =
      decoded.pricingAttrs || decoded.requestMetrics || ctx.admitted.requestCustomMetrics
        ? {
            ...(decoded.pricingAttrs ? { attrs: decoded.pricingAttrs } : {}),
            ...(decoded.requestMetrics ? { requestMetrics: decoded.requestMetrics } : {}),
            ...(ctx.admitted.requestCustomMetrics
              ? { requestCustomMetrics: ctx.admitted.requestCustomMetrics }
              : {}),
          }
        : null;
    try {
      persistedTask = await persistVideoAsyncTask(deps.db, {
        taskUuid: videoTaskUuid,
        requestId: ctx.requestId,
        chargeId: plannedChargeId ?? null,
        organizationId: apiKey.organizationId,
        apiKeyId: apiKey.id,
        channelId: candidate.route.channelId,
        channelKeyId: candidate.channelKey.id,
        modelPublicId: candidate.model.publicId,
        upstreamTaskId: upstreamVideoTaskId,
        status: normalizeInitialAsyncTaskStatus(rawJson, prepared.resolvedProvider.config),
        resultJson: rawJson,
        requestPricingContext,
        nowIso: new Date(deps.nowMs()).toISOString(),
      });
    } catch {
      await accounting.releaseOnFailure({
        candidate,
        latencyMs,
        errorCode: "async_task_persist_failed",
      });
      throw new GatewayError(503, "async_task_persist_failed", "Failed to persist async task");
    }
  }

  const settled = await accounting.settleSuccess({
    ...(plannedChargeId ? { chargeId: plannedChargeId } : {}),
    candidate,
    primaryCandidate,
    usage,
    ...(mergedCustomMetrics ? { customMetrics: mergedCustomMetrics } : {}),
    latencyMs,
    ttftMs: latencyMs,
    responseId,
    ...(blockedMessage ? { errorCode: blockedCode } : {}),
  });
  const outTokens = Number(usage.output_tokens ?? 0);
  deps.router.recordKeySuccess(candidate.channelKey.id);
  deps.router.recordChannelSuccess(candidate.route.channelId, latencyMs, outTokens, latencyMs);
  deps.metrics.recordTtft(latencyMs);

  if (persistedTask !== null) {
    if (settled.result.chargeId && settled.result.chargeId !== persistedTask.charge_id) {
      await updateAsyncTaskChargeId(deps.db, persistedTask.id, settled.result.chargeId).catch(
        () => undefined,
      );
      persistedTask = { ...persistedTask, charge_id: settled.result.chargeId };
    }
    clientJson = formatPublicAsyncTask(persistedTask) as unknown as Record<string, unknown>;
    responseModified = true;
  }

  const finalStatus = blockedMessage ? blockedStatus : successStatus;
  if (
    deps.requestLogWriter.mode === "full" ||
    (deps.requestLogWriter.mode === "errors_only" && finalStatus >= 400)
  ) {
    ctx.attempts?.push({
      channel_id: candidate.route.channelId,
      channel_key_hint: candidate.channelKey.secretHint,
      upstream_model: candidate.route.upstreamModelId,
      status: finalStatus,
      latency_ms: Math.max(0, Math.trunc(latencyMs)),
      ttft_ms: Math.max(0, Math.trunc(latencyMs)),
      retry_kind: null,
      error_code: blockedMessage ? blockedCode : null,
    });
    ctx.recordRequestLog?.({
      chargeId: settled.result.chargeId,
      channelId: candidate.route.channelId,
      modelPublicId: candidate.model.publicId,
      httpStatus: finalStatus,
      durationMs: performance.now() - decoded.startedAtMs,
      ttftMs: latencyMs,
      errorCode: blockedMessage ? blockedCode : null,
      errorMessage: blockedMessage ?? null,
      responseId,
    });
  }

  const headers: Record<string, string> = {
    "content-type": binaryResponse
      ? sanitizeUpstreamContentType(
          binaryResponse.contentType,
          "application/octet-stream",
          "application/octet-stream",
        )
      : "application/json",
    "x-request-id": ctx.requestId,
    "x-gateway-channel": candidate.route.channel.name,
    "x-gateway-cost-decimal": formatAtomsToDecimal(settled.customerCostAtoms, {
      currency: apiKey.orgSettlementCurrency,
      decimalsMap: ctx.snapshot.currencyDecimals,
    }),
    "x-gateway-cost-currency": apiKey.orgSettlementCurrency,
    ...buildRateLimitResponseHeaders(ctx.admitted.rateLimit, false),
  };

  if (blockedMessage) {
    return {
      kind: "response",
      response: new Response(
        JSON.stringify(
          formatProtocolError(
            decoded.operation,
            blockedStatus,
            blockedCode,
            blockedMessage,
            ctx.requestId,
          ),
        ),
        { status: blockedStatus, headers: { ...headers, "content-type": "application/json" } },
      ),
    };
  }

  if (binaryResponse) {
    return {
      kind: "response",
      response: new Response(isNullBodyStatus ? null : (binaryResponse.bytes as BodyInit), {
        status: successStatus,
        headers,
      }),
    };
  }

  if (respBytes[0] === 0xef && respBytes[1] === 0xbb && respBytes[2] === 0xbf) {
    respBytes = respBytes.subarray(3);
  }
  return {
    kind: "response",
    response: new Response(
      isNullBodyStatus
        ? null
        : responseModified
          ? stringifyExact(clientJson)
          : (respBytes as BodyInit),
      { status: successStatus, headers },
    ),
  };
}

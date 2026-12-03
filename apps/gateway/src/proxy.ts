import { GatewayError } from "@gateway/contracts";
import type { Operation } from "@gateway/kernel";
import { fastUuid } from "./proxy-state.ts";
import { logGatewayErrorMessage } from "./inference-request-log.ts";
import { ProviderParameterError } from "./provider-parameter-diagnostics.ts";
import { parseOrCreateTrace } from "./observability.ts";
import { suspendPublicRequestIdleTimeout } from "./public-request-socket.ts";
import type {
  InferenceContext,
  InferenceFastHandoff,
  ProxyDependencies,
} from "./inference/types.ts";
import { copyExact } from "@gateway/protocol";
import { resolveOutputBound } from "./request-metering.ts";
import { resolveInferenceRoutingPolicy } from "./inference/routing-policy.ts";
import {
  extractStickyAffinityKey,
  mergeAccountRoutingPreferences,
  parseOpenRouterModelSuffix,
} from "./inference/routing-extensions.ts";
import { errorJson } from "./inference/http.ts";
import { createInferenceTelemetry } from "./inference/telemetry.ts";
import { createInferenceResources } from "./inference/resources.ts";
import { createInferenceAccounting } from "./inference/accounting.ts";
import { admitInferenceRequest } from "./inference/request.ts";
import { routeInference } from "./inference/route-attempts.ts";

const FALLBACK_RETRYABLE_CODES = new Set([
  "no_route",
  "fx_rate_unavailable",
  "upstream_error",
  "upstream_failed",
  "invalid_upstream",
  "channel_saturated",
  "upstream_rate_limited",
  "upstream_auth_error",
  "upstream_timeout",
  "upstream_capacity",
  "provider_failed",
  "conversion_loss",
  "unsupported_capability",
]);

function isFallbackEligibleError(error: unknown): boolean {
  return error instanceof GatewayError && FALLBACK_RETRYABLE_CODES.has(error.code);
}

export async function handleInferenceRequest(
  c: InferenceContext,
  deps: ProxyDependencies,
  operation: Operation,
  pathOverride?: { model: string; stream: boolean },
  peerAddress?: string | (() => string | undefined),
  handoff?: InferenceFastHandoff,
  requestStart = performance.now(),
): Promise<Response> {
  const state = deps.state;
  const requestId = fastUuid();
  const trace = parseOrCreateTrace(c.req.raw.headers.get("traceparent") ?? undefined);
  deps.metrics.requestsTotal++;
  const telemetry = createInferenceTelemetry(deps, operation, requestId, trace, requestStart);
  const resources = createInferenceResources(
    deps,
    state,
    c.req.raw.signal,
    suspendPublicRequestIdleTimeout(c.req.raw),
  );
  try {
    const request = await admitInferenceRequest(
      c,
      deps,
      state,
      operation,
      requestId,
      trace,
      requestStart,
      resources,
      telemetry,
      pathOverride,
      peerAddress,
      handoff,
    );
    if (request.cacheKey) {
      const hit = state.getCachedResponse(request.cacheKey);
      if (hit) {
        telemetry.emitAccessLog(200, null);
        const headers = new Headers(hit.headers);
        headers.set("x-request-id", requestId);
        headers.set("x-trace-id", trace.traceId);
        headers.set("traceparent", trace.traceparent);
        headers.set("x-cache", "HIT");
        headers.set("content-type", hit.contentType);
        return new Response(hit.body as BodyInit, { status: 200, headers });
      }
    }
    const primaryAccounting = createInferenceAccounting(request, telemetry);
    try {
      const response = await routeInference(request, resources, telemetry, primaryAccounting);
      if (request.routedFromFallback || request.cacheKey) {
        const headers = new Headers(response.headers);
        if (request.routedFromFallback) headers.set("x-gateway-routed-model", request.model.name);
        if (request.cacheKey && !headers.has("x-cache")) headers.set("x-cache", "MISS");
        return new Response(response.body, { status: response.status, headers });
      }
      return response;
    } catch (primaryError) {
      const fallbacks = request.fallbackModels;
      if (!fallbacks?.length || !isFallbackEligibleError(primaryError)) {
        throw primaryError;
      }
      let lastError: unknown = primaryError;
      for (const rawFallback of fallbacks) {
        if (resources.interrupted()) throw lastError;
        const parsed = parseOpenRouterModelSuffix(rawFallback, request.snap);
        const fallbackModel = request.snap.models.get(parsed.modelName);
        if (
          !fallbackModel ||
          !fallbackModel.enabled ||
          !fallbackModel.operations.includes(operation) ||
          (request.key.models.length > 0 && !request.key.models.includes(fallbackModel.name))
        ) {
          continue;
        }
        const fallbackRequestId = fastUuid();
        const fallbackClientBody = copyExact(request.clientBody, {
          ...request.clientBody,
          model: fallbackModel.name,
        });
        const fallbackRouting = resolveInferenceRoutingPolicy(fallbackModel, operation);
        const fallbackOutputBound = resolveOutputBound(
          fallbackClientBody,
          operation,
          fallbackModel.max_output_tokens,
        );
        const fallbackStickyKey = extractStickyAffinityKey(
          request.billingAccount.id,
          fallbackModel.name,
          fallbackClientBody,
          c.req.raw.headers,
        );
        const fallbackBasePrefs = parsed.suffixSort
          ? { ...request.explicitProviderPrefs, sort: parsed.suffixSort }
          : request.explicitProviderPrefs;
        const fallbackProviderPrefs = mergeAccountRoutingPreferences(
          fallbackBasePrefs,
          request.billingAccount.routing_preferences,
        );
        const fallbackRequest = {
          ...request,
          requestId: fallbackRequestId,
          skipIdempotency: true,
          model: fallbackModel,
          clientBody: fallbackClientBody,
          routing: fallbackRouting,
          outputBound: fallbackOutputBound,
          providerPrefs: fallbackProviderPrefs,
          ...(fallbackStickyKey ? { stickyKey: fallbackStickyKey } : { stickyKey: undefined }),
        };
        telemetry.setModel(fallbackModel.name);
        telemetry.setBillingRequestId(fallbackRequestId);
        const fallbackAccounting = createInferenceAccounting(fallbackRequest, telemetry);
        try {
          const response = await routeInference(
            fallbackRequest,
            resources,
            telemetry,
            fallbackAccounting,
          );
          const headers = new Headers(response.headers);
          headers.set("x-gateway-routed-model", fallbackModel.name);
          return new Response(response.body, { status: response.status, headers });
        } catch (err) {
          lastError = err;
          if (!isFallbackEligibleError(err)) throw err;
        }
      }
      throw lastError;
    }
  } catch (error) {
    const status = error instanceof GatewayError ? error.status : 500;
    const code = error instanceof GatewayError ? error.code : "internal_error";
    telemetry.emitAccessLog(
      status,
      code,
      error instanceof ProviderParameterError
        ? error.diagnostic
        : error instanceof GatewayError
          ? logGatewayErrorMessage(error.message)
          : "Internal gateway error",
    );
    return errorJson(c, operation, error, requestId, trace);
  } finally {
    const released = resources.finishRequest();
    if (released) await released;
  }
}

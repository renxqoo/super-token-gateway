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
import { errorJson } from "./inference/http.ts";
import { createInferenceTelemetry } from "./inference/telemetry.ts";
import { createInferenceResources } from "./inference/resources.ts";
import { createInferenceAccounting } from "./inference/accounting.ts";
import { admitInferenceRequest, fallbackRequests } from "./inference/request.ts";
import { routeInference } from "./inference/route-attempts.ts";
import { findReplayResponse, identifyRequest } from "./inference/request-identity.ts";

const FALLBACK_RETRYABLE_CODES = new Set([
  "no_route",
  "fx_rate_unavailable",
  "price_limit_exceeded",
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
  "unmetered_tool",
  "billing_ceiling",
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
    const idempotencyKey = c.req.raw.headers.get("idempotency-key")?.trim();
    const identity = idempotencyKey ? await identifyRequest(request, idempotencyKey) : null;
    if (identity) {
      const prior = await findReplayResponse(request, telemetry, identity);
      if (prior) return prior;
    }
    let lastError: unknown;
    for (const candidate of fallbackRequests(request)) {
      if (lastError !== undefined && resources.interrupted()) throw lastError;
      telemetry.setModel(candidate.model.name);
      const accounting = createInferenceAccounting(candidate, telemetry);
      try {
        const response = await routeInference(
          candidate,
          resources,
          telemetry,
          accounting,
          identity,
        );
        if (!candidate.routedFromFallback) return response;
        const headers = new Headers(response.headers);
        headers.set("x-gateway-routed-model", candidate.model.name);
        return new Response(response.body, { status: response.status, headers });
      } catch (error) {
        if (accounting.hasAcquiredHold || !isFallbackEligibleError(error)) throw error;
        lastError = error;
      }
    }
    throw lastError;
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

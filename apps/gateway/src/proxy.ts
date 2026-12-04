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
  InferenceRequest,
} from "./inference/types.ts";
import { copyExact } from "@gateway/protocol";
import { resolveOutputBound } from "./request-metering.ts";
import { resolveInferenceRoutingPolicy } from "./inference/routing-policy.ts";
import {
  extractStickyAffinityKey,
  parseOpenRouterModelSuffix,
  parseProviderPreferences,
} from "./inference/routing-extensions.ts";
import { errorJson } from "./inference/http.ts";
import { createInferenceTelemetry } from "./inference/telemetry.ts";
import { createInferenceResources } from "./inference/resources.ts";
import { createInferenceAccounting } from "./inference/accounting.ts";
import { admitInferenceRequest } from "./inference/request.ts";
import { routeInference, type ModelRetry } from "./inference/route-attempts.ts";

import { findReplayResponse, identifyRequest } from "./inference/request-identity.ts";

function modelRequests(primary: InferenceRequest): InferenceRequest[] {
  const { fallbackModels, snap, key, operation, clientBody, rawRoutingBody } = primary;
  const result = [primary];
  if (!fallbackModels?.length) return result;
  const seen = new Set([primary.model.name]);
  for (const rawFallback of fallbackModels) {
    const parsed = parseOpenRouterModelSuffix(rawFallback, snap);
    const model = snap.models.get(parsed.modelName);
    if (
      !model?.enabled ||
      !model.operations.includes(operation) ||
      seen.has(model.name) ||
      (key.models.length > 0 && !key.models.includes(model.name))
    )
      continue;
    seen.add(model.name);
    const body = copyExact(clientBody, { ...clientBody, model: model.name });
    result.push({
      ...primary,
      model,
      clientBody: body,
      routing: resolveInferenceRoutingPolicy(model, operation),
      outputBound: resolveOutputBound(body, operation, model.max_output_tokens),
      stickyKey: extractStickyAffinityKey(
        primary.billingAccount.id,
        model.name,
        body,
        primary.c.req.raw.headers,
      ),
      providerPrefs: parseProviderPreferences(rawRoutingBody ?? clientBody, parsed.suffixSort),
      routedFromFallback: true,
    });
  }
  return result;
}

function routedResponse(response: Response, modelName: string) {
  const headers = new Headers(response.headers);
  headers.set("x-gateway-routed-model", modelName);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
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
    const candidates = modelRequests(request);
    const idempotencyKey = c.req.raw.headers.get("idempotency-key")?.trim();
    const idempotency = idempotencyKey ? await identifyRequest(request, idempotencyKey) : null;
    if (idempotency) {
      const prior = await findReplayResponse(request, telemetry, idempotency);
      if (prior) return prior;
    }
    const accounting = createInferenceAccounting(request, telemetry);
    let retry: ModelRetry | undefined;
    try {
      for (let index = 0; index < candidates.length; index++) {
        if (retry && resources.interrupted()) throw retry.error;
        const candidate = candidates[index]!;
        if (index > 0) {
          telemetry.switchModel(
            candidate.model.name,
            candidate.routing.ordering?.first_content_target_ms,
          );
          accounting.useModelRequest(candidate);
        }
        const result = await routeInference(candidate, resources, telemetry, accounting, {
          idempotency,
          hasFallback: index + 1 < candidates.length,
          previous: retry?.previous ?? null,
        });
        if (result instanceof Response) {
          return candidate.routedFromFallback
            ? routedResponse(result, candidate.model.name)
            : result;
        }
        retry = result;
      }
      throw retry!.error;
    } catch (error) {
      if (!resources.streamOwnsRequest) await accounting.rejectOutstandingHold();
      throw error;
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

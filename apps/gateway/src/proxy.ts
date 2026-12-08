import { isConversationalOperation, ModelError, type Operation } from "@gateway/ai/values";
import { adaptiveHeaderGraceMs } from "@gateway/kernel";
import { fastUuid } from "./proxy-state.ts";
import { logGatewayErrorMessage } from "./inference-request-log.ts";
import { ProviderParameterError } from "@gateway/ai";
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
import { admitInferenceRequest } from "./inference/request.ts";
import { routeInference, type ModelRetry } from "./inference/route-attempts.ts";
import { withAdaptiveStreamKeepAlive } from "./inference/adaptive-stream-bridge.ts";

import { findReplayResponse, identifyRequest } from "./inference/request-identity.ts";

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
    const candidates = await admitInferenceRequest(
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
    const [request] = candidates;
    const idempotencyKey = c.req.raw.headers.get("idempotency-key")?.trim();
    const idempotency = idempotencyKey ? await identifyRequest(request, idempotencyKey) : null;
    if (idempotency) {
      const prior = await findReplayResponse(request, telemetry, idempotency);
      if (prior) return prior;
    }
    const accounting = createInferenceAccounting(request, telemetry);
    const executeRouteCandidates = async (): Promise<Response> => {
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
            firstContentDeadlineMs: retry?.firstContentDeadlineMs ?? candidate.firstByteDeadlineMs,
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
        if (error instanceof ModelError)
          telemetry.ensureGatewayError(
            error.code,
            logGatewayErrorMessage(error.message) ?? undefined,
          );
        if (!resources.streamOwnsRequest) await accounting.rejectOutstandingHold();
        throw error;
      }
    };
    if (request.isStream && isConversationalOperation(operation)) {
      const modelRoutes = request.snap.routesByModel.get(request.model.name);
      const primaryChannelId = modelRoutes?.[0]?.channel_id;
      const p90TtftMs = primaryChannelId
        ? deps.healthCollector?.getP90TtftMs(primaryChannelId)
        : undefined;
      const firstContentBudget = Math.min(
        deps.config.attemptTimeoutMs,
        deps.config.defaultFirstContentTimeoutMs ?? 60_000,
      );
      const graceMs = adaptiveHeaderGraceMs(p90TtftMs, firstContentBudget);
      return await withAdaptiveStreamKeepAlive(executeRouteCandidates, {
        graceMs,
        requestId,
        trace,
        operation,
        signal: c.req.raw.signal,
        deadlines: state.deadlines,
        onBridgeStart: () => resources.retainAsyncOwner(),
        onBridgeError: (status, code, message) => {
          telemetry.emitAccessLog(status, code, logGatewayErrorMessage(message));
        },
      });
    }
    return await executeRouteCandidates();
  } catch (error) {
    const status = error instanceof ModelError ? error.status : 500;
    const code = error instanceof ModelError ? error.code : "internal_error";
    telemetry.emitAccessLog(
      status,
      code,
      error instanceof ProviderParameterError
        ? error.diagnostic
        : error instanceof ModelError
          ? logGatewayErrorMessage(error.message)
          : "Internal gateway error",
    );
    return errorJson(c, operation, error, requestId, trace);
  } finally {
    const released = resources.finishRequest();
    if (released) await released;
  }
}

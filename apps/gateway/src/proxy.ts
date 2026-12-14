import { isConversationalOperation, ModelError, type Operation } from "@gateway/ai/values";
import { adaptiveHeaderGraceMs } from "@gateway/kernel";
import { fastUuid } from "./proxy-state.ts";
import { logGatewayErrorMessage, publicRequestLog } from "./inference-request-log.ts";
import { ProviderParameterError } from "@gateway/ai";
import { parseOrCreateTrace } from "./observability.ts";
import { suspendPublicRequestIdleTimeout } from "./public-request-socket.ts";
import type {
  InferenceContext,
  InferenceFastHandoff,
  ProxyDependencies,
} from "./inference/types.ts";
import { errorJson } from "./inference/http.ts";
import { InferenceTelemetry } from "./inference/telemetry.ts";
import { createInferenceResources } from "./inference/resources.ts";
import { createInferenceAccounting } from "./inference/accounting.ts";
import { admitInferenceRequest } from "./inference/request.ts";
import { routeInference, type ModelRetry } from "./inference/route-attempts.ts";
import { withAdaptiveStreamKeepAlive } from "./inference/adaptive-stream-bridge.ts";

import { findReplayResponse, identifyRequest } from "./inference/request-identity.ts";

function routedResponse(response: Response, modelName: string, fallbackReason?: string) {
  const headers = new Headers(response.headers);
  headers.set("x-gateway-routed-model", modelName);
  if (fallbackReason) headers.set("x-gateway-fallback-reason", fallbackReason);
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
  const requestLog = publicRequestLog(c.req.raw);
  const requestId = requestLog?.id ?? fastUuid();
  const started = requestLog?.started ?? requestStart;
  const trace = parseOrCreateTrace(c.req.raw.headers.get("traceparent") ?? undefined);
  deps.metrics.requestsTotal++;
  const telemetry = new InferenceTelemetry(deps, operation, requestId, trace, started, requestLog);
  let preventRetry = false;
  const resources = createInferenceResources(
    deps,
    state,
    c.req.raw.signal,
    suspendPublicRequestIdleTimeout(c.req.raw),
  );
  try {
    const plan = await admitInferenceRequest(
      c,
      deps,
      state,
      operation,
      requestId,
      trace,
      started,
      resources,
      telemetry,
      pathOverride,
      peerAddress,
      handoff,
    );
    const request = plan.primary;
    const idempotencyKey = c.req.raw.headers.get("idempotency-key")?.trim();
    const idempotency = idempotencyKey ? await identifyRequest(request, idempotencyKey) : null;
    if (idempotency) {
      const prior = await findReplayResponse(request, telemetry, idempotency);
      if (prior) return prior;
    }
    const accounting = createInferenceAccounting(request, telemetry, resources.admissionSignal);
    const executeRouteCandidates = async (): Promise<Response> => {
      let retry: ModelRetry | undefined;
      const triedModels = new Set<string>();
      const queue = [plan.primary, ...plan.genericFallbacks];
      const remainingSemantic = (kind: "context_window_exceeded" | "content_policy_violation") => {
        const source =
          kind === "context_window_exceeded"
            ? plan.contextWindowFallbacks
            : plan.contentPolicyFallbacks;
        return source.filter((item) => !triedModels.has(item.model.name));
      };
      try {
        let attemptIndex = 0;
        while (queue.length > 0) {
          if (retry && resources.interrupted()) throw retry.error;
          const baseCandidate = queue.shift()!;
          if (triedModels.has(baseCandidate.model.name)) continue;
          triedModels.add(baseCandidate.model.name);
          const hasContextWindowFallback = remainingSemantic("context_window_exceeded").length > 0;
          const hasContentPolicyFallback = remainingSemantic("content_policy_violation").length > 0;
          const candidate = {
            ...baseCandidate,
            hasContextWindowFallback,
            hasContentPolicyFallback,
          };
          if (attemptIndex > 0) {
            telemetry.switchModel(
              candidate.model.name,
              candidate.routing.ordering?.first_content_target_ms,
            );
            accounting.useModelRequest(candidate);
          }
          attemptIndex++;
          const hasMoreQueued = queue.some((item) => !triedModels.has(item.model.name));
          const result = await routeInference(candidate, resources, telemetry, accounting, {
            idempotency,
            hasFallback: hasMoreQueued,
            previous: retry?.previous ?? null,
            firstContentDeadlineMs: retry?.firstContentDeadlineMs ?? candidate.firstByteDeadlineMs,
          });
          if (result instanceof Response) {
            if (result.status >= 400) {
              preventRetry = accounting.mayHaveExecuted;
              if (preventRetry) preventAutomaticRetry(result);
              await accounting.reviewUnconfirmedDelivery();
            } else if (requestLog && accounting.isSettled)
              requestLog.reviewUnconfirmedDelivery = () => accounting.reviewUnconfirmedDelivery();
            return candidate.routedFromFallback
              ? routedResponse(result, candidate.model.name, candidate.fallbackReason)
              : result;
          }
          retry = result;
          if (result.semanticFallback) {
            const nextSemantic = remainingSemantic(result.semanticFallback);
            queue.length = 0;
            queue.push(...nextSemantic);
          }
        }
        throw retry!.error;
      } catch (error) {
        if (error instanceof ModelError)
          telemetry.ensureGatewayError(
            error.code,
            logGatewayErrorMessage(error.message) ?? undefined,
          );
        preventRetry = accounting.mayHaveExecuted;
        if (!resources.streamOwnsRequest) {
          await accounting.rejectOutstandingHold();
          await accounting.reviewUnconfirmedDelivery();
        }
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
        onReaderCancel: () => resources.cancelReader(),
        onForward: (chunk) => resources.forwardBridgeOutput(chunk),
        onBridgeStart: (stop) => {
          if (requestLog && operation === "chat" && !accounting.hasAcquiredHold)
            requestLog.trackDelivery = true;
          telemetry.noteClientSse("bridge");
          const release = resources.retainBridge(stop);
          return () => {
            if (
              resources.interrupted(true) &&
              accounting.isSettled &&
              !accounting.hasBusinessOutput
            ) {
              void accounting.reviewUnconfirmedDelivery().then(release, release);
            } else release();
          };
        },
        onBridgeError: (status, code, message) => {
          if (status !== 499) telemetry.noteClientTerminalError(code);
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
    const response = errorJson(c, operation, error, requestId, trace);
    if (preventRetry || code === "idempotency_conflict") preventAutomaticRetry(response);
    return response;
  } finally {
    const released = resources.finishRequest();
    if (released) await released;
  }
}

function preventAutomaticRetry(response: Response) {
  response.headers.delete("retry-after");
  response.headers.set("x-should-retry", "false");
}

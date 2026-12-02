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
import { admitInferenceRequest } from "./inference/request.ts";
import { routeInference } from "./inference/route-attempts.ts";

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
    const accounting = createInferenceAccounting(request, telemetry);
    return await routeInference(request, resources, telemetry, accounting);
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

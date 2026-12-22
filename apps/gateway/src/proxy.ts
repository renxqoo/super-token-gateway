import { formatProtocolError } from "@gateway/ai";
import { ModelError, type Operation } from "@gateway/ai/values";
import { BillingError } from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import { assertModelAllowed, authenticateRequest } from "./auth.ts";
import { createRequestAccounting } from "./inference/accounting.ts";
import { admitInferenceRequest } from "./inference/admission.ts";
import { dispatchCountTokens } from "./inference/count-tokens.ts";
import { dispatchInference } from "./inference/dispatch.ts";
import { decodeCountTokensRequest, decodeInferenceRequest } from "./inference/request.ts";
import type { GatewayDeps, RequestContext } from "./inference/types.ts";
import { parseRoutingExtensions, resolveModelSuffix, type DispatchCandidate } from "./routing.ts";

export type ProxyInferenceInput = {
  readonly deps: GatewayDeps;
  readonly request: Request;
  readonly operation: Operation;
  readonly modelFromPath?: string | undefined;
  readonly streamFromPath?: boolean | undefined;
};

export function formatErrorResponse(
  operation: Operation,
  error: unknown,
  requestId: string,
): Response {
  const status =
    error instanceof ModelError
      ? error.status
      : error instanceof BillingError
        ? error.httpStatus
        : 500;
  const code =
    error instanceof ModelError || error instanceof BillingError ? error.code : "internal_error";
  const message =
    error instanceof ModelError || error instanceof BillingError
      ? error.message
      : "Internal gateway error";
  return new Response(
    JSON.stringify(formatProtocolError(operation, status, code, message, requestId)),
    {
      status,
      headers: {
        "content-type": "application/json",
        "x-request-id": requestId,
      },
    },
  );
}

export async function proxyInferenceRequest(input: ProxyInferenceInput): Promise<Response> {
  const { deps, request, operation, modelFromPath, streamFromPath } = input;
  const startedAtMs = performance.now();
  const drainController = new AbortController();
  const slot = deps.lifecycle.enterCallback(() => {
    drainController.abort(new Error("gateway_draining"));
  });
  let streamHandoff = false;
  const handoffStreamLifecycle = (done: Promise<void>) => {
    if (streamHandoff) return;
    streamHandoff = true;
    const tracked = done.finally(() => {
      slot.release();
    });
    deps.lifecycle.track(tracked);
  };
  let requestId: string = crypto.randomUUID();
  let statusForMetrics = 500;

  try {
    const url = new URL(request.url);
    const apiKey = await authenticateRequest({
      headers: request.headers,
      url,
      keyPepper: deps.config.keyPepper,
      apiKeyCache: deps.apiKeyCache,
      quotaGuard: deps.quotaGuard,
    });
    const snapshot = deps.snapshotStore.get();
    const decoded = await decodeInferenceRequest({
      deps,
      request,
      operation,
      apiKey,
      snapshot,
      modelFromPath,
      streamFromPath,
    });
    requestId = decoded.requestId;

    const primaryModel = snapshot.modelsByPublicId.get(decoded.routing.primaryModel);
    if (!primaryModel) {
      throw new GatewayError(404, "model_not_found", `Unknown model: ${decoded.rawModel}`);
    }
    assertModelAllowed(apiKey, primaryModel.publicId);

    const candidates: DispatchCandidate[] = [];
    const modelQueue = [decoded.routing.primaryModel, ...decoded.routing.fallbackModels];
    for (const rawCandidateModel of modelQueue) {
      const resolved = resolveModelSuffix(rawCandidateModel, snapshot.modelsByPublicId);
      const model = snapshot.modelsByPublicId.get(resolved.modelName);
      if (!model) continue;
      if (apiKey.allowedModels !== null && !apiKey.allowedModels.includes(model.publicId)) {
        continue;
      }
      const routes = snapshot.routesByModelId.get(model.id) ?? [];
      const selected = deps.router.selectCandidatesForModel({
        model,
        routes,
        pricingPlan: snapshot.pricingPlan,
        currencyDecimals: snapshot.currencyDecimals,
        operation,
        strategy: decoded.routing.strategy,
        providerPrefs: decoded.routing.providerPrefs,
      });
      for (const cand of selected) candidates.push(cand);
    }

    if (candidates.length === 0) {
      if (decoded.routing.providerPrefs !== undefined) {
        let hasHealthyIgnoringPrefs = false;
        for (const rawCandidateModel of modelQueue) {
          const resolved = resolveModelSuffix(rawCandidateModel, snapshot.modelsByPublicId);
          const model = snapshot.modelsByPublicId.get(resolved.modelName);
          if (!model) continue;
          if (apiKey.allowedModels !== null && !apiKey.allowedModels.includes(model.publicId)) {
            continue;
          }
          const routes = snapshot.routesByModelId.get(model.id) ?? [];
          const unfiltered = deps.router.selectCandidatesForModel({
            model,
            routes,
            pricingPlan: snapshot.pricingPlan,
            currencyDecimals: snapshot.currencyDecimals,
            operation,
            strategy: decoded.routing.strategy,
            providerPrefs: undefined,
          });
          if (unfiltered.length > 0) {
            hasHealthyIgnoringPrefs = true;
            break;
          }
        }
        if (hasHealthyIgnoringPrefs) {
          throw new GatewayError(
            404,
            "no_matching_provider",
            `No available provider matches the requested routing policy for model ${primaryModel.publicId}`,
          );
        }
      }
      throw new GatewayError(
        503,
        "no_healthy_channel",
        `No healthy channel available for model ${primaryModel.publicId}`,
      );
    }

    const candidateModels = [...new Map(candidates.map((c) => [c.model.id, c.model])).values()];

    const admitted = await admitInferenceRequest({
      deps,
      apiKey,
      snapshot,
      model: primaryModel,
      candidateModels,
      decoded,
    });

    const admittedCandidates = candidates.filter((c) => admitted.admittedModelIds.has(c.model.id));
    if (admittedCandidates.length === 0) {
      admitted.stopRenew();
      await deps.quotaGuard
        .releaseHold(apiKey.organizationId, decoded.requestId)
        .catch(() => undefined);
      throw new GatewayError(402, "insufficient_balance", "Insufficient organization balance");
    }

    const ctx: RequestContext = {
      requestId: decoded.requestId,
      apiKey,
      snapshot,
      decoded,
      primaryModel,
      admitted,
      clientSignal: request.signal,
      drainSignal: drainController.signal,
      handoffStreamLifecycle,
    };
    const accounting = createRequestAccounting(deps, ctx);

    try {
      const response = await dispatchInference({
        deps,
        ctx,
        accounting,
        candidates: admittedCandidates,
      });
      statusForMetrics = response.status;
      return response;
    } catch (error) {
      if (!accounting.isFinalized) {
        await accounting
          .releaseOnFailure({
            candidate: admittedCandidates[0],
            latencyMs: performance.now() - startedAtMs,
            errorCode: error instanceof ModelError ? error.code : "dispatch_error",
          })
          .catch(() => undefined);
      }
      throw error;
    }
  } catch (error) {
    const response = formatErrorResponse(operation, error, requestId);
    statusForMetrics = response.status;
    return response;
  } finally {
    if (!streamHandoff) {
      slot.release();
    }
    deps.metrics.recordRequest(operation, statusForMetrics, performance.now() - startedAtMs);
  }
}

export async function proxyCountTokensRequest(input: {
  deps: GatewayDeps;
  request: Request;
  protocol: "messages" | "responses" | "gemini";
  modelFromPath?: string | undefined;
}): Promise<Response> {
  const { deps, request, protocol, modelFromPath } = input;
  const startedAtMs = performance.now();
  const requestId = crypto.randomUUID();
  let status = 200;
  try {
    const url = new URL(request.url);
    const apiKey = await authenticateRequest({
      headers: request.headers,
      url,
      keyPepper: deps.config.keyPepper,
      apiKeyCache: deps.apiKeyCache,
      quotaGuard: deps.quotaGuard,
      checkRevocationNow: true,
    });
    const decoded = await decodeCountTokensRequest({
      request,
      operation: protocol,
      maxBodyBytes: deps.config.maxBodyBytes,
      modelFromPath,
    });
    const snapshot = deps.snapshotStore.get();
    const routing = parseRoutingExtensions(
      decoded.model,
      decoded.clientBody,
      snapshot.modelsByPublicId,
      deps.config.defaultRoutingStrategy,
    );
    const model = snapshot.modelsByPublicId.get(routing.primaryModel);
    if (!model) {
      throw new GatewayError(404, "model_not_found", `Unknown model: ${decoded.model}`);
    }
    assertModelAllowed(apiKey, model.publicId);
    const routes = snapshot.routesByModelId.get(model.id) ?? [];
    const candidates = deps.router.selectCandidatesForModel({
      model,
      routes,
      pricingPlan: snapshot.pricingPlan,
      currencyDecimals: snapshot.currencyDecimals,
      operation: protocol,
      strategy: routing.strategy,
      providerPrefs: routing.providerPrefs,
    });
    const response = await dispatchCountTokens({
      deps,
      protocol,
      requestId,
      clientBody: decoded.clientBody,
      clientHeaders: request.headers,
      estimatedTokens: decoded.estimatedTokens,
      candidates,
      signal: request.signal,
    });
    status = response.status;
    return response;
  } catch (error) {
    const response = formatErrorResponse(protocol, error, requestId);
    status = response.status;
    return response;
  } finally {
    deps.metrics.recordRequest(`${protocol}:count_tokens`, status, performance.now() - startedAtMs);
  }
}

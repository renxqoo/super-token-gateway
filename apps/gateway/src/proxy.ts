import { formatProtocolError } from "@gateway/ai";
import { ModelError, type Operation } from "@gateway/ai/values";
import { BillingError } from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import { fastUuidV7, type InferenceLogAttempt } from "@gateway/db";
import { DomainError } from "@gateway/kernel";
import {
  assertIpAllowed,
  assertModelAllowed,
  authenticateRequest,
  type AuthenticatedApiKey,
} from "./auth.ts";
import { createRequestAccounting } from "./inference/accounting.ts";
import { admitInferenceRequest } from "./inference/admission.ts";
import { dispatchCountTokens } from "./inference/count-tokens.ts";
import { dispatchInference } from "./inference/dispatch.ts";
import { decodeCountTokensRequest, decodeInferenceRequest } from "./inference/request.ts";
import type { GatewayDeps, RecordRequestLogInput, RequestContext } from "./inference/types.ts";
import {
  buildEdgeIpBlockError,
  GatewayAccessError,
  resolveGatewayClientIp,
} from "./rate-limit-headers.ts";
import { parseRoutingExtensions, resolveModelSuffix, type DispatchCandidate } from "./routing.ts";
import { resolveActiveFallbackSubsidy } from "./subsidy.ts";

function parseRequestTags(headers: Headers, apiKeyTags: readonly string[]): string[] {
  const combined: string[] = [...apiKeyTags];
  const raw = headers.get("x-gateway-tags");
  if (raw) {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed) combined.push(trimmed);
    }
  }
  return combined;
}

export type ProxyInferenceInput = {
  readonly deps: GatewayDeps;
  readonly request: Request;
  readonly operation: Operation;
  readonly modelFromPath?: string | undefined;
  readonly streamFromPath?: boolean | undefined;
  readonly peerIp?: string | undefined;
};

export async function authenticateAndGuardClient(input: {
  deps: GatewayDeps;
  request: Request;
  peerIp?: string | undefined;
  checkRevocationNow?: boolean | undefined;
  onAuthenticatedKey?: ((apiKey: AuthenticatedApiKey) => void) | undefined;
}): Promise<{ apiKey: AuthenticatedApiKey; clientIp: string | undefined }> {
  const { deps, request, peerIp, checkRevocationNow, onAuthenticatedKey } = input;
  const clientIp = resolveGatewayClientIp(request, peerIp, deps.config.trustedProxyCidrs);
  const snapshot = deps.snapshotStore.get();
  if (clientIp && deps.edgeIpGuard) {
    const edgeCheck = await deps.edgeIpGuard.checkBeforeAuth(clientIp, {
      ipRpmLimit: snapshot.settings.gatewayIpRpmLimit ?? 0,
      nowMs: deps.nowMs(),
    });
    if (!edgeCheck.allowed) {
      deps.metrics.recordEdgeIpBlocked(
        edgeCheck.reason === "ip_auth_blocked" ? "auth_fail" : "ip_rpm",
      );
      throw buildEdgeIpBlockError(edgeCheck);
    }
  }
  let apiKey: AuthenticatedApiKey;
  try {
    apiKey = await authenticateRequest({
      headers: request.headers,
      requestUrl: request.url,
      keyPepper: deps.config.keyPepper,
      apiKeyCache: deps.apiKeyCache,
      quotaGuard: deps.quotaGuard,
      checkRevocationNow,
      onApiKeyAuthenticated: (apiKeyId, tsMs) => {
        deps.apiKeyUsageTracker.touch(apiKeyId, tsMs);
      },
      nowMs: deps.nowMs,
    });
  } catch (error) {
    if (error instanceof ModelError && error.status === 401 && clientIp && deps.edgeIpGuard) {
      await deps.edgeIpGuard
        .recordAuthFailure(clientIp, {
          failLimit: snapshot.settings.gatewayIpAuthFailLimit ?? 30,
          blockSec: snapshot.settings.gatewayIpAuthBlockSec ?? 300,
          nowMs: deps.nowMs(),
        })
        .catch(() => undefined);
    }
    throw error;
  }
  onAuthenticatedKey?.(apiKey);
  try {
    assertIpAllowed(apiKey, clientIp);
  } catch (error) {
    if (error instanceof GatewayAccessError && error.code === "ip_not_allowed") {
      const rawScope = error.extra?.scope;
      deps.metrics.recordIpAllowlistBlocked(rawScope === "api_key" ? "api_key" : "org");
    }
    throw error;
  }
  return { apiKey, clientIp };
}

function isClientCeilingDomainError(error: unknown): error is DomainError {
  return (
    error instanceof DomainError &&
    (error.code === "billing_ceiling" || error.code === "input_reservation_ceiling")
  );
}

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
        : isClientCeilingDomainError(error)
          ? 400
          : 500;
  const code =
    error instanceof ModelError ||
    error instanceof BillingError ||
    isClientCeilingDomainError(error)
      ? error.code
      : "internal_error";
  const message =
    error instanceof ModelError ||
    error instanceof BillingError ||
    isClientCeilingDomainError(error)
      ? error.message
      : "Internal gateway error";
  const extra = error instanceof GatewayAccessError ? error.extra : undefined;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-request-id": requestId,
    ...(error instanceof GatewayAccessError && error.headers ? error.headers : {}),
  };
  return new Response(
    JSON.stringify(
      formatProtocolError(
        operation,
        status,
        code,
        message,
        requestId,
        extra ? { ...extra } : undefined,
      ),
    ),
    { status, headers },
  );
}

export async function proxyInferenceRequest(input: ProxyInferenceInput): Promise<Response> {
  const { deps, request, operation, modelFromPath, streamFromPath } = input;
  const startedAtMs = performance.now();
  const startedEpochMs = deps.nowMs();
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
  let requestId: string = fastUuidV7();
  let statusForMetrics = 500;
  let authedKey: AuthenticatedApiKey | null = null;
  let resolvedModelPublicId = modelFromPath ?? "unknown";
  const attempts: InferenceLogAttempt[] = [];
  let logEmitted = false;
  const recordRequestLog = (entry: RecordRequestLogInput) => {
    if (logEmitted) return;
    const logMode = deps.requestLogWriter.mode;
    if (logMode === "off" || (logMode === "errors_only" && entry.httpStatus < 400)) return;
    logEmitted = true;
    deps.requestLogWriter.enqueue({
      request_id: requestId,
      started_at: new Date(startedEpochMs).toISOString(),
      charge_id: entry.chargeId ?? null,
      organization_id: authedKey?.organizationId ?? null,
      api_key_id: authedKey?.id ?? null,
      operation,
      model_public_id: entry.modelPublicId ?? resolvedModelPublicId,
      channel_id: entry.channelId ?? null,
      http_status: entry.httpStatus,
      duration_ms: Math.max(0, Math.trunc(entry.durationMs)),
      ttft_ms:
        entry.ttftMs !== undefined && entry.ttftMs !== null
          ? Math.max(0, Math.trunc(entry.ttftMs))
          : null,
      error_code: entry.errorCode ?? null,
      error_message: entry.errorMessage ?? null,
      response_id: entry.responseId ?? null,
      app_referer: request.headers.get("http-referer") ?? request.headers.get("referer"),
      app_title: request.headers.get("x-title"),
      tags: parseRequestTags(request.headers, authedKey?.tags ?? []),
      attempts,
    });
  };

  try {
    const { apiKey } = await authenticateAndGuardClient({
      deps,
      request,
      peerIp: input.peerIp,
      onAuthenticatedKey: (key) => {
        authedKey = key;
      },
    });
    const snapshot = deps.snapshotStore.get();
    const decoded = await decodeInferenceRequest({
      deps,
      request,
      operation,
      apiKey,
      snapshot,
      requestId,
      modelFromPath,
      streamFromPath,
    });
    requestId = decoded.requestId;
    resolvedModelPublicId = decoded.routing.primaryModel || decoded.rawModel;

    const primaryModel = snapshot.modelsByPublicId.get(decoded.routing.primaryModel);
    if (!primaryModel) {
      throw new GatewayError(404, "model_not_found", `Unknown model: ${decoded.rawModel}`);
    }
    resolvedModelPublicId = primaryModel.publicId;
    assertModelAllowed(apiKey, primaryModel.publicId);
    if (
      primaryModel.allowedOperations.length > 0 &&
      !primaryModel.allowedOperations.includes(operation)
    ) {
      throw new GatewayError(
        400,
        "operation_not_supported",
        `Model ${primaryModel.publicId} does not support operation ${operation}`,
      );
    }

    const candidates: DispatchCandidate[] = [];
    const modelQueue = [decoded.routing.primaryModel, ...decoded.routing.fallbackModels];
    for (const rawCandidateModel of modelQueue) {
      const resolved = resolveModelSuffix(rawCandidateModel, snapshot.modelsByPublicId);
      const model = snapshot.modelsByPublicId.get(resolved.modelName);
      if (!model) continue;
      if (apiKey.allowedModels !== null && !apiKey.allowedModels.includes(model.publicId)) {
        continue;
      }
      if (model.allowedOperations.length > 0 && !model.allowedOperations.includes(operation)) {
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
      if (decoded.routing.hasRequestProviderPrefs === true) {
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

    const candidateModels =
      candidates.length === 1
        ? [candidates[0]!.model]
        : [...new Map(candidates.map((c) => [c.model.id, c.model])).values()];
    const primaryRoutes = snapshot.routesByModelId.get(primaryModel.id) ?? [];
    const nominalPrimary =
      primaryRoutes.length <= 1
        ? candidates[0]!
        : deps.router.selectNominalPrimaryCandidate({
            model: primaryModel,
            routes: primaryRoutes,
            pricingPlan: snapshot.pricingPlan,
            currencyDecimals: snapshot.currencyDecimals,
            operation,
            strategy: decoded.routing.strategy,
            providerPrefs: decoded.routing.providerPrefs,
          });
    const primaryCandidateRef =
      nominalPrimary &&
      nominalPrimary.route.id !== candidates[0]!.route.id &&
      !deps.router.hasHealthyKey(nominalPrimary.route.channel)
        ? nominalPrimary
        : candidates[0]!;

    const admitted = await admitInferenceRequest({
      deps,
      apiKey,
      snapshot,
      model: primaryModel,
      candidateModels,
      candidates,
      primaryCandidate: primaryCandidateRef,
      decoded,
    });

    const admittedCandidates = candidates.filter(
      (c) =>
        admitted.admittedModelIds.has(c.model.id) ||
        (c.route.id !== primaryCandidateRef.route.id &&
          resolveActiveFallbackSubsidy(
            primaryCandidateRef.route,
            c.route,
            apiKey.organizationId,
          ) !== null),
    );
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
      attempts,
      recordRequestLog,
    };
    const accounting = createRequestAccounting(deps, ctx);

    try {
      const response = await dispatchInference({
        deps,
        ctx,
        accounting,
        candidates: admittedCandidates,
        primaryCandidate: primaryCandidateRef,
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
    recordRequestLog({
      channelId: attempts.at(-1)?.channel_id ?? null,
      httpStatus: response.status,
      durationMs: performance.now() - startedAtMs,
      errorCode:
        error instanceof ModelError ||
        error instanceof BillingError ||
        isClientCeilingDomainError(error)
          ? error.code
          : "internal_error",
      errorMessage:
        error instanceof ModelError ||
        error instanceof BillingError ||
        isClientCeilingDomainError(error)
          ? error.message
          : "Internal gateway error",
    });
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
  peerIp?: string | undefined;
}): Promise<Response> {
  const { deps, request, protocol, modelFromPath, peerIp } = input;
  const startedAtMs = performance.now();
  const requestId = crypto.randomUUID();
  let status = 200;
  try {
    const { apiKey } = await authenticateAndGuardClient({
      deps,
      request,
      peerIp,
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
      snapshot.routingPrefsByOrgId.get(apiKey.organizationId),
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

import { ModelError, isConversationalOperation } from "@gateway/ai/values";
import { DEFAULT_EXTENDED_CACHE_STICKY_TTL_MS, GatewayError } from "@gateway/contracts";
import {
  prepareUpstreamRequest,
  providerReconciliationId,
  type UpstreamRequestPlan,
} from "@gateway/ai";
import { executeAttempt } from "./attempt/execute.ts";
import { getHeaderValue } from "./attempt/response/http.ts";
import type { RetryAttempt } from "./attempt/host.ts";
import { openChannelOutcome } from "./channel-outcome.ts";
import type { EffectiveCustomerPrice } from "../pricing.ts";
import type { InferenceAccounting } from "./accounting.ts";
import type { InferenceRoutes } from "./candidates.ts";
import {
  allowsFallback,
  ambiguousRetryInputTokens,
  rejectedAttemptOutcome,
  supplierReconciliation,
} from "./failover-policy.ts";
import { createAttemptPricing, createResponseDiagnostics, gatewayModelTransport } from "./ai.ts";
import type { RouteInput, RouteOutputAdmission } from "./policy.ts";
import type { InferenceResources } from "./resources.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { InferenceRequest } from "./types.ts";
import type { CommittedSubsidyBudget } from "./margin-guard.ts";
import {
  isRouteCompatibilityError,
  type DispatchReservation,
  type UpstreamPreparation,
} from "./upstream-attempt.ts";

function positiveMs(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function stickyPinTtlMs(
  channelRoutingPolicy: Record<string, unknown> | undefined,
  extendedCacheTtl: boolean | undefined,
): number | undefined {
  const raw = channelRoutingPolicy?.cache_affinity;
  const cacheAffinity =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : undefined;
  return extendedCacheTtl
    ? (positiveMs(cacheAffinity?.extended_cache_ttl_ms) ?? DEFAULT_EXTENDED_CACHE_STICKY_TTL_MS)
    : positiveMs(cacheAffinity?.cache_ttl_ms);
}

export async function dispatchInferenceAttempt(
  request: InferenceRequest,
  resources: InferenceResources,
  telemetry: InferenceTelemetry,
  accounting: InferenceAccounting,
  routes: InferenceRoutes,
  reservation: DispatchReservation,
  preparation: UpstreamPreparation,
  output: RouteOutputAdmission,
  options: {
    cursor: number;
    attemptId: string;
    attemptNumber: number;
    hasModelFallback: boolean;
    hasNextAttempt: boolean;
    connectTimeoutMs?: number | undefined;
    attemptTimeoutMs: number;
    firstContentDeadlineRequired: boolean;
    baseAttemptTimeoutMs: number;
    streamIdleTimeoutMs?: number | undefined;
    cacheRetry?: "initial" | "retry" | undefined;
    previousFailedChannelId?: string | undefined;
    subsidyLossAtoms?: bigint | undefined;
    committedSubsidy?: CommittedSubsidyBudget | undefined;
    preparedAttempt: UpstreamRequestPlan | null;
    attemptInput: RouteInput;
    candBilling: EffectiveCustomerPrice;
    outputBound?: number;
  },
): Promise<Response | RetryAttempt> {
  const { deps, operation, isMultipartOp, routing } = request;
  const { requireExecutionEvidence } = routing.failover;
  const {
    cursor,
    attemptId: activeAttemptId,
    attemptNumber,
    attemptTimeoutMs,
    baseAttemptTimeoutMs,
    preparedAttempt,
    attemptInput,
    candBilling,
  } = options;
  const {
    body: attemptBody,
    measurement,
    chars,
    pluginSignal,
    audit: preRequestAudit,
  } = attemptInput;
  const entry = routes.selected[cursor]!;
  const cand = entry.route;
  const hasBackup = cursor + 1 < routes.selected.length || options.hasModelFallback;
  const singleRoute = routes.selected.length === 1 && !options.hasModelFallback;
  const releaseBackups = () => routes.releaseUnusedProbes(cursor + 1);
  const { upstreamOptions } = preparation;
  const { admitOutputPolicy, rejectOutputPolicy } = output;
  const attempt = resources.startAttempt(pluginSignal, attemptTimeoutMs);
  const startedAt = performance.now();
  telemetry.beginAttempt(
    cand.channel.name,
    cand.route.id,
    activeAttemptId,
    attemptNumber,
    startedAt,
    reservation.timing,
    {
      channelId: cand.channel.id,
      previousChannelId: options.previousFailedChannelId,
      subsidyLossAtoms: options.subsidyLossAtoms ?? 0n,
    },
  );
  telemetry.observeAttempt({ upstream_model: cand.route.upstream_model });
  const { providerIdHeader, requiresEvidence } = supplierReconciliation(cand);
  const rejectedOutcome = (notExecuted = false, requireEvidence = false) => {
    const outcome = rejectedAttemptOutcome(
      notExecuted,
      requireEvidence ||
        requireExecutionEvidence ||
        requiresEvidence ||
        resources.videoAdmissionRetained,
    );
    if (notExecuted) accounting.setDispatched(false);
    if (outcome === "UNKNOWN") accounting.noteUnknownAttempt();
    else accounting.noteRejectedAttempt();
    return outcome;
  };
  const { channel, holdChannel, recordDialFailure } = openChannelOutcome(
    deps.router,
    routes,
    cand.channel.id,
    entry.probe,
  );
  let prepared: Awaited<ReturnType<typeof prepareUpstreamRequest>>;
  try {
    pluginSignal.throwIfAborted();
    if (resources.interrupted(true)) throw resources.admissionError(resources.quotaLost(true));
    if (preparedAttempt) {
      prepared =
        "authorize" in preparedAttempt
          ? await preparedAttempt.authorize(attempt.signal())
          : preparedAttempt;
    } else {
      const canMutateClientBody = singleRoute && !isMultipartOp;
      const meteredValidation =
        candBilling.meteredAllowedServiceTier || candBilling.meteredAllowedHostedTools
          ? {
              ...(candBilling.meteredAllowedServiceTier
                ? { requiredServiceTier: candBilling.meteredAllowedServiceTier }
                : {}),
              ...(candBilling.meteredAllowedHostedTools
                ? { allowedHostedTools: candBilling.meteredAllowedHostedTools }
                : {}),
            }
          : undefined;
      const upstreamOpts = upstreamOptions(
        cand,
        attemptBody,
        canMutateClientBody,
        meteredValidation,
        options.outputBound,
      );
      prepared = await prepareUpstreamRequest({ ...upstreamOpts, signal: attempt.signal() });
    }
    const admission = deps.checkConsoleAdmission(request.billingAccount, request.key);
    if (admission) await admission;
  } catch (err) {
    if (err instanceof ModelError && /^(?:conversion_loss$|provider_)/.test(err.code)) {
      telemetry.recordAttemptFailure(err.code);
    }
    attempt.finishExchange();
    pluginSignal.throwIfAborted();
    if (hasBackup && isRouteCompatibilityError(err)) {
      channel.release();
      return { outcome: "FAILED", error: err };
    }
    if (
      err instanceof ModelError &&
      (err.code === "provider_capacity_unavailable" || err.code === "provider_plugin_fault")
    ) {
      channel.release();
      releaseBackups();
      await accounting.finishFailedRequest();
      throw err;
    }
    if (
      err instanceof ModelError &&
      (err.code === "provider_plugin_unavailable" || err.code === "provider_adapter_failed")
    ) {
      deps.metrics.recordUpstreamError(cand.channel.name, err.code);
      channel.fail("retryable", undefined, performance.now() - startedAt);
      return { outcome: "FAILED", error: err };
    }
    channel.release();
    releaseBackups();
    await accounting.finishFailedRequest();
    throw err;
  }

  telemetry.observePreparedOutput(prepared.outputLimit, options.outputBound);
  const provider = prepared.resolvedProvider;
  telemetry.observeAttempt({
    provider_name: provider.name,
    provider_version: provider.version,
    ...(provider.plugin_id && { provider_plugin_id: provider.plugin_id }),
  });

  let stickyPinned = false;
  const pinStickyChannel = () => {
    if (stickyPinned || !request.stickyAffinity) return;
    stickyPinned = true;
    const failedPrimary = options.previousFailedChannelId;
    const skipStickyPin =
      (options.subsidyLossAtoms ?? 0n) > 0n ||
      (failedPrimary !== undefined &&
        failedPrimary !== cand.channel.id &&
        deps.router.peekAvailable(failedPrimary));
    if (!skipStickyPin) {
      request.state.setStickyChannel(
        request.stickyAffinity.key,
        cand.channel.id,
        stickyPinTtlMs(cand.channel.routing_policy, request.stickyAffinity.extendedCacheTtl),
      );
    }
  };
  return executeAttempt({
    request,
    resources,
    telemetry,
    accounting,
    attempt,
    candidate: cand,
    pricing: createAttemptPricing(operation, request.state, cand, candBilling),
    routing: {
      rejectedOutcome,
      releaseBackups,
      pinStickyChannel,
      channel,
      holdChannel,
      recordDialFailure,
      preDispatchError: reservation.preDispatchGatewayError,
    },
    prepared,
    pluginSignal,
    preRequestAudit,
    chars,
    authorizedImages: measurement.images,
    settle: accounting.bindSettlement(
      activeAttemptId,
      cand,
      candBilling,
      chars,
      pluginSignal,
      isConversationalOperation(operation) ? startedAt : undefined,
      options.committedSubsidy,
    ),
    startedAt,
    connectTimeoutMs: options.connectTimeoutMs,
    attemptTimeoutMs,
    baseAttemptTimeoutMs,
    streamIdleTimeoutMs: options.streamIdleTimeoutMs,
    cacheRetry: options.cacheRetry,
    unaryClientAbortGraceMs: deps.config.unaryClientAbortGraceMs ?? 600_000,
    requireExecutionEvidence,
    supplierRequiresEvidence: requiresEvidence,
    firstContentDeadlineRequired: options.firstContentDeadlineRequired,
    retryBeforeStreamOutput:
      options.hasNextAttempt &&
      allowsFallback(
        {
          requireExecutionEvidence,
          operation,
          outcome: "UNKNOWN",
          videoAdmissionRetained: resources.videoAdmissionRetained,
          retryOnAmbiguous: cand.route.retry_policy.retry_on_ambiguous,
          estimatedInputTokens: ambiguousRetryInputTokens(
            request.stickyAffinity?.estimatedInputTokens,
            request.initialChars,
          ),
          ambiguousRetryMaxInputTokens: cand.route.retry_policy.ambiguous_retry_max_input_tokens,
        },
        () => true,
      ),
    dispatch: reservation.dispatch,
    transport: gatewayModelTransport(deps),
    admitDispatch() {
      if (!deps.router.peekAvailable(cand.channel.id, entry.probe)) {
        throw new GatewayError(503, "no_route", "No healthy channel available for this model");
      }
      const unavailablePolicy = admitOutputPolicy(cand);
      if (unavailablePolicy) {
        attempt.dispose();
        return rejectOutputPolicy(unavailablePolicy);
      }
      if (!resources.interrupted(true)) return undefined;
      attempt.finishExchange();
      channel.release();
      releaseBackups();
      return accounting.finishFailedRequest().then(() => {
        throw resources.admissionError(resources.quotaLost(true));
      });
    },
    afterHeaders(status, headers) {
      const diagnostics = createResponseDiagnostics(
        deps,
        telemetry,
        prepared,
        cand.route.upstream_model,
        status,
        headers,
        providerIdHeader,
        operation,
      );
      const providerId = providerIdHeader
        ? providerReconciliationId(getHeaderValue(headers, providerIdHeader.toLowerCase()))
        : undefined;
      if (!providerId) return diagnostics;
      return {
        ...diagnostics,
        providerIdentityPersistence: accounting.rememberProviderRequestId(
          activeAttemptId,
          providerId,
        ),
      };
    },
  });
}

import { ModelError, isConversationalOperation } from "@gateway/ai/values";
import { GatewayError } from "@gateway/contracts";
import {
  estimateRequestTokens,
  prepareUpstreamRequest,
  providerReconciliationId,
  type UpstreamRequestPlan,
} from "@gateway/ai";
import {
  reserveFallbackSubsidyBudget,
  type DispatchSubsidy,
  type FallbackMarginEvaluation,
} from "./fallback-subsidy.ts";
import { executeAttempt } from "./attempt/execute.ts";
import { getHeaderValue } from "./attempt/response/http.ts";
import type { RetryAttempt } from "./attempt/host.ts";
import { openChannelOutcome } from "./channel-outcome.ts";
import type { EffectiveCustomerPrice } from "../pricing.ts";
import type { InferenceAccounting } from "./accounting.ts";
import type { InferenceRoutes } from "./candidates.ts";
import {
  allowsFallback,
  rejectedAttemptOutcome,
  supplierReconciliation,
  type AmbiguousRetryState,
} from "./failover-policy.ts";
import { createAttemptPricing, createResponseDiagnostics, gatewayModelTransport } from "./ai.ts";
import type { RouteInput, RouteOutputAdmission } from "./policy.ts";
import type { InferenceResources } from "./resources.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { InferenceRequest } from "./types.ts";
import {
  isRouteCompatibilityError,
  type DispatchReservation,
  type UpstreamPreparation,
} from "./upstream-attempt.ts";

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
    baseAttemptTimeoutMs: number;
    streamIdleTimeoutMs?: number | undefined;
    deferRateLimitCooldown?: boolean | undefined;
    firstContentDeadlineRequired?: boolean | undefined;
    firstContentDeadlineMs?: number | undefined;
    previousFailedChannelId?: string | undefined;
    isSubsidizedFallback?: boolean | undefined;
    sameChannelRetry?: boolean;
    fallbackMargin?: Extract<FallbackMarginEvaluation, { allowed: true }> | undefined;
    ambiguousRetry?: AmbiguousRetryState;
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
  const startedAt = performance.now();
  const attemptTimeoutMs = Math.min(
    options.attemptTimeoutMs,
    Math.max(1, (options.firstContentDeadlineMs ?? Infinity) - startedAt),
  );
  const attempt = resources.startAttempt(pluginSignal, attemptTimeoutMs);
  telemetry.beginAttempt(
    cand.channel.name,
    cand.route.id,
    activeAttemptId,
    attemptNumber,
    startedAt,
    reservation.timing,
  );
  telemetry.observeAttempt({ upstream_model: cand.route.upstream_model });
  const { providerIdHeader, requiresEvidence } = supplierReconciliation(cand);
  const rejectedOutcome = (notExecuted = false) => {
    const outcome = rejectedAttemptOutcome(
      notExecuted,
      requireExecutionEvidence || requiresEvidence || resources.videoAdmissionRetained,
    );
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

  const maxAmbiguousInputTokens = cand.route.retry_policy.ambiguous_retry_max_input_tokens;
  const estimatedInputTokens =
    maxAmbiguousInputTokens === undefined
      ? undefined
      : estimateRequestTokens(operation, attemptBody);
  let reservedSubsidy: DispatchSubsidy | undefined;
  let releaseRetry: (() => void) | undefined;
  const execResult = await executeAttempt({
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
    ),
    startedAt,
    connectTimeoutMs: options.connectTimeoutMs,
    attemptTimeoutMs,
    baseAttemptTimeoutMs,
    streamIdleTimeoutMs: options.streamIdleTimeoutMs,
    deferRateLimitCooldown: options.deferRateLimitCooldown,
    isFailover:
      options.previousFailedChannelId !== undefined &&
      options.previousFailedChannelId !== cand.channel.id,
    firstContentDeadlineRequired: options.firstContentDeadlineRequired,
    firstContentDeadlineMs: options.firstContentDeadlineMs,
    unaryClientAbortGraceMs: deps.config.unaryClientAbortGraceMs ?? 600_000,
    requireExecutionEvidence,
    supplierRequiresEvidence: requiresEvidence,
    retryBeforeStreamOutput:
      options.hasNextAttempt &&
      allowsFallback({
        requireExecutionEvidence,
        operation,
        outcome: "UNKNOWN",
        videoAdmissionRetained: resources.videoAdmissionRetained,
        retryOnAmbiguous: cand.route.retry_policy.retry_on_ambiguous,
        estimatedInputTokens,
        ambiguousRetryMaxInputTokens: maxAmbiguousInputTokens,
      }),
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
      if (!resources.interrupted(true) && !attempt.aborted) {
        if (!options.fallbackMargin) return undefined;
        return reserveFallbackSubsidyBudget({
          request,
          cand,
          accounting,
          evaluation: options.fallbackMargin,
          reservationId: activeAttemptId,
        }).then((subsidy) => {
          if (subsidy.allowed) {
            reservedSubsidy = subsidy;
            return undefined;
          }
          if (!attempt.aborted) {
            attempt.finishExchange();
            channel.release();
          }
          return { outcome: "FAILED" as const, error: subsidy.error };
        });
      }
      attempt.finishExchange();
      channel.release();
      releaseBackups();
      return accounting.finishFailedRequest().then(() => {
        throw resources.admissionError(resources.quotaLost(true));
      });
    },
    startDispatch() {
      if (!deps.router.peekAvailable(cand.channel.id, entry.probe)) {
        throw new GatewayError(503, "no_route", "No healthy channel available for this model");
      }
      const retry = options.ambiguousRetry?.pending;
      const limit = deps.config.maxAmbiguousRetriesPerMinute;
      if (!retry || limit === undefined) return undefined;
      const release = deps.metrics.reserveAmbiguousRetry(retry.sourceId, limit);
      if (release) {
        releaseRetry = release;
        return undefined;
      }
      options.ambiguousRetry!.capped = true;
      deps.healthCollector?.recordAttemptOutcome({
        channelId: retry.sourceId,
        model: request.model.name,
        success: false,
        ambiguousRetryBlocked: true,
      });
      attempt.finishExchange();
      channel.release();
      return { outcome: "FAILED", error: retry.error };
    },
    finishDispatch(possiblySent) {
      const subsidy = reservedSubsidy;
      reservedSubsidy = undefined;
      if (possiblySent) {
        subsidy?.commit();
        const from = options.previousFailedChannelId;
        if (from && from !== cand.channel.id && !options.sameChannelRetry) {
          deps.healthCollector?.recordAttemptOutcome({
            channelId: from,
            model: request.model.name,
            success: false,
            failoverOut: true,
          });
        }
        if (options.ambiguousRetry) delete options.ambiguousRetry.pending;
        return;
      }
      releaseRetry?.();
      releaseRetry = undefined;
      return subsidy?.release?.();
    },
    afterHeaders(status, headers) {
      const stickyKey = request.stickyAffinity?.key ?? request.stickyKey;
      if (status < 400 && stickyKey) {
        const cacheAffinity =
          cand.channel.routing_policy?.cache_affinity &&
          typeof cand.channel.routing_policy.cache_affinity === "object"
            ? (cand.channel.routing_policy.cache_affinity as Record<string, unknown>)
            : undefined;
        const stickyTtlMs = request.stickyAffinity?.extendedCacheTtl
          ? typeof cacheAffinity?.extended_cache_ttl_ms === "number" &&
            cacheAffinity.extended_cache_ttl_ms > 0
            ? cacheAffinity.extended_cache_ttl_ms
            : 59 * 60_000 + 45_000
          : typeof cacheAffinity?.cache_ttl_ms === "number" && cacheAffinity.cache_ttl_ms > 0
            ? cacheAffinity.cache_ttl_ms
            : 15 * 60_000;
        const failedPrimary = options.previousFailedChannelId;
        const skipStickyPin =
          options.isSubsidizedFallback === true ||
          (failedPrimary !== undefined &&
            failedPrimary !== cand.channel.id &&
            deps.router.peekAvailable(failedPrimary));
        if (!skipStickyPin) {
          request.state.setStickyChannel(
            stickyKey,
            cand.channel.id,
            stickyTtlMs,
            Date.now(),
            failedPrimary !== undefined && failedPrimary !== cand.channel.id,
          );
        }
      }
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
      const persistenceStarted = telemetry.routingProcessingStart;
      return accounting.rememberProviderRequestId(activeAttemptId, providerId).then(() => {
        telemetry.excludeRoutingProcessing(persistenceStarted);
        return diagnostics;
      });
    },
  });
  if (!(execResult instanceof Response)) {
    execResult.estimatedInputTokens = estimatedInputTokens;
    deps.router.checkPeerRelativeBreaker(
      cand.channel.id,
      routes.selected.map((item) => item.route.channel_id),
    );
  }
  return execResult;
}

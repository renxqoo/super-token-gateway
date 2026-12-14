import { ModelError, isConversationalOperation } from "@gateway/ai/values";
import { GatewayError } from "@gateway/contracts";
import { canonical } from "@gateway/kernel";
import {
  assertSafeFieldPath,
  estimateRequestTokens,
  MeteredRequestError,
  prepareUpstreamRequest,
  providerReconciliationId,
  type UpstreamRequestPlan,
} from "@gateway/ai";
import {
  reserveFallbackSubsidyBudget,
  type DispatchSubsidy,
  type FallbackMarginEvaluation,
} from "./fallback-subsidy.ts";
import { tokenizerReservationBound, observeBoundUsage } from "./tokenizer-binding.ts";
import { executeAttempt } from "./attempt/execute.ts";
import { getHeaderValue } from "./attempt/response/http.ts";
import type { RetryAttempt } from "./attempt/host.ts";
import { openChannelOutcome } from "./channel-outcome.ts";
import { meteredValidationForPrice, type EffectiveCustomerPrice } from "../pricing.ts";
import type { InferenceAccounting } from "./accounting.ts";
import { channelTpmLimit, type InferenceRoutes } from "./candidates.ts";
import { acquireAttemptChannel } from "./channel-admission.ts";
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
  isInputReservationCeiling,
  assertModelContextWindow,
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
  const { upstreamOptions, meterPreparedInput, measurePreparedInput } = preparation;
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
  const { providerIdHeader, providerIdPath, requiresEvidence } = supplierReconciliation(cand);
  const rejectedOutcome = (notExecuted = false) => {
    if (notExecuted) void resources.markProviderNotSent(activeAttemptId);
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
  const outboundBound = options.outputBound ?? request.outputBound;
  let reservationRevision: AbortSignal | undefined;
  let verifiedBound:
    Extract<ReturnType<typeof tokenizerReservationBound>, { tokens: number }> | undefined;
  const checkContext = (plan: UpstreamRequestPlan) => {
    const estimate = plan.inputTokenEstimate;
    assertModelContextWindow(request.model, plan, outboundBound, (input, output, window) => {
      if (estimate) {
        const customerPriceCeiling = (
          candBilling.customerSnapshot?.effective_card.ceilings ?? candBilling.price.ceilings
        ).input_tokens;
        const supplierPriceCeiling = (
          candBilling.supplierSnapshot?.effective_card.ceilings ?? cand.costPrice.ceilings
        ).input_tokens;
        const wireEstimate = preparedAttempt?.estimatedInputTokens;
        const bound = tokenizerReservationBound(deps, plan);
        if (bound && "tokens" in bound) {
          verifiedBound = bound;
          reservationRevision = deps.snapshot.pluginRevisionSignal(bound.plugin_id);
        }
        telemetry.observeAttempt({
          input_reservation: {
            ...(window !== undefined && { context_length: window }),
            context_input_tokens: input,
            context_output_tokens: output,
            visible_tokens: estimate.visibleTokens,
            ...(bound && { tokenizer_bound: bound }),
            ...(estimate.tokenizerInputTokens !== undefined && {
              tokenizer_input_tokens: estimate.tokenizerInputTokens,
            }),
            ...(estimate.providerInputTokens !== undefined && {
              provider_input_tokens: estimate.providerInputTokens,
            }),
            media_estimate_tokens: estimate.mediaEstimateTokens,
            ...(wireEstimate !== undefined && { wire_text_estimate_tokens: wireEstimate }),
            ...(customerPriceCeiling !== undefined && {
              customer_price_ceiling: customerPriceCeiling,
            }),
            ...(supplierPriceCeiling !== undefined && {
              supplier_price_ceiling: supplierPriceCeiling,
            }),
          },
        });
      }
    });
  };
  try {
    pluginSignal.throwIfAborted();
    if (resources.interrupted(true)) throw resources.admissionError(resources.quotaLost(true));
    if (preparedAttempt) {
      checkContext(preparedAttempt);
      prepared =
        "authorize" in preparedAttempt
          ? await preparedAttempt.authorize(attempt.signal())
          : preparedAttempt;
    } else {
      const canMutateClientBody = singleRoute && !isMultipartOp;
      const meteredValidation = meteredValidationForPrice(candBilling);
      const upstreamOpts = upstreamOptions(
        cand,
        attemptBody,
        canMutateClientBody,
        meteredValidation,
        options.outputBound,
      );
      prepared = await prepareUpstreamRequest({
        ...upstreamOpts,
        estimateInputTokens: isConversationalOperation(operation),
        signal: attempt.signal(),
      });
      const measured = meterPreparedInput(cand, prepared, attempt.signal());
      if (measured) await measured;
      checkContext(prepared);
      if (prepared.inputTokenEstimate)
        accounting.quote(
          cand,
          candBilling,
          { ...measurement, visibleInputTokens: prepared.inputTokenEstimate.visibleTokens },
          options.outputBound,
        );
    }
    const conditionalBody = prepared.mergedOverrides.requestRules?.some(
      (rule) =>
        Boolean(rule.body_transforms?.length) &&
        (rule.operation === undefined || rule.operation === operation) &&
        (rule.upstreamModel === undefined || rule.upstreamModel === cand.route.upstream_model),
    );
    if (conditionalBody) {
      const sentPricing = accounting.customerPrice(cand, attemptBody, outboundBound);
      if (
        canonical(sentPricing.supplierSnapshot ?? null) !==
          canonical(candBilling.supplierSnapshot ?? null) ||
        canonical([...(sentPricing.supplierTierSnapshots ?? [])]) !==
          canonical([...(candBilling.supplierTierSnapshots ?? [])])
      )
        throw new MeteredRequestError(
          "billing_ceiling",
          "Prepared request does not match the reserved supplier price",
        );
    }
    if (
      prepared.tokenCount ||
      conditionalBody ||
      outboundBound < request.outputBound ||
      deps.config.tokenizerReservationBounds?.some((b) => b.routeId === cand.route.id)
    ) {
      const quote = accounting.quote(
        cand,
        candBilling,
        measurePreparedInput(cand, attemptInput, prepared),
        outboundBound,
      );
      const held = accounting.heldLimits;
      if (
        BigInt(quote.customerAtoms) > held.customerAtoms ||
        BigInt(quote.supplierAtoms) > held.supplierAtoms
      ) {
        throw new MeteredRequestError(
          "billing_ceiling",
          "Prepared request requires more funding than was reserved",
        );
      }
    }
    const admission = deps.checkConsoleAdmission(request.billingAccount, request.key);
    if (admission) await admission;
    if (!preparedAttempt && channelTpmLimit(cand.channel) !== undefined) {
      const channelError = await acquireAttemptChannel(
        request,
        resources,
        accounting,
        cand,
        prepared,
        outboundBound,
      );
      if (channelError) {
        telemetry.observeGatewayError(channelError.code, undefined, "capacity");
        attempt.finishExchange();
        channel.release();
        return { outcome: "FAILED", error: channelError };
      }
    }
  } catch (error) {
    const err = isInputReservationCeiling(error)
      ? new MeteredRequestError("billing_ceiling", error.message)
      : error;
    if (err instanceof ModelError && /^(?:conversion_loss$|provider_)/.test(err.code)) {
      telemetry.recordAttemptFailure(err.code);
    }
    attempt.finishExchange();
    pluginSignal.throwIfAborted();
    if (err instanceof ModelError && err.code === "context_length_exceeded") {
      channel.release();
      return { outcome: "FAILED", error: err };
    }
    if (
      hasBackup &&
      (isRouteCompatibilityError(err) ||
        (err instanceof ModelError && isInputReservationCeiling(err.cause)))
    ) {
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
    pricing: createAttemptPricing(
      operation,
      request.state,
      cand,
      candBilling,
      prepared,
      telemetry,
      verifiedBound
        ? observeBoundUsage(deps, verifiedBound, cand.route.id, request.requestId)
        : undefined,
    ),
    routing: {
      persistQuarantine: deps.routeQuarantine
        ? (reason, scope, delayMs) =>
            deps.routeQuarantine!.record(
              { route: cand.route, channel: cand.channel, operation },
              reason,
              scope,
              delayMs,
              request.isStream,
            )
        : undefined,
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
      (actual) => resources.settleTokenQuota(actual, activeAttemptId),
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
    unaryClientAbortGraceMs: deps.config.unaryClientAbortGraceMs ?? 1000,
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
    markProviderSend: () => resources.markProviderSend(activeAttemptId),
    markProviderNotSent: () => resources.markProviderNotSent(activeAttemptId),
    admitDispatch() {
      if (
        !deps.router.peekAvailable(cand.channel.id, entry.probe) ||
        deps.routeQuarantine?.blocks({ route: cand.route, channel: cand.channel, operation })
      ) {
        throw new GatewayError(503, "no_route", "No healthy channel available for this model");
      }
      const unavailablePolicy = admitOutputPolicy(cand);
      if (unavailablePolicy) {
        attempt.dispose();
        return rejectOutputPolicy(unavailablePolicy);
      }
      if (!resources.interrupted(true) && !attempt.aborted) {
        reservation.detachDispatch();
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
      reservationRevision?.throwIfAborted();
      if (verifiedBound && deps.tokenizerBounds?.stopped(verifiedBound.proof_id))
        throw new GatewayError(
          503,
          "configuration_stale",
          "Tokenizer reservation bound disabled before dispatch",
        );
      if (deps.routeQuarantine && !deps.routeQuarantine.isFresh())
        throw new GatewayError(503, "configuration_stale", "Gateway configuration is stale");
      if (
        !deps.router.peekAvailable(cand.channel.id, entry.probe) ||
        deps.routeQuarantine?.blocks({ route: cand.route, channel: cand.channel, operation })
      ) {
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
      const providerId = providerIdHeader
        ? providerReconciliationId(getHeaderValue(headers, providerIdHeader.toLowerCase()))
        : undefined;
      const diagnostics = createResponseDiagnostics(
        deps,
        telemetry,
        prepared,
        cand.route.upstream_model,
        status,
        headers,
        providerIdHeader,
        operation,
        !providerId && providerIdPath
          ? {
              path: assertSafeFieldPath(providerIdPath),
              remember: (id) => {
                void accounting.rememberProviderRequestId(activeAttemptId, id);
              },
            }
          : undefined,
      );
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

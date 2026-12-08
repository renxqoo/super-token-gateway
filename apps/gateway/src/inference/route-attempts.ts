import { GatewayError, UpstreamPreDispatchError } from "@gateway/contracts";
import { type ReservationMeasurement } from "@gateway/kernel";
import { DEFAULT_MIN_CLAMPED_OUTPUT_TOKENS } from "../config.ts";
import {
  MeteredRequestError,
  type MeteredValidationOptions,
  type UpstreamRequestPlan,
  type UpstreamSemanticErrorKind,
} from "@gateway/ai";
import type { AttemptOutcome } from "./attempt/host.ts";
import type { EffectiveCustomerPrice } from "../pricing.ts";
import { fastUuid, type HydratedCandidate } from "../proxy-state.ts";
import type { InferenceRequest } from "./types.ts";
import { createRouteAttemptQuoter, routeOutputReservation } from "./output-clamping.ts";
import { createRouteInput, createRouteOutputAdmission } from "./policy.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { InferenceResources } from "./resources.ts";
import { mapHoldError, type InferenceAccounting } from "./accounting.ts";
import { channelTpmLimit, selectInferenceRoutes } from "./candidates.ts";
import { createUpstreamPreparation, createDispatchReservation } from "./upstream-attempt.ts";
import { dispatchInferenceAttempt } from "./dispatch.ts";
import { attemptLimit } from "./failover-policy.ts";
import {
  canContinueFallbackAfterAttempt,
  customerBudgetRejections,
  decorateGatewayResponse,
  isFallbackError,
  recordAmbiguousRetryBlocked,
  recordChannelSaturated,
  recordSupplierFundingFailure,
  planAttemptWindow,
  resolveAttemptBudgetTimeout,
  resolveEffectivePricingMeta,
  resolveInPlaceCacheRetryConfig,
  runInPlaceCacheRetry,
  toGatewayPrepError,
} from "./failover-guards.ts";
import {
  checkMarginGuard,
  commitSubsidyBudget,
  findViolatedAmbiguousCostCeiling,
  refundSubsidyBudgetOnNotExecuted,
  type AmbiguousRetryCostCeiling,
  type CommittedSubsidyBudget,
} from "./margin-guard.ts";
import { findReplayResponse, replayResponse, type RequestIdentity } from "./request-identity.ts";

type AttemptSwitch = { attemptId: string; outcome: AttemptOutcome };

export type ModelRetry = {
  error: GatewayError;
  previous: AttemptSwitch | null;
  semanticFallback?: UpstreamSemanticErrorKind | undefined;
};

export async function routeInference(
  request: InferenceRequest,
  resources: InferenceResources,
  telemetry: InferenceTelemetry,
  accounting: InferenceAccounting,
  {
    idempotency,
    hasFallback = false,
    previous = null,
  }: {
    idempotency: RequestIdentity | null;
    hasFallback?: boolean;
    previous?: AttemptSwitch | null;
  },
): Promise<Response | ModelRetry> {
  const { c, deps, operation, firstByteDeadlineMs, routing } = request;
  const { failover } = routing;
  let pendingSwitchFrom: AttemptSwitch | null = previous;
  let routes;
  try {
    routes = selectInferenceRoutes(request, accounting);
  } catch (error) {
    if (hasFallback && isFallbackError(error)) return { error, previous: pendingSwitchFrom };
    throw error;
  }
  telemetry.adaptiveFeedback = routes.adaptive?.feedback;
  const {
    selected,
    singleProviderAttempt,
    ensureProbeFor,
    releaseProbeFor,
    releaseUnusedProbes,
    releaseAllPendingProbes,
  } = routes;
  const reservation = createDispatchReservation(request, resources, telemetry);
  const { reserveDispatch, releaseDispatch, preDispatchGatewayError } = reservation;
  const preparation = createUpstreamPreparation(request);
  const { prepareForReservation } = preparation;
  const output = createRouteOutputAdmission(request, resources, telemetry, accounting);
  const { admitOutputPolicy, rejectOutputPolicy } = output;
  const prepareInput = createRouteInput(request, resources, telemetry);
  const minClampedOutputTokens =
    deps.config.minClampedOutputTokens ?? DEFAULT_MIN_CLAMPED_OUTPUT_TOKENS;
  const { buildClamper, quoteAttempt } = createRouteAttemptQuoter(
    operation,
    accounting,
    failover,
    minClampedOutputTokens,
  );
  let activePluginSignal: AbortSignal | undefined;
  let activeCommittedSubsidy: CommittedSubsidyBudget | null = null;
  const prepareRouteInput = (candidate: HydratedCandidate) => {
    const signal = deps.snapshot.pluginSignal(candidate.route, candidate.channel);
    activePluginSignal = signal;
    return prepareInput(candidate, signal);
  };
  try {
    const input = prepareRouteInput(selected[0]!.route);
    const firstInput = input instanceof Promise ? await input : input;
    if (firstInput instanceof Response) {
      if (pendingSwitchFrom) await accounting.finishFailedRequest();
      return firstInput;
    }

    let holdAcquired = false;
    let activeAttemptId = "";
    let activeOutputBound: number | undefined;
    let maxAttempts: number | undefined;
    let attemptsMade = 0;
    let lastError: GatewayError | undefined;
    let quotaRejection: GatewayError | undefined;
    let permitsModelRetry = hasFallback;
    let semanticFallback: UpstreamSemanticErrorKind | undefined;
    let lastFailedChannelId: string | undefined;
    let inPlaceRetried = false;
    const ambiguousRetryCeilings: AmbiguousRetryCostCeiling[] = [];

    for (
      let cursor = 0;
      cursor < selected.length && (maxAttempts === undefined || attemptsMade < maxAttempts);
      cursor++
    ) {
      if (cursor > 0) releaseDispatch();
      const entry = selected[cursor]!;
      const cand = entry.route;
      if (!ensureProbeFor(cursor)) {
        releaseProbeFor(cand.channel.id);
        if (
          holdAcquired &&
          attemptsMade === 0 &&
          (!lastError || lastError.code === "upstream_failed")
        ) {
          lastError = new GatewayError(
            503,
            "no_route",
            "No healthy channel available for this model",
          );
        }
        continue;
      }
      if (firstByteDeadlineMs !== null && performance.now() >= firstByteDeadlineMs) {
        releaseUnusedProbes(cursor);
        if (!holdAcquired) {
          throw new GatewayError(
            504,
            "upstream_timeout",
            "Request exceeded first-byte timeout budget",
          );
        }
        if (attemptsMade === 0) {
          lastError = new GatewayError(
            504,
            "upstream_timeout",
            "Request exceeded first-byte timeout budget",
          );
        }
        break;
      }
      if (holdAcquired) {
        telemetry.setChannel(cand.channel.name, cand.channel.id);
        accounting.setDispatched(false);
      }
      const attemptInput = cursor === 0 ? firstInput : await prepareRouteInput(cand);
      if (attemptInput instanceof Response) {
        releaseAllPendingProbes();
        if (holdAcquired || pendingSwitchFrom) await accounting.finishFailedRequest();
        return attemptInput;
      }
      const unavailablePolicy = admitOutputPolicy(cand);
      if (unavailablePolicy) {
        if (!holdAcquired && idempotency && !pendingSwitchFrom) {
          const prior = await findReplayResponse(request, telemetry, idempotency);
          if (prior) return prior;
        }
        return await rejectOutputPolicy(unavailablePolicy);
      }
      const { body: attemptBody, measurement: inputMeasurement, pluginSignal } = attemptInput;
      pluginSignal.throwIfAborted();

      let routeOutput: ReturnType<typeof routeOutputReservation>;
      let candBilling: EffectiveCustomerPrice;
      let preparedAttempt: UpstreamRequestPlan | null;
      let effectiveCustomerPrice: typeof cand.billingPrice;
      let effectiveSupplierPrice: typeof cand.costPrice;
      let meteredValidation: MeteredValidationOptions | undefined;
      let quoteMeasurement: ReservationMeasurement;
      let attemptQuote: ReturnType<typeof quoteAttempt>;
      let canClamp: boolean;
      try {
        routeOutput = routeOutputReservation(request, cand, attemptBody, activeOutputBound);
        canClamp = minClampedOutputTokens > 0 && routeOutput.enforcesBound;
        candBilling = accounting.customerPrice(cand, attemptBody);
        ({ effectiveCustomerPrice, effectiveSupplierPrice, meteredValidation } =
          resolveEffectivePricingMeta(request, cand, candBilling));
        preparedAttempt = prepareForReservation(
          cand,
          attemptBody,
          effectiveCustomerPrice,
          effectiveSupplierPrice,
          !holdAcquired &&
            selected.length === 1 &&
            !hasFallback &&
            !request.isMultipartOp &&
            !canClamp,
          meteredValidation,
          routeOutput.bound,
        );
        quoteMeasurement = {
          ...inputMeasurement,
          estimatedInputTokens: preparedAttempt?.estimatedInputTokens,
        };
        attemptQuote = quoteAttempt(cand, attemptBody, candBilling, quoteMeasurement, routeOutput);
      } catch (err) {
        lastError =
          err instanceof MeteredRequestError
            ? err
            : toGatewayPrepError(err, holdAcquired ? "Fallback quote error" : "Quote error");
        releaseProbeFor(cand.channel.id);
        continue;
      }

      const { quote, bound } = attemptQuote;
      const violatedCeiling = findViolatedAmbiguousCostCeiling(
        request,
        ambiguousRetryCeilings,
        BigInt(quote.supplierAtoms),
        effectiveSupplierPrice.currency,
      );
      if (violatedCeiling) {
        releaseProbeFor(cand.channel.id);
        recordAmbiguousRetryBlocked(request, violatedCeiling.channelId);
        continue;
      }
      pluginSignal.throwIfAborted();
      if (resources.interrupted()) {
        throw resources.admissionError(resources.quotaLost());
      }
      try {
        if (holdAcquired || !idempotency || pendingSwitchFrom) {
          const pending = reserveDispatch(cand, preparedAttempt, pluginSignal);
          if (pending) await pending;
        }
      } catch (error) {
        releaseDispatch();
        pluginSignal.throwIfAborted();
        if (!(error instanceof UpstreamPreDispatchError)) throw error;
        lastFailedChannelId = cand.channel.id;
        lastError = preDispatchGatewayError(error);
        releaseProbeFor(cand.channel.id);
        continue;
      }
      if (!ensureProbeFor(cursor)) {
        releaseDispatch();
        releaseProbeFor(cand.channel.id);
        continue;
      }
      if (resources.interrupted()) {
        throw resources.admissionError(resources.quotaLost());
      }

      const marginEval = checkMarginGuard({
        request,
        accounting,
        cand,
        candBilling,
        switchMeasurement: quoteMeasurement,
        quote,
        bound,
      });
      if (!marginEval.allowed) {
        releaseDispatch();
        releaseProbeFor(cand.channel.id);
        lastError = marginEval.error;
        continue;
      }

      const attemptId = fastUuid();
      const clampToBudget = buildClamper(
        cand,
        attemptBody,
        candBilling,
        quoteMeasurement,
        { ...routeOutput, bound },
        BigInt(quote.supplierAtoms),
      );
      const window = planAttemptWindow(request, cand, hasFallback);
      const holdRes = pendingSwitchFrom
        ? await accounting.switchSupplier(
            pendingSwitchFrom,
            attemptId,
            quote,
            window.executionDeadlineMs,
            clampToBudget,
          )
        : await accounting.acquire(
            attemptId,
            quote,
            idempotency,
            window.executionDeadlineMs,
            clampToBudget,
          );
      if (!holdRes.ok) {
        const lackedSupplierFunding =
          holdRes.code === "supplier_unavailable" ||
          holdRes.code === "supplier_insufficient_balance";
        if (lackedSupplierFunding) {
          lastFailedChannelId = cand.channel.id;
          recordSupplierFundingFailure(
            request,
            telemetry,
            reservation,
            cand,
            holdRes.code,
            attemptId,
          );
        }
        releaseDispatch();
        releaseProbeFor(cand.channel.id);
        const rejection = mapHoldError(holdRes.code, holdRes.message);
        if (
          lackedSupplierFunding ||
          (!singleProviderAttempt &&
            (customerBudgetRejections.has(holdRes.code) ||
              (holdAcquired && holdRes.code === "wallet_frozen")))
        ) {
          if (!lackedSupplierFunding || !holdAcquired) {
            lastError = rejection;
          }
          continue;
        }
        releaseUnusedProbes(cursor + 1);
        if (holdAcquired) await accounting.finishFailedRequest();
        throw rejection;
      }
      if ("replayed" in holdRes && holdRes.replayed) {
        releaseUnusedProbes(cursor);
        return replayResponse(request, telemetry, holdRes.request_id, holdRes.existing_state);
      }

      const resolvedOutputBound = Math.min(bound, holdRes.effective_output_bound ?? bound);
      if (resolvedOutputBound < routeOutput.bound) {
        try {
          preparedAttempt = prepareForReservation(
            cand,
            attemptBody,
            effectiveCustomerPrice,
            effectiveSupplierPrice,
            false,
            meteredValidation,
            resolvedOutputBound,
            true,
          );
        } catch (err) {
          releaseDispatch();
          releaseProbeFor(cand.channel.id);
          lastError = toGatewayPrepError(
            err,
            holdAcquired
              ? "Clamped fallback preparation failed"
              : "Clamped request preparation failed",
          );
          activeAttemptId = attemptId;
          pendingSwitchFrom = { attemptId, outcome: "FAILED" };
          continue;
        }
        deps.metrics.reservationOutputClampsTotal++;
      }

      if (pendingSwitchFrom) telemetry.failover();
      if (!holdAcquired) {
        holdAcquired = true;
        maxAttempts = singleProviderAttempt
          ? 1
          : attemptLimit(failover, cand.route.retry_policy, selected.length - cursor);
        telemetry.setChannel(cand.channel.name, cand.channel.id);
        accounting.setDispatched(false);
      }
      activeOutputBound = resolvedOutputBound;
      activeAttemptId = attemptId;
      pendingSwitchFrom = null;

      if (!deps.router.peekAvailable(cand.channel.id, entry.probe)) {
        releaseDispatch();
        releaseProbeFor(cand.channel.id);
        pendingSwitchFrom = { attemptId: activeAttemptId, outcome: "FAILED" };
        if (attemptsMade === 0 && (!lastError || lastError.code === "upstream_failed")) {
          lastError = new GatewayError(
            503,
            "no_route",
            "No healthy channel available for this model",
          );
        }
        continue;
      }
      if (firstByteDeadlineMs !== null && performance.now() >= firstByteDeadlineMs) {
        releaseUnusedProbes(cursor);
        if (attemptsMade === 0) {
          lastError = new GatewayError(
            504,
            "upstream_timeout",
            "Request exceeded first-byte timeout budget",
          );
        }
        break;
      }

      resources.resetChannelPermit();
      const chTpmLimit = channelTpmLimit(cand.channel);
      const chEstimatedTokens =
        chTpmLimit !== undefined
          ? Math.max(
              1,
              Math.ceil((request.initialChars ?? 200) / 4) + Math.min(resolvedOutputBound, 4096),
            )
          : 1;
      const chLimit = await deps.cluster.acquireRateLimit(
        `channel:${cand.channel.id}`,
        {
          rpm: cand.channel.rpm,
          tpm: chTpmLimit ?? Number.MAX_SAFE_INTEGER,
          concurrency: cand.channel.concurrency,
        },
        chEstimatedTokens,
        deps.config.holdTtlMs,
        resources.revokeChannelPermit,
      );
      if (!chLimit.ok) {
        if (chLimit.reason === "unavailable") {
          await accounting.finishFailedRequest();
          throw new GatewayError(
            503,
            "rate_limit_unavailable",
            "Shared channel quota is unavailable",
          );
        }
        lastError = recordChannelSaturated(request, telemetry, reservation, cand, activeAttemptId);
        lastFailedChannelId = cand.channel.id;
        releaseProbeFor(cand.channel.id);
        pendingSwitchFrom = { attemptId: activeAttemptId, outcome: "FAILED" };
        continue;
      }
      if (chLimit.release) resources.setChannelLimit(chLimit.release);

      const attemptTimeoutMs = resolveAttemptBudgetTimeout({
        request,
        routes,
        window,
        cursor,
        attemptsMade,
        maxAttempts: maxAttempts!,
      });
      if (attemptTimeoutMs <= 0) {
        resources.clearChannelLimit();
        releaseUnusedProbes(cursor);
        if (attemptsMade === 0) {
          lastError = new GatewayError(
            504,
            "upstream_timeout",
            "Request exceeded first-byte timeout budget",
          );
        }
        break;
      }

      const budgetCommit = await commitSubsidyBudget({
        request,
        cand,
        evaluation: marginEval,
      });
      if (!budgetCommit.allowed) {
        resources.clearChannelLimit();
        releaseDispatch();
        releaseProbeFor(cand.channel.id);
        pendingSwitchFrom = { attemptId: activeAttemptId, outcome: "FAILED" };
        lastError = budgetCommit.error;
        continue;
      }
      activeCommittedSubsidy = budgetCommit.committed;

      const { timeouts } = window;
      const baseAttemptTimeoutMs = timeouts.attemptTimeoutMs;
      const cacheRetry = resolveInPlaceCacheRetryConfig(
        cand,
        request,
        routes,
        inPlaceRetried,
        entry.probe !== undefined,
      );
      attemptsMade++;
      let result = await dispatchInferenceAttempt(
        request,
        resources,
        telemetry,
        accounting,
        routes,
        reservation,
        preparation,
        output,
        {
          cursor,
          attemptId: activeAttemptId,
          attemptNumber: telemetry.nextAttemptNumber(),
          hasModelFallback: hasFallback,
          hasNextAttempt: attemptsMade < maxAttempts! && cursor + 1 < selected.length,
          connectTimeoutMs: timeouts.connectTimeoutMs,
          firstContentDeadlineRequired: timeouts.firstContentDeadlineRequired,
          attemptTimeoutMs,
          baseAttemptTimeoutMs,
          streamIdleTimeoutMs: timeouts.streamIdleTimeoutMs,
          cacheRetry: cacheRetry.eligible ? "initial" : undefined,
          previousFailedChannelId: lastFailedChannelId,
          subsidyLossAtoms: budgetCommit.committed.estimatedLossAtoms,
          committedSubsidy: budgetCommit.committed,
          preparedAttempt,
          attemptInput,
          candBilling,
          outputBound: activeOutputBound,
        },
      );
      if (!(result instanceof Response) && result.deferredRateLimitCooldown) {
        const retryOutcome = await runInPlaceCacheRetry({
          request,
          resources,
          telemetry,
          accounting,
          routes,
          reservation,
          preparation,
          output,
          cand,
          cursor,
          activeAttemptId,
          attemptsMade,
          maxAttempts: maxAttempts!,
          hasFallback,
          timeouts,
          attemptTimeoutMs,
          window,
          lastFailedChannelId,
          subsidyLossAtoms: budgetCommit.committed.estimatedLossAtoms,
          committedSubsidy: budgetCommit.committed,
          preparedAttempt,
          attemptInput,
          candBilling,
          activeOutputBound,
          maxWaitMs: cacheRetry.maxWaitMs,
          initialResult: result,
        });
        if (retryOutcome.retried) inPlaceRetried = true;
        activeAttemptId = retryOutcome.attemptId;
        result = retryOutcome.result;
      }
      if (result instanceof Response) {
        activeCommittedSubsidy = null;
        const didFailover =
          telemetry.didFailover ||
          request.routedFromFallback === true ||
          (lastFailedChannelId !== undefined && lastFailedChannelId !== cand.channel.id);
        return decorateGatewayResponse(result, routeOutput.nominal, activeOutputBound, didFailover);
      }
      if (result.outcome === "FAILED" && activeCommittedSubsidy) {
        await refundSubsidyBudgetOnNotExecuted(request, activeCommittedSubsidy);
      }
      activeCommittedSubsidy = null;
      if (c.req.raw.signal.aborted) {
        permitsModelRetry = false;
        lastError = new GatewayError(499, "client_aborted", "Client disconnected");
        break;
      }
      lastError = result.error;
      if (result.semanticFallback) {
        semanticFallback = result.semanticFallback;
        permitsModelRetry = true;
        pendingSwitchFrom = { attemptId: activeAttemptId, outcome: result.outcome };
        break;
      }
      if (result.failureKind === "upstream_quota_depleted") quotaRejection = result.error;
      lastFailedChannelId = cand.channel.id;
      const fallbackAllowed = canContinueFallbackAfterAttempt({
        request,
        resources,
        cand,
        result,
      });
      if (!fallbackAllowed) {
        permitsModelRetry = false;
        break;
      }
      const configuredCost = cand.route.retry_policy.ambiguous_retry_max_cost_atoms;
      if (result.outcome === "UNKNOWN" && configuredCost !== undefined) {
        ambiguousRetryCeilings.push({
          limit: BigInt(configuredCost),
          currency: effectiveSupplierPrice.currency,
          channelId: cand.channel.id,
        });
      }
      pendingSwitchFrom = { attemptId: activeAttemptId, outcome: result.outcome };
    }

    if (!holdAcquired) {
      if (idempotency && !pendingSwitchFrom) {
        const prior = await findReplayResponse(request, telemetry, idempotency);
        if (prior) return prior;
      }
      const error = lastError ?? new GatewayError(503, "no_route", "No funded route available");
      if (hasFallback && isFallbackError(error)) return { error, previous: pendingSwitchFrom };
      throw error;
    }
    const error =
      lastError ?? new GatewayError(502, "upstream_failed", "All upstream channels failed");
    if (
      permitsModelRetry &&
      pendingSwitchFrom?.outcome === "FAILED" &&
      !accounting.unknownAttempt &&
      (semanticFallback !== undefined || isFallbackError(error) || error === quotaRejection)
    ) {
      accounting.setDispatched(false);
      return {
        error,
        previous: pendingSwitchFrom,
        ...(semanticFallback ? { semanticFallback } : {}),
      };
    }
    await accounting.finishFailedRequest();
    throw error;
  } catch (error) {
    releaseAllPendingProbes();
    if (
      activeCommittedSubsidy &&
      !accounting.isSettled &&
      !resources.streamOwnsRequest &&
      !accounting.hasUnconfirmedDispatch
    ) {
      await refundSubsidyBudgetOnNotExecuted(request, activeCommittedSubsidy);
    }
    activeCommittedSubsidy = null;
    const failure = activePluginSignal?.aborted ? activePluginSignal.reason : error;
    if (!resources.streamOwnsRequest) await accounting.rejectOutstandingHold();
    throw failure;
  } finally {
    releaseDispatch();
    releaseAllPendingProbes();
  }
}

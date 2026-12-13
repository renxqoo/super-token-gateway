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
import type { FallbackMarginEvaluation } from "./fallback-subsidy.ts";
import type { InferenceRequest } from "./types.ts";
import { createRouteAttemptQuoter } from "./output-clamping.ts";
import { createRouteInput, createRouteOutputAdmission, type RouteInput } from "./policy.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { InferenceResources } from "./resources.ts";
import { mapHoldError, type InferenceAccounting } from "./accounting.ts";
import { selectInferenceRoutes } from "./candidates.ts";
import { acquireAttemptChannel } from "./channel-admission.ts";
import { createUpstreamPreparation, createDispatchReservation } from "./upstream-attempt.ts";
import { dispatchInferenceAttempt } from "./dispatch.ts";
import { attemptLimit, type AmbiguousRetryState } from "./failover-policy.ts";
import {
  canContinueFallbackAfterAttempt,
  customerBudgetRejections,
  createFallbackMarginEvaluator,
  exceedsAmbiguousFallbackCost,
  reportClampedOutput,
  isFallbackError,
  recordSupplierFundingFailure,
  resolveAttemptBudgetTimeout,
  resolveEffectivePricingMeta,
  resolveInPlaceCacheRetryConfig,
  restrictAmbiguousFallbackCost,
  runInPlaceCacheRetry,
  settleDeferredRateLimitCooldown,
  toGatewayPrepError,
} from "./failover-guards.ts";
import { findReplayResponse, replayResponse, type RequestIdentity } from "./request-identity.ts";

type AttemptSwitch = { attemptId: string; outcome: AttemptOutcome };

export type ModelRetry = {
  error: GatewayError;
  previous: AttemptSwitch | null;
  firstContentDeadlineMs: number | null;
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
    firstContentDeadlineMs = request.firstByteDeadlineMs,
  }: {
    idempotency: RequestIdentity | null;
    hasFallback?: boolean;
    previous?: AttemptSwitch | null;
    firstContentDeadlineMs?: number | null;
  },
): Promise<Response | ModelRetry> {
  const { c, deps, routing } = request;
  const { failover } = routing;
  let pendingPrevious: AttemptSwitch | null = previous;
  let routes: ReturnType<typeof selectInferenceRoutes>;
  try {
    routes = selectInferenceRoutes(request, accounting);
  } catch (error) {
    if (hasFallback && isFallbackError(error))
      return { error, previous: pendingPrevious, firstContentDeadlineMs };
    throw error;
  }
  telemetry.adaptiveFeedback = routes.adaptive?.feedback;
  const {
    selected,
    singleProviderAttempt,
    bypassedPreferredRoute,
    ensureProbeFor,
    releaseProbeFor,
    releaseUnusedProbes,
    releaseAllPendingProbes,
  } = routes;
  const reservation = createDispatchReservation(request, resources, telemetry);
  const { reserveDispatch, releaseDispatch, preDispatchGatewayError } = reservation;
  const preparation = createUpstreamPreparation(request);
  const { prepareForReservation, measurePreparedInput, meterPreparedInput } = preparation;
  const output = createRouteOutputAdmission(request, resources, telemetry, accounting);
  const { admitOutputPolicy, rejectOutputPolicy } = output;
  const prepareInput = createRouteInput(request, resources, telemetry);
  const { outputFor, quoteAttempt, reserveAttempt } = createRouteAttemptQuoter(
    request,
    accounting,
    deps.config.minClampedOutputTokens ?? DEFAULT_MIN_CLAMPED_OUTPUT_TOKENS,
    telemetry,
  );
  const evaluateMarginForQuote = createFallbackMarginEvaluator(request, accounting);
  const assertReservationActive = () => {
    if (resources.interrupted()) throw resources.admissionError(resources.quotaLost());
    if (firstContentDeadlineMs !== null && performance.now() >= firstContentDeadlineMs)
      throw new GatewayError(504, "upstream_timeout", "Request exceeded first-byte timeout budget");
  };
  let activePluginSignal: AbortSignal | undefined;
  const prepareRouteInput = (candidate: HydratedCandidate) => {
    const signal = deps.snapshot.pluginSignal(candidate.route, candidate.channel);
    activePluginSignal = signal;
    return prepareInput(candidate, signal);
  };
  try {
    const input = prepareRouteInput(selected[0]!.route);
    const firstInput = input instanceof Promise ? await input : input;
    if (firstInput instanceof Response) {
      if (pendingPrevious) await accounting.finishFailedRequest();
      return firstInput;
    }
    let firstReservation:
      | {
          index: number;
          attemptId: string;
          input: RouteInput;
          prepared: UpstreamRequestPlan | null;
          customer: EffectiveCustomerPrice;
          outputBound: number;
          customerBound: number | undefined;
          output: ReturnType<typeof outputFor>;
          margin: Extract<FallbackMarginEvaluation, { allowed: true }> | null;
          previousFailedChannelId: string | undefined;
        }
      | undefined;
    let lastHoldErr: GatewayError | null = null;
    let semanticFallback: UpstreamSemanticErrorKind | undefined;
    let loop1FailedChannelId: string | undefined;
    let loop1ChannelFailed = false;
    for (let idx = 0; idx < selected.length; idx++) {
      const entry = selected[idx]!;
      const cand = entry.route;
      if (!ensureProbeFor(idx)) {
        loop1ChannelFailed = true;
        releaseProbeFor(cand.channel.id);
        continue;
      }
      if (firstContentDeadlineMs !== null && performance.now() >= firstContentDeadlineMs) {
        releaseUnusedProbes(idx);
        throw new GatewayError(
          504,
          "upstream_timeout",
          "Request exceeded first-byte timeout budget",
        );
      }
      const preparedInput = idx === 0 ? firstInput : await prepareRouteInput(cand);
      if (preparedInput instanceof Response) {
        if (pendingPrevious) await accounting.finishFailedRequest();
        return preparedInput;
      }
      const unavailablePolicy = admitOutputPolicy(cand);
      if (unavailablePolicy) {
        if (idempotency && !pendingPrevious) {
          const prior = await findReplayResponse(request, telemetry, idempotency);
          if (prior) return prior;
        }
        return await rejectOutputPolicy(unavailablePolicy);
      }
      let customer: EffectiveCustomerPrice;
      let prepared: UpstreamRequestPlan | null;
      let attemptQuote: ReturnType<typeof quoteAttempt>;
      let effectiveCustomerPrice: typeof cand.billingPrice;
      let effectiveSupplierPrice: typeof cand.costPrice;
      let meteredValidation: MeteredValidationOptions | undefined;
      let quoteMeasurement: ReservationMeasurement;
      let routeOutput: ReturnType<typeof outputFor>;
      let canClamp: boolean;
      try {
        routeOutput = outputFor(cand, preparedInput.body);
        canClamp = routeOutput.canClamp;
        customer = accounting.customerPrice(cand, preparedInput.body, routeOutput.bound);
        ({ effectiveCustomerPrice, effectiveSupplierPrice, meteredValidation } =
          resolveEffectivePricingMeta(request, cand, customer));
        prepared = prepareForReservation(
          cand,
          preparedInput.body,
          effectiveCustomerPrice,
          effectiveSupplierPrice,
          selected.length === 1 && !hasFallback && !request.isMultipartOp && !canClamp,
          meteredValidation,
          routeOutput.bound,
        );
        const metered = meterPreparedInput(cand, prepared, preparedInput.pluginSignal);
        if (metered) await metered;
        quoteMeasurement = measurePreparedInput(cand, preparedInput, prepared);
        attemptQuote = quoteAttempt(cand, customer, quoteMeasurement, routeOutput, prepared);
      } catch (err) {
        lastHoldErr = toGatewayPrepError(err, "Quote error");
        releaseProbeFor(cand.channel.id);
        continue;
      }
      preparedInput.pluginSignal.throwIfAborted();
      if (resources.interrupted()) throw resources.admissionError(resources.quotaLost());
      try {
        if (!idempotency || pendingPrevious) {
          const pending = reserveDispatch(cand, prepared, preparedInput.pluginSignal);
          if (pending) await pending;
        }
      } catch (error) {
        releaseDispatch();
        preparedInput.pluginSignal.throwIfAborted();
        if (!(error instanceof UpstreamPreDispatchError)) throw error;
        loop1ChannelFailed = true;
        loop1FailedChannelId = cand.channel.id;
        lastHoldErr = preDispatchGatewayError(error);
        releaseProbeFor(cand.channel.id);
        continue;
      }
      if (!ensureProbeFor(idx)) {
        loop1ChannelFailed = true;
        releaseDispatch();
        releaseProbeFor(cand.channel.id);
        continue;
      }
      if (resources.interrupted()) throw resources.admissionError(resources.quotaLost());
      const attemptId = fastUuid();
      const { quote, bound } = attemptQuote;
      const evaluateMargin =
        bypassedPreferredRoute || loop1ChannelFailed || pendingPrevious !== null;
      let loop1MarginEval =
        evaluateMargin && !canClamp ? evaluateMarginForQuote(quote, quoteMeasurement, bound) : null;
      if (loop1MarginEval && !loop1MarginEval.allowed) {
        releaseDispatch();
        releaseProbeFor(cand.channel.id);
        lastHoldErr = loop1MarginEval.error;
        continue;
      }
      const holdRes = await reserveAttempt({
        attemptId,
        quote,
        initialReasons: attemptQuote.initialReasons,
        measurement: quoteMeasurement,
        output: { ...routeOutput, bound },
        previous: pendingPrevious,
        idempotency,
        beforeRetry: assertReservationActive,
      });
      if (!holdRes.ok) assertReservationActive();
      if (holdRes.ok) {
        if ("replayed" in holdRes && holdRes.replayed) {
          releaseUnusedProbes(idx);
          return replayResponse(request, telemetry, holdRes.request_id, holdRes.existing_state);
        }
        const resolvedOutputBound = Math.min(bound, holdRes.effective_output_bound ?? bound);
        if (evaluateMargin && canClamp) {
          loop1MarginEval = evaluateMarginForQuote(
            quote,
            quoteMeasurement,
            resolvedOutputBound,
            bound,
          );
          if (!loop1MarginEval.allowed) {
            releaseDispatch();
            releaseProbeFor(cand.channel.id);
            lastHoldErr = loop1MarginEval.error;
            pendingPrevious = { attemptId, outcome: "FAILED" };
            continue;
          }
        }
        if (resolvedOutputBound < routeOutput.bound) {
          try {
            prepared = prepareForReservation(
              cand,
              preparedInput.body,
              effectiveCustomerPrice,
              effectiveSupplierPrice,
              false,
              meteredValidation,
              resolvedOutputBound,
              true,
            );
            const metered = meterPreparedInput(cand, prepared, preparedInput.pluginSignal);
            if (metered) await metered;
          } catch (err) {
            releaseDispatch();
            releaseProbeFor(cand.channel.id);
            lastHoldErr = toGatewayPrepError(err, "Clamped request preparation failed");
            pendingPrevious = { attemptId, outcome: "FAILED" };
            continue;
          }
          deps.metrics.reservationOutputClampsTotal++;
        }
        firstReservation = {
          index: idx,
          attemptId,
          input: preparedInput,
          prepared,
          customer,
          outputBound: resolvedOutputBound,
          customerBound: holdRes.customerBound,
          output: routeOutput,
          margin: loop1MarginEval,
          previousFailedChannelId: loop1FailedChannelId,
        };
        if (pendingPrevious) telemetry.failover();
        break;
      }
      const lackedSupplierFunding =
        holdRes.code === "supplier_unavailable" || holdRes.code === "supplier_insufficient_balance";
      if (lackedSupplierFunding) {
        loop1ChannelFailed = true;
        loop1FailedChannelId = cand.channel.id;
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
        (!singleProviderAttempt && customerBudgetRejections.has(holdRes.code))
      ) {
        lastHoldErr = rejection;
        continue;
      }
      releaseUnusedProbes(idx + 1);
      throw rejection;
    }
    if (!firstReservation) {
      if (idempotency && !pendingPrevious) {
        const prior = await findReplayResponse(request, telemetry, idempotency);
        if (prior) return prior;
      }
      const error = lastHoldErr ?? new GatewayError(503, "no_route", "No funded route available");
      const semanticFallback =
        error.code === "context_length_exceeded" && request.hasContextWindowFallback
          ? "context_window_exceeded"
          : undefined;
      if (semanticFallback || (hasFallback && isFallbackError(error)))
        return { error, previous: pendingPrevious, firstContentDeadlineMs, semanticFallback };
      if (pendingPrevious) await accounting.finishFailedRequest();
      throw error;
    }
    const activeIndex = firstReservation.index;
    let activeAttemptId = firstReservation.attemptId;
    let { outputBound: activeOutputBound, customerBound } = firstReservation;
    const maxAttempts = singleProviderAttempt
      ? 1
      : attemptLimit(
          failover,
          selected[activeIndex]!.route.route.retry_policy,
          selected.length - activeIndex,
        );
    let attemptsMade = 0;
    let lastError: GatewayError | undefined;
    let pendingSwitchFrom: AttemptSwitch | null = null;
    const ambiguousRetry: AmbiguousRetryState = { capped: false };
    let permitsModelRetry = hasFallback;
    let ambiguousCostLimits: Map<string, bigint> | undefined;
    let lastFailedChannelId: string | undefined = firstReservation.previousFailedChannelId;
    let inPlaceRetried = false;
    for (
      let cursor = activeIndex;
      cursor < selected.length && attemptsMade < maxAttempts;
      cursor++
    ) {
      if (cursor !== activeIndex) releaseDispatch();
      const entry = selected[cursor]!;
      const cand = entry.route;
      if (!ensureProbeFor(cursor)) {
        releaseProbeFor(cand.channel.id);
        if (cursor === activeIndex && !pendingSwitchFrom) {
          pendingSwitchFrom = { attemptId: activeAttemptId, outcome: "FAILED" };
        }
        if (attemptsMade === 0 && (!lastError || lastError.code === "upstream_failed")) {
          lastError = new GatewayError(
            503,
            "no_route",
            "No healthy channel available for this model",
          );
        }
        continue;
      }
      if (firstContentDeadlineMs !== null && performance.now() >= firstContentDeadlineMs) {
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
      const firstAttempt = cursor === activeIndex ? firstReservation : undefined;
      let fallbackMargin = firstAttempt?.margin;
      telemetry.setChannel(cand.channel.name, cand.channel.id);
      accounting.setDispatched(false);
      const attemptInput = firstAttempt?.input ?? (await prepareRouteInput(cand));
      if (attemptInput instanceof Response) {
        releaseAllPendingProbes();
        await accounting.finishFailedRequest();
        return attemptInput;
      }
      if (cursor !== activeIndex) {
        const unavailablePolicy = admitOutputPolicy(cand);
        if (unavailablePolicy) return await rejectOutputPolicy(unavailablePolicy);
      }
      const { body: attemptBody, pluginSignal } = attemptInput;
      pluginSignal.throwIfAborted();
      let routeOutput: ReturnType<typeof outputFor>;
      let attemptOutputBound: number;
      let candBilling: EffectiveCustomerPrice;
      let preparedAttempt: UpstreamRequestPlan | null;
      let effectiveCustomerPrice: typeof cand.billingPrice;
      let effectiveSupplierPrice: typeof cand.costPrice;
      let meteredValidation: MeteredValidationOptions | undefined;
      try {
        routeOutput = firstAttempt?.output ?? outputFor(cand, attemptBody, customerBound);
        attemptOutputBound = firstAttempt?.outputBound ?? routeOutput.bound;
        candBilling =
          firstAttempt?.customer ?? accounting.customerPrice(cand, attemptBody, attemptOutputBound);
        ({ effectiveCustomerPrice, effectiveSupplierPrice, meteredValidation } =
          resolveEffectivePricingMeta(request, cand, candBilling));
        preparedAttempt = firstAttempt
          ? firstAttempt.prepared
          : prepareForReservation(
              cand,
              attemptBody,
              effectiveCustomerPrice,
              effectiveSupplierPrice,
              false,
              meteredValidation,
              attemptOutputBound,
            );
      } catch (error) {
        if (error instanceof MeteredRequestError) {
          lastError = error;
          releaseProbeFor(cand.channel.id);
          continue;
        }
        if (!firstAttempt) {
          lastError = toGatewayPrepError(error, "Fallback pricing error");
          releaseProbeFor(cand.channel.id);
          continue;
        }
        throw error;
      }
      if (pendingSwitchFrom) {
        let attemptQuote: ReturnType<typeof quoteAttempt>;
        let switchMeasurement: ReservationMeasurement;
        try {
          const metered = meterPreparedInput(cand, preparedAttempt, pluginSignal);
          if (metered) await metered;
          switchMeasurement = measurePreparedInput(cand, attemptInput, preparedAttempt);
          attemptQuote = quoteAttempt(
            cand,
            candBilling,
            switchMeasurement,
            routeOutput,
            preparedAttempt,
          );
        } catch (err) {
          releaseProbeFor(cand.channel.id);
          lastError = toGatewayPrepError(err, "Fallback quote error");
          continue;
        }
        try {
          await reserveDispatch(cand, preparedAttempt, pluginSignal);
        } catch (error) {
          releaseDispatch();
          pluginSignal.throwIfAborted();
          if (!(error instanceof UpstreamPreDispatchError)) throw error;
          const rejection = preDispatchGatewayError(error);
          lastError = rejection;
          releaseProbeFor(cand.channel.id);
          continue;
        }
        if (!ensureProbeFor(cursor)) {
          releaseDispatch();
          releaseProbeFor(cand.channel.id);
          continue;
        }
        const { quote, bound } = attemptQuote;
        if (
          exceedsAmbiguousFallbackCost(
            request,
            cand,
            ambiguousCostLimits,
            quote.supplierAtoms,
            candBilling.supplierSnapshot?.currency ?? cand.costPrice.currency,
          )
        ) {
          releaseDispatch();
          releaseProbeFor(cand.channel.id);
          continue;
        }
        const nextAttemptId = fastUuid();
        const nominalMargin = routeOutput.canClamp
          ? null
          : evaluateMarginForQuote(quote, switchMeasurement, bound);
        if (nominalMargin && !nominalMargin.allowed) {
          releaseDispatch();
          releaseProbeFor(cand.channel.id);
          lastError = nominalMargin.error;
          continue;
        }
        const sw = await reserveAttempt({
          attemptId: nextAttemptId,
          quote,
          initialReasons: attemptQuote.initialReasons,
          measurement: switchMeasurement,
          output: { ...routeOutput, bound },
          previous: pendingSwitchFrom,
          beforeRetry: assertReservationActive,
        });
        if (!sw.ok) {
          releaseProbeFor(cand.channel.id);
          if (sw.code === "supplier_unavailable" || sw.code === "supplier_insufficient_balance") {
            recordSupplierFundingFailure(
              request,
              telemetry,
              reservation,
              cand,
              sw.code,
              nextAttemptId,
            );
            continue;
          }
          const rejection = mapHoldError(sw.code, sw.message);
          if (
            !singleProviderAttempt &&
            (sw.code === "wallet_frozen" || customerBudgetRejections.has(sw.code))
          ) {
            lastError = rejection;
            continue;
          }
          releaseUnusedProbes(cursor + 1);
          await accounting.finishFailedRequest();
          throw rejection;
        }
        const nextOutputBound = Math.min(bound, sw.effective_output_bound ?? bound);
        const marginEval =
          nominalMargin ?? evaluateMarginForQuote(quote, switchMeasurement, nextOutputBound, bound);
        if (!marginEval.allowed) {
          releaseDispatch();
          releaseProbeFor(cand.channel.id);
          activeAttemptId = nextAttemptId;
          pendingSwitchFrom = { attemptId: nextAttemptId, outcome: "FAILED" };
          lastError = marginEval.error;
          continue;
        }
        fallbackMargin = marginEval;
        if (nextOutputBound < attemptOutputBound) {
          try {
            preparedAttempt = prepareForReservation(
              cand,
              attemptBody,
              effectiveCustomerPrice,
              effectiveSupplierPrice,
              false,
              meteredValidation,
              nextOutputBound,
              true,
            );
            const metered = meterPreparedInput(cand, preparedAttempt, pluginSignal);
            if (metered) await metered;
          } catch (err) {
            releaseDispatch();
            releaseProbeFor(cand.channel.id);
            activeAttemptId = nextAttemptId;
            pendingSwitchFrom = { attemptId: nextAttemptId, outcome: "FAILED" };
            lastError = toGatewayPrepError(err, "Clamped fallback preparation failed");
            continue;
          }
          deps.metrics.reservationOutputClampsTotal++;
        }
        activeOutputBound = nextOutputBound;
        customerBound = sw.customerBound;
        activeAttemptId = nextAttemptId;
        pendingSwitchFrom = null;
        telemetry.failover();
      }
      if (firstContentDeadlineMs !== null && performance.now() >= firstContentDeadlineMs) {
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
      const channelError = await acquireAttemptChannel(
        request,
        resources,
        accounting,
        cand,
        preparedAttempt,
        activeOutputBound,
      );
      if (channelError) {
        telemetry.recordPreDispatchFailure(
          cand.channel,
          "channel_saturated",
          "capacity",
          reservation.timing,
          activeAttemptId,
        );
        releaseProbeFor(cand.channel.id);
        pendingSwitchFrom = { attemptId: activeAttemptId, outcome: "FAILED" };
        lastError = channelError;
        continue;
      }
      const budget = resolveAttemptBudgetTimeout({
        request,
        routes,
        cand,
        cursor,
        attemptsMade,
        maxAttempts,
        hasFallback,
        firstContentDeadlineMs,
      });
      firstContentDeadlineMs = budget.effectiveDeadlineMs;
      if (budget.exhausted) {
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
      const { timeouts, effectiveDeadlineMs, attemptTimeoutMs } = budget;
      const baseAttemptTimeoutMs = timeouts.firstContentTimeoutMs;
      const cacheRetry = resolveInPlaceCacheRetryConfig(
        cand,
        request,
        routes,
        inPlaceRetried,
        entry.probe !== undefined,
      );
      attemptsMade++;
      const isSubsidizedFallback = (fallbackMargin?.subsidyLossAtoms ?? 0n) > 0n;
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
          hasNextAttempt: attemptsMade < maxAttempts && cursor + 1 < selected.length,
          connectTimeoutMs: timeouts.connectTimeoutMs,
          attemptTimeoutMs,
          baseAttemptTimeoutMs,
          streamIdleTimeoutMs: timeouts.streamIdleTimeoutMs,
          firstContentDeadlineRequired: request.isStream && timeouts.explicitAttemptTimeout,
          firstContentDeadlineMs: effectiveDeadlineMs,
          deferRateLimitCooldown: cacheRetry.eligible,
          previousFailedChannelId: lastFailedChannelId,
          isSubsidizedFallback,
          fallbackMargin: fallbackMargin ?? undefined,
          ambiguousRetry,
          preparedAttempt,
          attemptInput,
          candBilling,
          outputBound: activeOutputBound,
        },
      );
      if (ambiguousRetry.capped) {
        permitsModelRetry = false;
        lastError = ambiguousRetry.pending!.error;
        break;
      }
      if (
        !(result instanceof Response) &&
        cacheRetry.eligible &&
        result.failureKind === "rate_limited_429"
      ) {
        if (result.outcome === "FAILED") {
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
            maxAttempts,
            hasFallback,
            timeouts,
            attemptTimeoutMs,
            effectiveDeadlineMs,
            lastFailedChannelId,
            isSubsidizedFallback,
            preparedAttempt,
            attemptInput,
            candBilling,
            activeOutputBound,
            maxWaitMs: cacheRetry.maxWaitMs,
            initialResult: result,
          });
          if (retryOutcome.retried) inPlaceRetried = true;
          activeAttemptId = retryOutcome.attemptId ?? activeAttemptId;
          result = retryOutcome.result;
        } else {
          settleDeferredRateLimitCooldown(request, routes, cand.channel.id, result.retryAfterMs);
        }
      }
      if (result instanceof Response) {
        const didFailover = previous !== null || attemptsMade > 1 || inPlaceRetried;
        return reportClampedOutput(result, routeOutput.nominal, activeOutputBound, didFailover);
      }
      if (c.req.raw.signal.aborted) {
        permitsModelRetry = false;
        lastError = new GatewayError(499, "client_aborted", "Client disconnected");
        break;
      }
      if (result.semanticFallback) {
        semanticFallback = result.semanticFallback;
        lastError = result.error;
        pendingSwitchFrom = { attemptId: activeAttemptId, outcome: result.outcome };
        releaseUnusedProbes(cursor + 1);
        break;
      }
      lastError = result.error;
      lastFailedChannelId = cand.channel.id;
      if (!canContinueFallbackAfterAttempt({ request, resources, cand, result })) {
        permitsModelRetry = false;
        break;
      }
      if (result.outcome === "UNKNOWN") {
        ambiguousRetry.pending = { sourceId: cand.channel.id, error: result.error };
        ambiguousCostLimits = restrictAmbiguousFallbackCost(ambiguousCostLimits, cand, candBilling);
      }
      pendingSwitchFrom = { attemptId: activeAttemptId, outcome: result.outcome };
    }
    const error =
      lastError ?? new GatewayError(502, "upstream_failed", "All upstream channels failed");
    if (error.code === "context_length_exceeded" && request.hasContextWindowFallback)
      semanticFallback = "context_window_exceeded";
    if (
      pendingSwitchFrom?.outcome === "FAILED" &&
      !accounting.unknownAttempt &&
      (semanticFallback || (permitsModelRetry && isFallbackError(error)))
    ) {
      accounting.setDispatched(false);
      return {
        error,
        previous: pendingSwitchFrom,
        firstContentDeadlineMs,
        ...(semanticFallback ? { semanticFallback } : {}),
      };
    }
    await accounting.finishFailedRequest();
    throw error;
  } catch (error) {
    releaseAllPendingProbes();
    const failure = activePluginSignal?.aborted ? activePluginSignal.reason : error;
    if (!resources.streamOwnsRequest) await accounting.rejectOutstandingHold();
    throw failure;
  } finally {
    releaseDispatch();
    releaseAllPendingProbes();
  }
}

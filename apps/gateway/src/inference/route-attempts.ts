import { GatewayError } from "@gateway/contracts";
import { DomainError, type ReservationMeasurement } from "@gateway/kernel";
import { DEFAULT_MIN_CLAMPED_OUTPUT_TOKENS } from "../config.ts";
import { MeteredRequestError, type MeteredValidationOptions } from "../request-metering.ts";
import { UpstreamPreDispatchError } from "@gateway/runtime";
import type { EffectiveCustomerPrice } from "../pricing.ts";
import { fastUuid } from "../proxy-state.ts";
import type { HydratedCandidate } from "../proxy-state.ts";
import type { UpstreamRequestPlan } from "../upstream.ts";
import type { InferenceRequest } from "./types.ts";
import { createOutputBudgetClamper, routeOutputReservation } from "./output-clamping.ts";
import { createRouteInput, createRouteOutputAdmission } from "./policy.ts";
import type { RouteInput } from "./policy.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { InferenceResources } from "./resources.ts";
import { mapHoldError } from "./accounting.ts";
import type { InferenceAccounting } from "./accounting.ts";
import { selectInferenceRoutes } from "./candidates.ts";
import { createUpstreamPreparation, createDispatchReservation } from "./upstream-attempt.ts";
import { dispatchInferenceAttempt } from "./dispatch.ts";
import {
  allowsFallback,
  attemptLimit,
  attemptTimeoutWithinBudget,
  enforceSupplierReserveLimit,
  routeAttemptTimeoutMs,
  type AttemptOutcome,
} from "./failover-policy.ts";
import { findReplayResponse, replayResponse, type RequestIdentity } from "./request-identity.ts";

const customerBudgetRejections = new Set([
  "insufficient_balance",
  "key_spend_limit_exceeded",
  "member_allocation_insufficient",
]);

const FALLBACK_RETRYABLE_CODES = new Set([
  ...customerBudgetRejections,
  "no_route",
  "fx_rate_unavailable",
  "tariff_unavailable",
  "price_limit_exceeded",
  "upstream_error",
  "upstream_failed",
  "invalid_upstream",
  "upstream_rate_limited",
  "upstream_auth_error",
  "upstream_timeout",
  "upstream_capacity",
  "upstream_unreachable",
  "channel_saturated",
  "supplier_unavailable",
  "supplier_insufficient_balance",
  "provider_failed",
  "conversion_loss",
  "unsupported_capability",
]);

type AttemptSwitch = { attemptId: string; outcome: AttemptOutcome };

export type ModelRetry = { error: GatewayError; previous: AttemptSwitch | null };

function isFallbackError(error: unknown): error is GatewayError {
  return error instanceof GatewayError && FALLBACK_RETRYABLE_CODES.has(error.code);
}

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
  let pendingPrevious: AttemptSwitch | null = previous;
  let routes: ReturnType<typeof selectInferenceRoutes>;
  try {
    routes = selectInferenceRoutes(request, accounting);
  } catch (error) {
    if (hasFallback && isFallbackError(error)) return { error, previous: pendingPrevious };
    throw error;
  }
  telemetry.adaptiveFeedback = routes.adaptive?.feedback;
  const {
    selected,
    singleProviderAttempt,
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
  const buildClamper = (
    cand: HydratedCandidate,
    body: Record<string, unknown>,
    customer: EffectiveCustomerPrice,
    measurement: ReservationMeasurement,
    output: ReturnType<typeof routeOutputReservation>,
    supplierBudget: bigint,
  ) =>
    minClampedOutputTokens > 0 && output.enforcesBound
      ? createOutputBudgetClamper({
          operation,
          body,
          requestedOutputBound: output.bound,
          minClampedOutputTokens,
          routeMinOutput: output.minimum,
          originalSupplierAtoms: supplierBudget,
          quoteForBound: (bound) =>
            accounting.quote(cand, customer, measurement, bound === 0 ? "zero" : bound),
        })
      : undefined;
  const quoteAttempt = (
    cand: HydratedCandidate,
    body: Record<string, unknown>,
    customer: EffectiveCustomerPrice,
    measurement: ReservationMeasurement,
    output: ReturnType<typeof routeOutputReservation>,
  ) => {
    const quote = accounting.quote(cand, customer, measurement, output.bound);
    const currency = customer.supplierSnapshot?.currency ?? cand.costPrice.currency;
    const limit = failover.supplierReserveLimit;
    if (!limit) return { quote, bound: output.bound };
    const budget = BigInt(limit.atoms);
    if (limit.currency === currency && BigInt(quote.supplierAtoms) > budget) {
      const lower = buildClamper(
        cand,
        body,
        customer,
        measurement,
        output,
        budget,
      )?.(BigInt(quote.customerAtoms));
      if (lower?.clamped)
        return {
          quote: {
            ...quote,
            customerAtoms: lower.customer_atoms,
            supplierAtoms: lower.supplier_atoms,
          },
          bound: lower.output_bound,
        };
    }
    enforceSupplierReserveLimit(failover, currency, quote.supplierAtoms);
    return { quote, bound: output.bound };
  };
  const toGatewayPrepError = (err: unknown, fallbackMessage: string): GatewayError =>
    err instanceof GatewayError
      ? err
      : err instanceof DomainError
        ? new GatewayError(422, err.code, err.message)
        : new GatewayError(
            422,
            "billing_ceiling",
            err instanceof Error ? err.message : fallbackMessage,
          );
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
          output: ReturnType<typeof routeOutputReservation>;
        }
      | undefined;
    let lastHoldErr: GatewayError | null = null;

    for (let idx = 0; idx < selected.length; idx++) {
      const entry = selected[idx]!;
      const cand = entry.route;
      if (!deps.router.peekAvailable(cand.channel.id, entry.probe)) {
        releaseProbeFor(cand.channel.id);
        continue;
      }
      if (firstByteDeadlineMs !== null && performance.now() >= firstByteDeadlineMs) {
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
      let routeOutput: ReturnType<typeof routeOutputReservation>;
      let canClamp: boolean;
      try {
        routeOutput = routeOutputReservation(request, cand, preparedInput.body);
        canClamp = minClampedOutputTokens > 0 && routeOutput.enforcesBound;
        customer = accounting.customerPrice(cand, preparedInput.body);
        effectiveCustomerPrice = customer.customerSnapshot
          ? (request.snap.prices.get(customer.customerSnapshot.rate_card_id) ?? customer.price)
          : customer.price;
        effectiveSupplierPrice = customer.supplierSnapshot
          ? (request.snap.prices.get(customer.supplierSnapshot.rate_card_id) ?? cand.costPrice)
          : cand.costPrice;
        meteredValidation =
          customer.meteredAllowedServiceTier || customer.meteredAllowedHostedTools
            ? {
                ...(customer.meteredAllowedServiceTier
                  ? { requiredServiceTier: customer.meteredAllowedServiceTier }
                  : {}),
                ...(customer.meteredAllowedHostedTools
                  ? { allowedHostedTools: customer.meteredAllowedHostedTools }
                  : {}),
              }
            : undefined;
        prepared = prepareForReservation(
          cand,
          preparedInput.body,
          effectiveCustomerPrice,
          effectiveSupplierPrice,
          selected.length === 1 && !hasFallback && !request.isMultipartOp && !canClamp,
          meteredValidation,
          routeOutput.bound,
        );
        quoteMeasurement = {
          ...preparedInput.measurement,
          estimatedInputTokens: prepared?.estimatedInputTokens,
        };
        attemptQuote = quoteAttempt(
          cand,
          preparedInput.body,
          customer,
          quoteMeasurement,
          routeOutput,
        );
      } catch (err) {
        lastHoldErr =
          err instanceof GatewayError
            ? err
            : err instanceof DomainError
              ? new GatewayError(422, err.code, err.message)
              : new GatewayError(
                  422,
                  "billing_ceiling",
                  err instanceof Error ? err.message : "Quote error",
                );
        releaseProbeFor(cand.channel.id);
        continue;
      }
      preparedInput.pluginSignal.throwIfAborted();
      if (resources.interrupted()) {
        throw resources.admissionError(resources.quotaLost());
      }
      try {
        if (!idempotency || pendingPrevious) {
          const pending = reserveDispatch(cand, prepared, preparedInput.pluginSignal);
          if (pending) await pending;
        }
      } catch (error) {
        releaseDispatch();
        preparedInput.pluginSignal.throwIfAborted();
        if (!(error instanceof UpstreamPreDispatchError)) throw error;
        lastHoldErr = preDispatchGatewayError(error);
        releaseProbeFor(cand.channel.id);
        continue;
      }
      if (!deps.router.peekAvailable(cand.channel.id, entry.probe)) {
        releaseDispatch();
        releaseProbeFor(cand.channel.id);
        continue;
      }
      if (resources.interrupted()) {
        throw resources.admissionError(resources.quotaLost());
      }
      const attemptId = fastUuid();
      const { quote, bound } = attemptQuote;
      const clampToBudget = canClamp
        ? buildClamper(
            cand,
            preparedInput.body,
            customer,
            quoteMeasurement,
            { ...routeOutput, bound },
            BigInt(quote.supplierAtoms),
          )
        : undefined;
      const holdRes = pendingPrevious
        ? await accounting.switchSupplier(pendingPrevious, attemptId, quote, clampToBudget)
        : await accounting.acquire(attemptId, quote, idempotency, clampToBudget);
      if (holdRes.ok) {
        if ("replayed" in holdRes && holdRes.replayed) {
          releaseUnusedProbes(idx);
          return replayResponse(request, telemetry, holdRes.request_id, holdRes.existing_state);
        }
        const resolvedOutputBound = Math.min(bound, holdRes.effective_output_bound ?? bound);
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
          output: routeOutput,
        };
        if (pendingPrevious) telemetry.failover();
        break;
      }
      const lackedSupplierFunding =
        holdRes.code === "supplier_unavailable" || holdRes.code === "supplier_insufficient_balance";
      if (lackedSupplierFunding)
        telemetry.recordPreDispatchFailure(
          cand.channel.name,
          holdRes.code,
          "supplier_funding",
          reservation.timing,
          attemptId,
        );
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
      if (hasFallback && isFallbackError(error)) return { error, previous: pendingPrevious };
      throw error;
    }

    const activeIndex = firstReservation.index;
    let activeAttemptId = firstReservation.attemptId;
    let activeOutputBound = firstReservation.outputBound;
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
    let permitsModelRetry = hasFallback;

    for (
      let cursor = activeIndex;
      cursor < selected.length && attemptsMade < maxAttempts;
      cursor++
    ) {
      if (cursor !== activeIndex) releaseDispatch();
      const entry = selected[cursor]!;
      const cand = entry.route;
      if (!deps.router.peekAvailable(cand.channel.id, entry.probe)) {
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
      const firstAttempt = cursor === activeIndex ? firstReservation : undefined;
      telemetry.setChannel(cand.channel.name);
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
      const { body: attemptBody, measurement: inputMeasurement, pluginSignal } = attemptInput;
      pluginSignal.throwIfAborted();
      let routeOutput: ReturnType<typeof routeOutputReservation>;
      let attemptOutputBound: number;
      let candBilling: EffectiveCustomerPrice;
      let preparedAttempt: UpstreamRequestPlan | null;
      let effectiveCustomerPrice: typeof cand.billingPrice;
      let effectiveSupplierPrice: typeof cand.costPrice;
      let meteredValidation: MeteredValidationOptions | undefined;
      try {
        routeOutput =
          firstAttempt?.output ??
          routeOutputReservation(request, cand, attemptBody, activeOutputBound);
        attemptOutputBound = firstAttempt?.outputBound ?? routeOutput.bound;
        candBilling = firstAttempt?.customer ?? accounting.customerPrice(cand, attemptBody);
        effectiveCustomerPrice = candBilling.customerSnapshot
          ? (request.snap.prices.get(candBilling.customerSnapshot.rate_card_id) ??
            candBilling.price)
          : candBilling.price;
        effectiveSupplierPrice = candBilling.supplierSnapshot
          ? (request.snap.prices.get(candBilling.supplierSnapshot.rate_card_id) ?? cand.costPrice)
          : cand.costPrice;
        meteredValidation =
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
        const switchMeasurement: ReservationMeasurement = {
          ...inputMeasurement,
          estimatedInputTokens: preparedAttempt?.estimatedInputTokens,
        };
        try {
          attemptQuote = quoteAttempt(
            cand,
            attemptBody,
            candBilling,
            switchMeasurement,
            routeOutput,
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
        if (!deps.router.peekAvailable(cand.channel.id, entry.probe)) {
          releaseDispatch();
          releaseProbeFor(cand.channel.id);
          continue;
        }

        const nextAttemptId = fastUuid();
        const { quote, bound } = attemptQuote;
        const switchClamp = buildClamper(
          cand,
          attemptBody,
          candBilling,
          switchMeasurement,
          { ...routeOutput, bound },
          BigInt(quote.supplierAtoms),
        );
        const sw = await accounting.switchSupplier(
          pendingSwitchFrom,
          nextAttemptId,
          quote,
          switchClamp,
        );
        if (!sw.ok) {
          releaseProbeFor(cand.channel.id);
          if (sw.code === "supplier_unavailable" || sw.code === "supplier_insufficient_balance") {
            telemetry.recordPreDispatchFailure(
              cand.channel.name,
              sw.code,
              "supplier_funding",
              reservation.timing,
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
        activeAttemptId = nextAttemptId;
        pendingSwitchFrom = null;
        telemetry.failover();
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
      const chLimit = await deps.cluster.acquireRateLimit(
        `channel:${cand.channel.id}`,
        {
          rpm: cand.channel.rpm,
          tpm: Number.MAX_SAFE_INTEGER,
          concurrency: cand.channel.concurrency,
        },
        1,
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
        telemetry.recordPreDispatchFailure(
          cand.channel.name,
          "channel_saturated",
          "capacity",
          reservation.timing,
          activeAttemptId,
        );
        releaseProbeFor(cand.channel.id);
        pendingSwitchFrom = { attemptId: activeAttemptId, outcome: "FAILED" };
        lastError = new GatewayError(
          429,
          "channel_saturated",
          "Upstream channel concurrency or RPM limit reached",
        );
        continue;
      }
      if (chLimit.release) resources.setChannelLimit(chLimit.release);
      const baseAttemptTimeoutMs = routeAttemptTimeoutMs(
        cand.route.retry_policy,
        deps.config.attemptTimeoutMs,
      );
      let attemptTimeoutMs = baseAttemptTimeoutMs;
      if (firstByteDeadlineMs !== null) {
        const remainingTotalMs = Math.floor(firstByteDeadlineMs - performance.now());
        if (remainingTotalMs <= 0) {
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
        let healthyBackupsLeft = 0;
        const maxFutureAttempts = maxAttempts - attemptsMade - 1;
        for (
          let j = cursor + 1;
          j < selected.length && healthyBackupsLeft < maxFutureAttempts;
          j++
        ) {
          const nextEntry = selected[j]!;
          if (deps.router.peekAvailable(nextEntry.route.channel.id, nextEntry.probe)) {
            healthyBackupsLeft++;
          }
        }
        attemptTimeoutMs = attemptTimeoutWithinBudget(
          baseAttemptTimeoutMs,
          remainingTotalMs,
          healthyBackupsLeft,
        );
      }
      attemptsMade++;
      const result = await dispatchInferenceAttempt(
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
          attemptTimeoutMs,
          baseAttemptTimeoutMs,
          preparedAttempt,
          attemptInput,
          candBilling,
          outputBound: activeOutputBound,
        },
      );
      if (result instanceof Response) {
        if (routeOutput.nominal !== undefined && activeOutputBound < routeOutput.nominal) {
          const headers = new Headers(result.headers);
          headers.set("x-gateway-clamped-max-tokens", String(activeOutputBound));
          return new Response(result.body, {
            status: result.status,
            statusText: result.statusText,
            headers,
          });
        }
        return result;
      }
      if (c.req.raw.signal.aborted) {
        permitsModelRetry = false;
        lastError = new GatewayError(499, "client_aborted", "Client disconnected");
        break;
      }
      lastError = result.error;
      if (
        !allowsFallback(
          {
            requireExecutionEvidence: failover.requireExecutionEvidence,
            operation,
            outcome: result.outcome,
            videoAdmissionRetained: resources.videoAdmissionRetained,
            retryOnAmbiguous: cand.route.retry_policy.retry_on_ambiguous,
          },
          () => {
            const limit = deps.config.maxAmbiguousRetriesPerMinute;
            return (
              limit === undefined || deps.metrics.tryConsumeAmbiguousRetry(cand.channel.id, limit)
            );
          },
        )
      ) {
        permitsModelRetry = false;
        break;
      }
      pendingSwitchFrom = { attemptId: activeAttemptId, outcome: result.outcome };
    }
    const error =
      lastError ?? new GatewayError(502, "upstream_failed", "All upstream channels failed");
    if (
      permitsModelRetry &&
      pendingSwitchFrom?.outcome === "FAILED" &&
      !accounting.unknownAttempt &&
      isFallbackError(error)
    ) {
      accounting.setDispatched(false);
      return { error, previous: pendingSwitchFrom };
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

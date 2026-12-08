import type { FallbackMarginEvaluation } from "./fallback-subsidy.ts";
import { ModelError } from "@gateway/ai/values";
import { GatewayError } from "@gateway/contracts";
import {
  DomainError,
  evaluateFallbackMargin,
  resolveFallbackMarginRule,
  type ReservationMeasurement,
} from "@gateway/kernel";
import type { MeteredValidationOptions, UpstreamRequestPlan } from "@gateway/ai";
import { convertAtomsBySnapshotFx, type EffectiveCustomerPrice } from "../pricing.ts";
import { fastUuid, type HydratedCandidate } from "../proxy-state.ts";
import type { InferenceAccounting } from "./accounting.ts";
import type { RetryAttempt } from "./attempt/host.ts";
import type { InferenceRoutes } from "./candidates.ts";
import { dispatchInferenceAttempt } from "./dispatch.ts";
import {
  allowsFallback,
  attemptTimeoutWithinBudget,
  resolveChannelTimeouts,
} from "./failover-policy.ts";
import type { RouteInput, RouteOutputAdmission } from "./policy.ts";
import type { InferenceResources } from "./resources.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { InferenceRequest } from "./types.ts";
import type { DispatchReservation, UpstreamPreparation } from "./upstream-attempt.ts";

export function resolveEffectivePricingMeta(
  request: InferenceRequest,
  cand: HydratedCandidate,
  customer: EffectiveCustomerPrice,
): {
  effectiveCustomerPrice: typeof cand.billingPrice;
  effectiveSupplierPrice: typeof cand.costPrice;
  meteredValidation: MeteredValidationOptions | undefined;
} {
  const effectiveCustomerPrice = customer.customerSnapshot
    ? (request.snap.prices.get(customer.customerSnapshot.rate_card_id) ?? customer.price)
    : customer.price;
  const effectiveSupplierPrice = customer.supplierSnapshot
    ? (request.snap.prices.get(customer.supplierSnapshot.rate_card_id) ?? cand.costPrice)
    : cand.costPrice;
  const meteredValidation =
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
  return { effectiveCustomerPrice, effectiveSupplierPrice, meteredValidation };
}

export function recordSupplierFundingFailure(
  request: InferenceRequest,
  telemetry: InferenceTelemetry,
  reservation: DispatchReservation,
  cand: HydratedCandidate,
  code: string,
  attemptId: string,
): void {
  request.deps.healthCollector?.recordAttemptOutcome({
    channelId: cand.channel.id,
    model: request.model.name,
    success: false,
    failureKind: "supplier_funding_failed",
  });
  telemetry.recordPreDispatchFailure(
    cand.channel,
    code,
    "supplier_funding",
    reservation.timing,
    attemptId,
  );
}

export function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    timer.unref();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export const customerBudgetRejections = new Set([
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
  "upstream_quota_depleted",
  "upstream_auth_error",
  "upstream_timeout",
  "upstream_capacity",
  "upstream_unreachable",
  "channel_saturated",
  "supplier_unavailable",
  "supplier_insufficient_balance",
  "margin_guard_blocked",
  "provider_failed",
  "conversion_loss",
  "unsupported_capability",
]);

export function isFallbackError(error: unknown): error is GatewayError {
  return error instanceof ModelError && FALLBACK_RETRYABLE_CODES.has(error.code);
}

export function toGatewayPrepError(err: unknown, fallbackMessage: string): GatewayError {
  return err instanceof ModelError
    ? err
    : err instanceof DomainError
      ? new GatewayError(422, err.code, err.message)
      : new GatewayError(
          422,
          "billing_ceiling",
          err instanceof Error ? err.message : fallbackMessage,
        );
}

export function createFallbackMarginEvaluator(
  request: InferenceRequest,
  accounting: InferenceAccounting,
) {
  return (
    quote: ReturnType<InferenceAccounting["quote"]>,
    measurement: ReservationMeasurement,
    bound: number,
    quoteBound = bound,
  ): FallbackMarginEvaluation => {
    const { candidate: cand, customer: candBilling } = quote;
    const { deps, operation, routing } = request;
    const policy = routing.failover.fallbackMarginPolicy;
    if (!policy) {
      return {
        allowed: true,
        subsidyLossAtoms: 0n,
        budgetCurrency: null,
        maxLossPerHourAtoms: null,
        mode: null,
      };
    }

    const marginRule = resolveFallbackMarginRule(
      policy,
      request.billingAccount.customer_group_id ?? undefined,
    );
    const blockMargin = (message: string): FallbackMarginEvaluation => {
      deps.healthCollector?.recordAttemptOutcome({
        channelId: cand.channel.id,
        model: request.model.name,
        success: false,
        marginGuardBlocked: true,
      });
      return {
        allowed: false,
        error: new GatewayError(503, "margin_guard_blocked", message),
      };
    };
    const expectedOutputForMargin =
      request.state.adaptiveRouting.outputEstimate(
        `${request.model.name}\0${operation}\0${request.isStream}`,
        bound,
      ) ?? Math.min(bound, 512);
    const marginBound = cand.costPrice.basis === "PROVIDER_USAGE" ? expectedOutputForMargin : bound;
    const marginQuote =
      marginBound < quoteBound
        ? accounting.quote(cand, candBilling, measurement, marginBound)
        : quote;
    const customerCurrency = candBilling.customerSnapshot?.currency ?? candBilling.price.currency;
    const supplierCurrency = candBilling.supplierSnapshot?.currency ?? cand.costPrice.currency;
    const supplierAtoms = BigInt(marginQuote.supplierAtoms);
    const supplierInCustomerCurrency =
      supplierAtoms === 0n
        ? 0n
        : convertAtomsBySnapshotFx(request.snap, supplierAtoms, supplierCurrency, customerCurrency);
    if (supplierInCustomerCurrency === null) {
      if (marginRule.mode === "availability_first") {
        return {
          allowed: true,
          subsidyLossAtoms: 0n,
          budgetCurrency: null,
          maxLossPerHourAtoms: null,
          mode: marginRule.mode,
        };
      }
      return blockMargin("Missing FX rate to verify fallback margin policy");
    }

    const budgetCurrency = marginRule.currency ?? customerCurrency;
    const customerInBudget =
      budgetCurrency === customerCurrency
        ? BigInt(marginQuote.customerAtoms)
        : convertAtomsBySnapshotFx(
            request.snap,
            BigInt(marginQuote.customerAtoms),
            customerCurrency,
            budgetCurrency,
          );
    const supplierInBudget =
      budgetCurrency === customerCurrency
        ? supplierInCustomerCurrency
        : (convertAtomsBySnapshotFx(
            request.snap,
            BigInt(marginQuote.supplierAtoms),
            supplierCurrency,
            budgetCurrency,
          ) ??
          convertAtomsBySnapshotFx(
            request.snap,
            supplierInCustomerCurrency,
            customerCurrency,
            budgetCurrency,
          ));
    if (customerInBudget === null || supplierInBudget === null) {
      if (marginRule.mode === "availability_first") {
        return {
          allowed: true,
          subsidyLossAtoms: 0n,
          budgetCurrency: null,
          maxLossPerHourAtoms: null,
          mode: marginRule.mode,
        };
      }
      return blockMargin("Missing FX rate to evaluate fallback margin currency");
    }

    const evalRes = evaluateFallbackMargin({
      rule: marginRule,
      estimatedCustomerAtoms: customerInBudget,
      estimatedSupplierAtoms: supplierInBudget,
    });
    if (!evalRes.allowed) {
      return blockMargin("Fallback channel exceeds configured margin loss threshold");
    }
    return {
      allowed: true,
      subsidyLossAtoms: evalRes.expectedLossAtoms,
      budgetCurrency,
      maxLossPerHourAtoms: marginRule.maxLossPerHourAtoms,
      maxLossPerRequestAtoms: marginRule.maxLossPerRequestAtoms,
      mode: marginRule.mode,
    };
  };
}

export function resolveInPlaceCacheRetryConfig(
  cand: HydratedCandidate,
  request: InferenceRequest,
  routes: InferenceRoutes,
  inPlaceRetried: boolean,
  hasProbe: boolean,
): { eligible: boolean; maxWaitMs: number } {
  const cfg = cand.route.retry_policy.cache_429_in_place_retry;
  const enabled = cfg?.enabled !== false;
  const minInputTokens = cfg?.min_input_tokens ?? 16_000;
  const maxWaitMs = cfg?.max_wait_ms ?? 2_000;
  const eligible =
    enabled &&
    !inPlaceRetried &&
    !hasProbe &&
    request.stickyAffinity !== undefined &&
    (request.stickyAffinity.hasExplicitCacheControl ||
      request.stickyAffinity.estimatedInputTokens >= minInputTokens) &&
    cand.costPrice.rates.cached_input_tokens !== undefined &&
    cand.channel.id === (routes.stickyPrimaryChannelId ?? cand.channel.id);
  return { eligible, maxWaitMs };
}

export function settleDeferredRateLimitCooldown(
  request: InferenceRequest,
  routes: InferenceRoutes,
  channelId: string,
  retryAfterMs: number | undefined,
): void {
  routes.releaseProbeFor(channelId);
  request.deps.router.recordCooldown(
    channelId,
    "rate_limit",
    retryAfterMs ?? 5_000,
    "rate_limited_429",
  );
}

export function resolveAttemptBudgetTimeout(input: {
  request: InferenceRequest;
  routes: InferenceRoutes;
  cand: HydratedCandidate;
  cursor: number;
  attemptsMade: number;
  maxAttempts: number;
  hasFallback: boolean;
  firstContentDeadlineMs: number | null;
}):
  | {
      exhausted: true;
      timeouts: ReturnType<typeof resolveChannelTimeouts>;
      effectiveDeadlineMs: number;
    }
  | {
      exhausted: false;
      timeouts: ReturnType<typeof resolveChannelTimeouts>;
      effectiveDeadlineMs: number;
      attemptTimeoutMs: number;
    } {
  const { request, routes, cand, cursor, attemptsMade, maxAttempts, hasFallback } = input;
  const { deps } = request;
  const { selected } = routes;
  const timeouts = resolveChannelTimeouts(
    cand.route.retry_policy,
    cand.channel.routing_policy,
    deps.config,
  );
  const baseAttemptTimeoutMs = timeouts.firstContentTimeoutMs;
  const effectiveDeadlineMs = Math.min(
    input.firstContentDeadlineMs ?? Infinity,
    request.requestStart + timeouts.totalFirstContentBudgetMs,
  );
  const remainingTotalMs = Math.floor(effectiveDeadlineMs - performance.now());
  if (remainingTotalMs <= 0) {
    return { exhausted: true, timeouts, effectiveDeadlineMs };
  }
  const maxFutureAttempts = maxAttempts - attemptsMade - 1;
  const healthyBackupsLeft = countReadyBackups(request, routes, cursor, maxFutureAttempts);
  const attemptTimeoutMs =
    healthyBackupsLeft === 0 &&
    !hasFallback &&
    timeouts.allowFinalAttemptNoAbort &&
    !timeouts.explicitAttemptTimeout &&
    selected.length > 1 &&
    remainingTotalMs > baseAttemptTimeoutMs
      ? remainingTotalMs
      : attemptTimeoutWithinBudget(baseAttemptTimeoutMs, remainingTotalMs, healthyBackupsLeft);
  return { exhausted: false, timeouts, effectiveDeadlineMs, attemptTimeoutMs };
}

function countReadyBackups(
  request: InferenceRequest,
  routes: InferenceRoutes,
  cursor: number,
  limit: number,
  excludedChannelId?: string,
): number {
  let count = 0;
  for (let index = cursor + 1; index < routes.selected.length && count < limit; index++) {
    const entry = routes.selected[index]!;
    const channelId = entry.route.channel.id;
    if (
      channelId !== excludedChannelId &&
      request.deps.router.peekAvailable(channelId, entry.probe)
    )
      count++;
  }
  return count;
}

export async function acquireAttemptChannel(
  request: InferenceRequest,
  resources: InferenceResources,
  accounting: InferenceAccounting,
  cand: HydratedCandidate,
): Promise<GatewayError | undefined> {
  const { cluster, config } = request.deps;
  resources.resetChannelPermit();
  const limit = await cluster.acquireRateLimit(
    `channel:${cand.channel.id}`,
    { rpm: cand.channel.rpm, tpm: Number.MAX_SAFE_INTEGER, concurrency: cand.channel.concurrency },
    1,
    config.holdTtlMs,
    resources.revokeChannelPermit,
  );
  if (limit.ok) {
    if (limit.release) resources.setChannelLimit(limit.release);
    return undefined;
  }
  if (limit.reason === "unavailable") {
    await accounting.finishFailedRequest();
    throw new GatewayError(503, "rate_limit_unavailable", "Shared channel quota is unavailable");
  }
  return new GatewayError(
    429,
    "channel_saturated",
    "Upstream channel concurrency or RPM limit reached",
  );
}

export async function runInPlaceCacheRetry(input: {
  request: InferenceRequest;
  resources: InferenceResources;
  telemetry: InferenceTelemetry;
  accounting: InferenceAccounting;
  routes: InferenceRoutes;
  reservation: DispatchReservation;
  preparation: UpstreamPreparation;
  output: RouteOutputAdmission;
  cand: HydratedCandidate;
  cursor: number;
  activeAttemptId: string;
  attemptsMade: number;
  maxAttempts: number;
  hasFallback: boolean;
  timeouts: ReturnType<typeof resolveChannelTimeouts>;
  attemptTimeoutMs: number;
  effectiveDeadlineMs: number;
  lastFailedChannelId: string | undefined;
  isSubsidizedFallback: boolean;
  preparedAttempt: UpstreamRequestPlan | null;
  attemptInput: RouteInput;
  candBilling: EffectiveCustomerPrice;
  activeOutputBound: number;
  maxWaitMs: number;
  initialResult: RetryAttempt;
}): Promise<{ retried: boolean; result: Response | RetryAttempt; attemptId?: string }> {
  const {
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
    maxWaitMs,
    initialResult,
  } = input;
  const { c, deps } = request;
  const retryWaitMs = initialResult.retryAfterMs ?? Math.min(250, maxWaitMs);
  const now = performance.now();
  const budgetLeft = effectiveDeadlineMs - now;
  let retryDeadlineMs = effectiveDeadlineMs;
  if (retryWaitMs <= maxWaitMs) {
    const backups = countReadyBackups(
      request,
      routes,
      cursor,
      maxAttempts - attemptsMade,
      cand.channel.id,
    );
    if (backups > 0) retryDeadlineMs = now + Math.floor(budgetLeft / (backups + 1));
  }
  if (
    retryWaitMs < 0 ||
    retryWaitMs > maxWaitMs ||
    budgetLeft <= retryWaitMs + 1_000 ||
    retryDeadlineMs - now <= retryWaitMs ||
    c.req.raw.signal.aborted
  ) {
    settleDeferredRateLimitCooldown(request, routes, cand.channel.id, initialResult.retryAfterMs);
    return { retried: false, result: initialResult };
  }
  const waited = await sleepAbortable(retryWaitMs, c.req.raw.signal);
  if (!waited || resources.interrupted() || performance.now() >= retryDeadlineMs) {
    settleDeferredRateLimitCooldown(request, routes, cand.channel.id, initialResult.retryAfterMs);
    return { retried: true, result: initialResult };
  }
  deps.healthCollector?.recordAttemptOutcome({
    channelId: cand.channel.id,
    model: request.model.name,
    success: false,
    inPlaceCacheRetry: true,
  });
  if (await acquireAttemptChannel(request, resources, accounting, cand)) {
    settleDeferredRateLimitCooldown(request, routes, cand.channel.id, initialResult.retryAfterMs);
    return { retried: true, result: initialResult };
  }
  reservation.releaseDispatch();
  try {
    const retryReserved = reservation.reserveDispatch(
      cand,
      preparedAttempt,
      attemptInput.pluginSignal,
      retryDeadlineMs,
    );
    if (retryReserved) await retryReserved;
  } catch {
    reservation.releaseDispatch();
    resources.clearChannelLimit();
    settleDeferredRateLimitCooldown(request, routes, cand.channel.id, initialResult.retryAfterMs);
    return { retried: true, result: initialResult };
  }
  accounting.setDispatched(false);
  const retryAttemptId = fastUuid();
  const held = accounting.heldLimits;
  const switched = await accounting.switchSupplier(
    { attemptId: activeAttemptId, outcome: "FAILED" },
    retryAttemptId,
    {
      candidate: cand,
      customer: candBilling,
      customerAtoms: held.customerAtoms.toString(),
      supplierAtoms: held.supplierAtoms.toString(),
    },
  );
  if (!switched.ok) {
    reservation.releaseDispatch();
    resources.clearChannelLimit();
    settleDeferredRateLimitCooldown(request, routes, cand.channel.id, initialResult.retryAfterMs);
    return { retried: true, result: initialResult };
  }
  const retryTimeoutMs = Math.min(
    attemptTimeoutMs,
    Math.floor(retryDeadlineMs - performance.now()),
  );
  if (retryTimeoutMs <= 0 || resources.interrupted(true)) {
    reservation.releaseDispatch();
    resources.clearChannelLimit();
    settleDeferredRateLimitCooldown(request, routes, cand.channel.id, initialResult.retryAfterMs);
    return { retried: true, result: initialResult, attemptId: retryAttemptId };
  }
  const retryResult = await dispatchInferenceAttempt(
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
      attemptId: retryAttemptId,
      attemptNumber: telemetry.nextAttemptNumber(),
      hasModelFallback: hasFallback,
      hasNextAttempt: attemptsMade < maxAttempts && cursor + 1 < routes.selected.length,
      connectTimeoutMs: timeouts.connectTimeoutMs,
      attemptTimeoutMs: retryTimeoutMs,
      firstContentDeadlineRequired: retryDeadlineMs < effectiveDeadlineMs,
      firstContentDeadlineMs: retryDeadlineMs,
      baseAttemptTimeoutMs: timeouts.firstContentTimeoutMs,
      streamIdleTimeoutMs: timeouts.streamIdleTimeoutMs,
      deferRateLimitCooldown: false,
      previousFailedChannelId: lastFailedChannelId,
      isSubsidizedFallback,
      sameChannelRetry: true,
      preparedAttempt,
      attemptInput,
      candBilling,
      outputBound: activeOutputBound,
    },
  );
  return { retried: true, result: retryResult, attemptId: retryAttemptId };
}

export function reportClampedOutput(
  result: Response,
  nominalOutput: number | undefined,
  activeOutputBound: number,
): Response {
  if (nominalOutput !== undefined && activeOutputBound < nominalOutput) {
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

export function canContinueFallbackAfterAttempt(input: {
  request: InferenceRequest;
  resources: InferenceResources;
  cand: HydratedCandidate;
  result: RetryAttempt;
}): boolean {
  const { request, resources, cand, result } = input;
  const { deps, operation, routing } = request;
  const fallbackAllowed = allowsFallback({
    requireExecutionEvidence: routing.failover.requireExecutionEvidence,
    operation,
    outcome: result.outcome,
    videoAdmissionRetained: resources.videoAdmissionRetained,
    retryOnAmbiguous: cand.route.retry_policy.retry_on_ambiguous,
    estimatedInputTokens: result.estimatedInputTokens,
    ambiguousRetryMaxInputTokens: cand.route.retry_policy.ambiguous_retry_max_input_tokens,
  });
  if (!fallbackAllowed && result.outcome === "UNKNOWN") {
    deps.healthCollector?.recordAttemptOutcome({
      channelId: cand.channel.id,
      model: request.model.name,
      success: false,
      ambiguousRetryBlocked: true,
    });
  }
  return fallbackAllowed;
}

export function exceedsAmbiguousFallbackCost(
  request: InferenceRequest,
  candidate: HydratedCandidate,
  limits: ReadonlyMap<string, bigint> | undefined,
  supplierAtoms: string,
  supplierCurrency: string,
): boolean {
  if (!limits) return false;
  const estimate = BigInt(supplierAtoms);
  if (estimate === 0n) return false;
  const exceedsLimit = [...limits].some(([limitCurrency, limit]) => {
    const comparable = convertAtomsBySnapshotFx(
      request.snap,
      estimate,
      supplierCurrency,
      limitCurrency,
    );
    return comparable === null || comparable > limit;
  });
  if (!exceedsLimit) return false;
  request.deps.healthCollector?.recordAttemptOutcome({
    channelId: candidate.channel.id,
    model: request.model.name,
    success: false,
    ambiguousRetryBlocked: true,
  });
  return true;
}

import { ModelError } from "@gateway/ai/values";
import {
  DEFAULT_CACHE_RETRY_MAX_WAIT_MS,
  DEFAULT_CACHE_RETRY_MIN_INPUT_TOKENS,
  DEFAULT_FUNDING_COOLDOWN_MS,
  GatewayError,
} from "@gateway/contracts";
import { DomainError } from "@gateway/kernel";
import type { MeteredValidationOptions, UpstreamRequestPlan } from "@gateway/ai";
import type { EffectiveCustomerPrice } from "../pricing.ts";
import { fastUuid, type HydratedCandidate } from "../proxy-state.ts";
import type { InferenceAccounting } from "./accounting.ts";
import type { RetryAttempt } from "./attempt/host.ts";
import type { InferenceRoutes } from "./candidates.ts";
import { dispatchInferenceAttempt } from "./dispatch.ts";
import {
  allowsFallback,
  ambiguousRetryInputTokens,
  attemptTimeoutWithinBudget,
  resolveAttemptTimeouts,
  type AttemptTimeouts,
} from "./failover-policy.ts";
import type { RouteInput, RouteOutputAdmission } from "./policy.ts";
import type { InferenceResources } from "./resources.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { InferenceRequest } from "./types.ts";
import type { CommittedSubsidyBudget } from "./margin-guard.ts";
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
  request.deps.router.recordCooldown(
    cand.channel.id,
    "funding_depleted",
    fundingCooldownMsFor(cand.channel.routing_policy),
    code,
  );
  request.deps.healthCollector?.recordAttemptOutcome({
    channelId: cand.channel.id,
    model: request.model.name,
    success: false,
    failureKind: "supplier_funding_failed",
  });
  telemetry.recordPreDispatchFailure(
    cand.channel.name,
    code,
    "supplier_funding",
    reservation.timing,
    attemptId,
  );
}

function fundingCooldownMsFor(channelPolicy: Record<string, unknown> | undefined): number {
  const q =
    channelPolicy?.quarantine && typeof channelPolicy.quarantine === "object"
      ? (channelPolicy.quarantine as Record<string, unknown>)
      : undefined;
  return typeof q?.funding_cooldown_ms === "number" && q.funding_cooldown_ms > 0
    ? q.funding_cooldown_ms
    : DEFAULT_FUNDING_COOLDOWN_MS;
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

export function resolveInPlaceCacheRetryConfig(
  cand: HydratedCandidate,
  request: InferenceRequest,
  routes: InferenceRoutes,
  inPlaceRetried: boolean,
  hasProbe: boolean,
): { eligible: boolean; maxWaitMs: number } {
  const cfg = cand.route.retry_policy.cache_429_in_place_retry;
  const enabled = cfg?.enabled === true;
  const minInputTokens = cfg?.min_input_tokens ?? DEFAULT_CACHE_RETRY_MIN_INPUT_TOKENS;
  const maxWaitMs = cfg?.max_wait_ms ?? DEFAULT_CACHE_RETRY_MAX_WAIT_MS;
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

function settleDeferredRateLimitCooldown(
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

const ATTEMPT_ADMISSION_ALLOWANCE_MS = 30_000;

export function planAttemptWindow(
  request: InferenceRequest,
  cand: HydratedCandidate,
  hasFallback: boolean,
) {
  const retry = cand.route.retry_policy;
  const timeouts = resolveAttemptTimeouts(
    retry,
    cand.channel.routing_policy,
    request.deps.config,
    request.isStream,
  );
  const requestDeadlineMs = Math.min(
    request.firstByteDeadlineMs ?? Infinity,
    timeouts.routeFirstContentBudgetMs === undefined
      ? Infinity
      : request.requestStart + timeouts.routeFirstContentBudgetMs,
  );
  const canRelax = !hasFallback && timeouts.relaxFinalAttempt;
  const relax = Number.isFinite(requestDeadlineMs) && canRelax;
  const admissionAllowanceMs = canRelax ? 0 : ATTEMPT_ADMISSION_ALLOWANCE_MS;
  const cacheRetry = retry.cache_429_in_place_retry;
  const extraRetryMs =
    cacheRetry?.enabled === true
      ? timeouts.attemptTimeoutMs + (cacheRetry.max_wait_ms ?? DEFAULT_CACHE_RETRY_MAX_WAIT_MS)
      : 0;
  const executionDeadlineMs = relax
    ? requestDeadlineMs
    : Math.min(
        requestDeadlineMs,
        performance.now() + admissionAllowanceMs + timeouts.attemptTimeoutMs + extraRetryMs,
      );
  return { timeouts, requestDeadlineMs, executionDeadlineMs, relax };
}

export function resolveAttemptBudgetTimeout(input: {
  request: InferenceRequest;
  routes: InferenceRoutes;
  window: ReturnType<typeof planAttemptWindow>;
  cursor: number;
  attemptsMade: number;
  maxAttempts: number;
}): number {
  const { request, routes, window, cursor, attemptsMade, maxAttempts } = input;
  const { timeouts, requestDeadlineMs, executionDeadlineMs, relax } = window;
  const now = performance.now();
  const executionRemainingMs = Math.floor(executionDeadlineMs - now);
  if (executionRemainingMs <= 0) return 0;
  if (requestDeadlineMs === Infinity)
    return Math.min(timeouts.attemptTimeoutMs, executionRemainingMs);
  const remainingTotalMs = Math.floor(requestDeadlineMs - now);
  const maxFutureAttempts = maxAttempts - attemptsMade - 1;
  const healthyBackupsLeft = countReadyBackups(request, routes, cursor, maxFutureAttempts);
  return Math.min(
    executionRemainingMs,
    healthyBackupsLeft === 0 && relax
      ? remainingTotalMs
      : attemptTimeoutWithinBudget(timeouts.attemptTimeoutMs, remainingTotalMs, healthyBackupsLeft),
  );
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
  timeouts: AttemptTimeouts;
  attemptTimeoutMs: number;
  window: ReturnType<typeof planAttemptWindow>;
  lastFailedChannelId: string | undefined;
  subsidyLossAtoms: bigint;
  committedSubsidy?: CommittedSubsidyBudget | undefined;
  preparedAttempt: UpstreamRequestPlan | null;
  attemptInput: RouteInput;
  candBilling: EffectiveCustomerPrice;
  activeOutputBound: number;
  maxWaitMs: number;
  initialResult: RetryAttempt;
}): Promise<{ attemptId: string; retried: boolean; result: Response | RetryAttempt }> {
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
    window,
    lastFailedChannelId,
    subsidyLossAtoms,
    committedSubsidy,
    preparedAttempt,
    attemptInput,
    candBilling,
    activeOutputBound,
    maxWaitMs,
    initialResult,
  } = input;
  const { c, deps } = request;
  const retryWaitMs = initialResult.retryAfterMs;
  let retryStarted = false;
  let attemptId = activeAttemptId;
  try {
    const now = performance.now();
    const budgetLeft = window.executionDeadlineMs - now;
    if (
      retryWaitMs === undefined ||
      retryWaitMs <= 0 ||
      retryWaitMs > maxWaitMs ||
      budgetLeft <= retryWaitMs ||
      c.req.raw.signal.aborted
    ) {
      return { attemptId, retried: false, result: initialResult };
    }
    let effectiveDeadlineMs = window.executionDeadlineMs;
    if (Number.isFinite(window.requestDeadlineMs)) {
      const backups = countReadyBackups(
        request,
        routes,
        cursor,
        maxAttempts - attemptsMade,
        cand.channel.id,
      );
      if (backups > 0) {
        const shareMs = Math.floor((window.requestDeadlineMs - now) / (backups + 1));
        effectiveDeadlineMs = Math.min(effectiveDeadlineMs, now + shareMs);
        if (effectiveDeadlineMs - now <= retryWaitMs) {
          return { attemptId, retried: false, result: initialResult };
        }
      }
    }
    const waited = await sleepAbortable(retryWaitMs, c.req.raw.signal);
    if (!waited || resources.interrupted() || performance.now() >= effectiveDeadlineMs) {
      return { attemptId, retried: true, result: initialResult };
    }
    resources.resetChannelPermit();
    const retryChLimit = await deps.cluster.acquireRateLimit(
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
    if (!retryChLimit.ok) {
      if (retryChLimit.reason === "unavailable") {
        throw new GatewayError(
          503,
          "rate_limit_unavailable",
          "Shared channel quota is unavailable",
        );
      }
      return { attemptId, retried: true, result: initialResult };
    }
    if (retryChLimit.release) resources.setChannelLimit(retryChLimit.release);
    reservation.releaseDispatch();
    try {
      const retryReserved = reservation.reserveDispatch(
        cand,
        preparedAttempt,
        attemptInput.pluginSignal,
        effectiveDeadlineMs,
      );
      if (retryReserved) await retryReserved;
    } catch {
      reservation.releaseDispatch();
      resources.clearChannelLimit();
      return { attemptId, retried: true, result: initialResult };
    }
    if (resources.interrupted(true) || performance.now() >= effectiveDeadlineMs) {
      reservation.releaseDispatch();
      resources.clearChannelLimit();
      return { attemptId, retried: true, result: initialResult };
    }
    const nextAttemptId = fastUuid();
    const { customerAtoms, supplierAtoms } = accounting.heldLimits;
    const switched = await accounting.switchSupplier(
      { attemptId: activeAttemptId, outcome: "FAILED" },
      nextAttemptId,
      {
        candidate: cand,
        customer: candBilling,
        customerAtoms: customerAtoms.toString(),
        supplierAtoms: supplierAtoms.toString(),
      },
      effectiveDeadlineMs,
    );
    if (!switched.ok) {
      reservation.releaseDispatch();
      resources.clearChannelLimit();
      return { attemptId, retried: true, result: initialResult };
    }
    attemptId = nextAttemptId;
    const retryTimeoutMs = Math.min(
      attemptTimeoutMs,
      Math.floor(effectiveDeadlineMs - performance.now()),
    );
    if (retryTimeoutMs <= 0) {
      reservation.releaseDispatch();
      resources.clearChannelLimit();
      return { attemptId, retried: true, result: initialResult };
    }
    deps.healthCollector?.recordAttemptOutcome({
      channelId: cand.channel.id,
      model: request.model.name,
      success: false,
      inPlaceCacheRetry: true,
    });
    retryStarted = true;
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
        attemptId,
        attemptNumber: telemetry.nextAttemptNumber(),
        hasModelFallback: hasFallback,
        hasNextAttempt: attemptsMade < maxAttempts && cursor + 1 < routes.selected.length,
        connectTimeoutMs: timeouts.connectTimeoutMs,
        firstContentDeadlineRequired:
          timeouts.firstContentDeadlineRequired || effectiveDeadlineMs < window.executionDeadlineMs,
        attemptTimeoutMs: retryTimeoutMs,
        baseAttemptTimeoutMs: timeouts.attemptTimeoutMs,
        streamIdleTimeoutMs: timeouts.streamIdleTimeoutMs,
        cacheRetry: "retry",
        previousFailedChannelId: lastFailedChannelId,
        subsidyLossAtoms,
        committedSubsidy,
        preparedAttempt,
        attemptInput,
        candBilling,
        outputBound: activeOutputBound,
      },
    );
    return { attemptId, retried: true, result: retryResult };
  } finally {
    if (!retryStarted) {
      settleDeferredRateLimitCooldown(request, routes, cand.channel.id, retryWaitMs);
    }
  }
}

export function decorateGatewayResponse(
  result: Response,
  nominalOutput: number | undefined,
  activeOutputBound: number,
  didFailover: boolean,
): Response {
  const clamped = nominalOutput !== undefined && activeOutputBound < nominalOutput;
  if (!clamped && !didFailover) return result;
  const headers = new Headers(result.headers);
  if (clamped) headers.set("x-gateway-clamped-max-tokens", String(activeOutputBound));
  if (didFailover) headers.set("x-gateway-failover", "true");
  return new Response(result.body, {
    status: result.status,
    statusText: result.statusText,
    headers,
  });
}

export function recordChannelSaturated(
  request: InferenceRequest,
  telemetry: InferenceTelemetry,
  reservation: DispatchReservation,
  cand: HydratedCandidate,
  attemptId: string,
): GatewayError {
  telemetry.recordPreDispatchFailure(
    cand.channel.name,
    "channel_saturated",
    "capacity",
    reservation.timing,
    attemptId,
  );
  request.deps.healthCollector?.recordAttemptOutcome({
    channelId: cand.channel.id,
    model: request.model.name,
    success: false,
    failureKind: "channel_saturated",
  });
  return new GatewayError(
    429,
    "channel_saturated",
    "Upstream channel concurrency or RPM limit reached",
  );
}

export function recordAmbiguousRetryBlocked(request: InferenceRequest, channelId: string): void {
  request.deps.healthCollector?.recordAttemptOutcome({
    channelId,
    model: request.model.name,
    success: false,
    ambiguousRetryBlocked: true,
  });
}

export function canContinueFallbackAfterAttempt(input: {
  request: InferenceRequest;
  resources: InferenceResources;
  cand: HydratedCandidate;
  result: RetryAttempt;
}): boolean {
  const { request, resources, cand, result } = input;
  const { deps, operation, routing } = request;
  const fallbackAllowed = allowsFallback(
    {
      requireExecutionEvidence: routing.failover.requireExecutionEvidence,
      operation,
      outcome: result.outcome,
      videoAdmissionRetained: resources.videoAdmissionRetained,
      retryOnAmbiguous: cand.route.retry_policy.retry_on_ambiguous,
      estimatedInputTokens: ambiguousRetryInputTokens(
        request.stickyAffinity?.estimatedInputTokens,
        request.initialChars,
      ),
      ambiguousRetryMaxInputTokens: cand.route.retry_policy.ambiguous_retry_max_input_tokens,
    },
    () => {
      const limit = deps.config.maxAmbiguousRetriesPerMinute;
      return limit === undefined || deps.metrics.tryConsumeAmbiguousRetry(cand.channel.id, limit);
    },
  );
  if (!fallbackAllowed && result.outcome === "UNKNOWN") {
    recordAmbiguousRetryBlocked(request, cand.channel.id);
  }
  return fallbackAllowed;
}

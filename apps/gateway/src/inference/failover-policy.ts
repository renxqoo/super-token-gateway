import { GatewayError } from "@gateway/contracts";
import type { AdaptiveRoutingPolicy, MarginGuardPolicy } from "@gateway/kernel";
import type { Operation } from "@gateway/ai/values";
import type { RouteRetryPolicy } from "@gateway/ledger";
import type { GatewayConfig } from "../config.ts";
import type { AttemptOutcome } from "./attempt/host.ts";
import type { HydratedCandidate } from "../proxy-state.ts";

export type FailoverPolicy = {
  requireExecutionEvidence: boolean;
  supplierReserveLimit?: NonNullable<AdaptiveRoutingPolicy["supplier_reserve_limit"]>;
  marginGuard?: MarginGuardPolicy | undefined;
};

export type AttemptTimeouts = {
  connectTimeoutMs: number | undefined;
  attemptTimeoutMs: number;
  streamIdleTimeoutMs: number;
  routeFirstContentBudgetMs: number | undefined;
  relaxFinalAttempt: boolean;
  firstContentDeadlineRequired: boolean;
};

export type AttemptTimeoutConfig = Pick<
  GatewayConfig,
  "attemptTimeoutMs" | "connectTimeoutMs" | "defaultFirstContentTimeoutMs" | "streamIdleTimeoutMs"
>;

export const defaultRouteAttempts = 3;

function channelTimeout(
  channelRoutingPolicy: Record<string, unknown> | undefined,
  key: "connect_timeout_ms" | "first_content_timeout_ms" | "stream_idle_timeout_ms",
): number | undefined {
  const timeouts = channelRoutingPolicy?.timeouts;
  if (!timeouts || typeof timeouts !== "object" || Array.isArray(timeouts)) return undefined;
  const value = (timeouts as Record<string, unknown>)[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}

export function resolveAttemptTimeouts(
  retry: RouteRetryPolicy,
  channelRoutingPolicy: Record<string, unknown> | undefined,
  config: AttemptTimeoutConfig,
  isStream: boolean,
): AttemptTimeouts {
  const routeAttemptMs = isStream
    ? (retry.first_content_timeout_ms ?? retry.attempt_timeout_ms)
    : retry.attempt_timeout_ms;
  const attemptTimeoutMs =
    routeAttemptMs ??
    (isStream
      ? (channelTimeout(channelRoutingPolicy, "first_content_timeout_ms") ??
        config.defaultFirstContentTimeoutMs)
      : undefined) ??
    config.attemptTimeoutMs;
  const relaxFinalAttempt =
    routeAttemptMs === undefined && retry.allow_final_attempt_no_abort !== false;
  return {
    connectTimeoutMs:
      retry.connect_timeout_ms ??
      channelTimeout(channelRoutingPolicy, "connect_timeout_ms") ??
      config.connectTimeoutMs,
    attemptTimeoutMs,
    streamIdleTimeoutMs:
      retry.stream_idle_timeout_ms ??
      channelTimeout(channelRoutingPolicy, "stream_idle_timeout_ms") ??
      config.streamIdleTimeoutMs ??
      attemptTimeoutMs,
    routeFirstContentBudgetMs: retry.total_first_content_budget_ms,
    relaxFinalAttempt,
    firstContentDeadlineRequired:
      isStream && (!relaxFinalAttempt || retry.total_first_content_budget_ms !== undefined),
  };
}

export function attemptLimit(
  { requireExecutionEvidence }: FailoverPolicy,
  retry: RouteRetryPolicy,
  candidates: number,
): number {
  const configured = Math.max(1, retry.max_attempts ?? defaultRouteAttempts);
  return Math.min(candidates, requireExecutionEvidence ? Math.min(2, configured) : configured);
}

export function attemptTimeoutWithinBudget(
  routeTimeoutMs: number,
  remainingMs: number,
  healthyBackups: number,
): number {
  if (healthyBackups === 0) return Math.min(routeTimeoutMs, remainingMs);
  return Math.min(
    routeTimeoutMs,
    Math.max(Math.min(100, remainingMs), Math.floor(remainingMs / (healthyBackups + 1))),
  );
}

export function ambiguousRetryInputTokens(
  affinityEstimate: number | undefined,
  initialChars: number | undefined,
): number | undefined {
  return affinityEstimate ?? (initialChars !== undefined ? Math.ceil(initialChars / 4) : undefined);
}

export function allowsFallback(
  options: {
    requireExecutionEvidence: boolean;
    operation: Operation;
    outcome: AttemptOutcome;
    videoAdmissionRetained: boolean;
    retryOnAmbiguous: boolean | undefined;
    estimatedInputTokens?: number | undefined;
    ambiguousRetryMaxInputTokens?: number | undefined;
  },
  consumeAmbiguousRetry: () => boolean,
): boolean {
  const {
    requireExecutionEvidence,
    operation,
    outcome,
    videoAdmissionRetained,
    retryOnAmbiguous,
    estimatedInputTokens,
    ambiguousRetryMaxInputTokens,
  } = options;
  if (videoAdmissionRetained) return false;
  if (outcome === "FAILED") return true;
  if (requireExecutionEvidence || operation === "videos" || !retryOnAmbiguous) return false;
  if (
    ambiguousRetryMaxInputTokens !== undefined &&
    (estimatedInputTokens === undefined || estimatedInputTokens > ambiguousRetryMaxInputTokens)
  ) {
    return false;
  }
  return consumeAmbiguousRetry();
}

export function rejectedAttemptOutcome(
  notExecuted: boolean,
  requiresExecutionEvidence: boolean,
): AttemptOutcome {
  return notExecuted || !requiresExecutionEvidence ? "FAILED" : "UNKNOWN";
}

export function supplierReconciliation({
  route,
  channel,
}: Pick<HydratedCandidate, "route" | "channel">) {
  const providerIdHeader =
    route.adapter_overrides.reconciliation_response_id_header ??
    channel.adapter_config.reconciliation_response_id_header;
  const requiresEvidence =
    route.adapter_overrides.reconciliation_evidence_required ??
    channel.adapter_config.reconciliation_evidence_required ??
    Boolean(providerIdHeader);
  return { providerIdHeader, requiresEvidence };
}

export function enforceSupplierReserveLimit(
  { supplierReserveLimit: limit }: FailoverPolicy,
  currency: string,
  atoms: string,
): void {
  if (limit && (limit.currency !== currency || BigInt(atoms) > BigInt(limit.atoms))) {
    throw new GatewayError(
      503,
      "supplier_reserve_limit",
      "No permitted supplier reservation at the configured currency and limit",
    );
  }
}

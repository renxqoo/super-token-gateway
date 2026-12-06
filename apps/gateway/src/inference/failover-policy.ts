import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_FIRST_CONTENT_TIMEOUT_MS,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  DEFAULT_TOTAL_FIRST_CONTENT_BUDGET_MS,
  GatewayError,
} from "@gateway/contracts";
import type { AdaptiveRoutingPolicy, FallbackMarginPolicy } from "@gateway/kernel";
import type { Operation } from "@gateway/ai/values";
import type { RouteRetryPolicy } from "@gateway/ledger";
import type { GatewayConfig } from "../config.ts";
import type { AttemptOutcome } from "./attempt/host.ts";
import type { HydratedCandidate } from "../proxy-state.ts";

export type FailoverPolicy = {
  requireExecutionEvidence: boolean;
  supplierReserveLimit?: NonNullable<AdaptiveRoutingPolicy["supplier_reserve_limit"]>;
  fallbackMarginPolicy?: FallbackMarginPolicy | undefined;
  fallbackMarginPolicyExplicit?: boolean | undefined;
};

export type ResolvedChannelTimeouts = {
  connectTimeoutMs: number;
  firstContentTimeoutMs: number;
  streamIdleTimeoutMs: number;
  totalFirstContentBudgetMs: number;
  allowFinalAttemptNoAbort: boolean;
  explicitAttemptTimeout: boolean;
};

export const defaultRouteAttempts = 3;

function readPositiveNumber(
  record: Record<string, unknown> | undefined,
  key: string,
): number | undefined {
  const val = record?.[key];
  return typeof val === "number" && Number.isFinite(val) && val > 0 ? Math.floor(val) : undefined;
}

export function resolveChannelTimeouts(
  retry: RouteRetryPolicy,
  channelRoutingPolicy: Record<string, unknown> | undefined,
  config: Pick<
    GatewayConfig,
    | "attemptTimeoutMs"
    | "connectTimeoutMs"
    | "defaultFirstContentTimeoutMs"
    | "defaultTotalFirstContentBudgetMs"
    | "firstByteTimeoutMs"
    | "streamIdleTimeoutMs"
  >,
): ResolvedChannelTimeouts {
  const channelTimeouts =
    channelRoutingPolicy?.timeouts &&
    typeof channelRoutingPolicy.timeouts === "object" &&
    !Array.isArray(channelRoutingPolicy.timeouts)
      ? (channelRoutingPolicy.timeouts as Record<string, unknown>)
      : undefined;

  const connectTimeoutMs =
    retry.connect_timeout_ms ??
    readPositiveNumber(channelTimeouts, "connect_timeout_ms") ??
    config.connectTimeoutMs ??
    DEFAULT_CONNECT_TIMEOUT_MS;

  const explicitAttemptTimeout =
    retry.first_content_timeout_ms !== undefined || retry.attempt_timeout_ms !== undefined;

  const globalFirstContentDefault =
    config.defaultFirstContentTimeoutMs !== undefined
      ? Math.min(config.attemptTimeoutMs, config.defaultFirstContentTimeoutMs)
      : Math.min(config.attemptTimeoutMs, DEFAULT_FIRST_CONTENT_TIMEOUT_MS);

  const firstContentTimeoutMs =
    retry.first_content_timeout_ms ??
    retry.attempt_timeout_ms ??
    readPositiveNumber(channelTimeouts, "first_content_timeout_ms") ??
    globalFirstContentDefault;

  const streamIdleTimeoutMs =
    retry.stream_idle_timeout_ms ??
    readPositiveNumber(channelTimeouts, "stream_idle_timeout_ms") ??
    config.streamIdleTimeoutMs ??
    Math.min(config.attemptTimeoutMs, DEFAULT_STREAM_IDLE_TIMEOUT_MS);

  const totalFirstContentBudgetMs =
    retry.total_first_content_budget_ms ??
    config.firstByteTimeoutMs ??
    config.defaultTotalFirstContentBudgetMs ??
    DEFAULT_TOTAL_FIRST_CONTENT_BUDGET_MS;

  return {
    connectTimeoutMs,
    firstContentTimeoutMs,
    streamIdleTimeoutMs,
    totalFirstContentBudgetMs,
    allowFinalAttemptNoAbort: retry.allow_final_attempt_no_abort !== false,
    explicitAttemptTimeout,
  };
}

export function routeAttemptTimeoutMs(
  retry: RouteRetryPolicy,
  defaultTimeoutMs: number,
  channelRoutingPolicy?: Record<string, unknown>,
): number {
  const channelTimeouts =
    channelRoutingPolicy?.timeouts &&
    typeof channelRoutingPolicy.timeouts === "object" &&
    !Array.isArray(channelRoutingPolicy.timeouts)
      ? (channelRoutingPolicy.timeouts as Record<string, unknown>)
      : undefined;
  return (
    retry.first_content_timeout_ms ??
    retry.attempt_timeout_ms ??
    readPositiveNumber(channelTimeouts, "first_content_timeout_ms") ??
    defaultTimeoutMs
  );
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

export function allowsFallback(
  options: {
    requireExecutionEvidence: boolean;
    operation: Operation;
    outcome: AttemptOutcome;
    videoAdmissionRetained: boolean;
    retryOnAmbiguous: boolean | undefined;
    estimatedInputTokens?: number | undefined;
    ambiguousRetryMaxInputTokens?: number | undefined;
    estimatedBackupSupplierAtoms?: bigint | undefined;
    ambiguousRetryMaxCostAtoms?: string | undefined;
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
    estimatedBackupSupplierAtoms,
    ambiguousRetryMaxCostAtoms,
  } = options;
  if (videoAdmissionRetained) return false;
  if (outcome === "FAILED") return true;
  if (requireExecutionEvidence || operation === "videos" || !retryOnAmbiguous) return false;
  if (
    ambiguousRetryMaxInputTokens !== undefined &&
    estimatedInputTokens !== undefined &&
    estimatedInputTokens > ambiguousRetryMaxInputTokens
  ) {
    return false;
  }
  if (
    ambiguousRetryMaxCostAtoms !== undefined &&
    estimatedBackupSupplierAtoms !== undefined &&
    estimatedBackupSupplierAtoms > BigInt(ambiguousRetryMaxCostAtoms)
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

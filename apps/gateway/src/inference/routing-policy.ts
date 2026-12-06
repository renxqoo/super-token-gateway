import type {
  AdaptiveRoutingOperation,
  AdaptiveRoutingPolicy,
  AdaptiveRoutingProfile,
  FallbackMarginPolicy,
} from "@gateway/kernel";
import type { Operation } from "@gateway/ai/values";
import type { ModelRecord } from "@gateway/ledger";
import type { FailoverPolicy } from "./failover-policy.ts";

export type AdaptiveOrderingPolicy = Pick<
  AdaptiveRoutingPolicy,
  "mode" | "first_content_target_ms"
> & {
  requireUniformRetryPolicy: boolean;
  profile?: AdaptiveRoutingProfile | undefined;
  explorationRate?: number | undefined;
  slowStartWindowMs?: number | undefined;
  cacheAffinityMinTokens?: number | undefined;
};

export type InferenceRoutingPolicy = {
  ordering: AdaptiveOrderingPolicy | undefined;
  failover: FailoverPolicy;
};

const DEFAULT_ADAPTIVE_OPERATIONS: ReadonlySet<Operation> = new Set<AdaptiveRoutingOperation>([
  "chat",
  "responses",
  "messages",
  "gemini",
]);

const defaultFallbackMarginPolicy: FallbackMarginPolicy = {
  default_mode: "no_loss",
};

const defaultOrdering: AdaptiveOrderingPolicy = {
  mode: "active",
  first_content_target_ms: 1500,
  requireUniformRetryPolicy: true,
  profile: "balanced",
  explorationRate: 0.02,
  slowStartWindowMs: 60_000,
  cacheAffinityMinTokens: 1024,
};

const baselinePolicy: InferenceRoutingPolicy = {
  ordering: undefined,
  failover: { requireExecutionEvidence: false },
};

const weightedConversationalPolicy: InferenceRoutingPolicy = {
  ordering: defaultOrdering,
  failover: {
    requireExecutionEvidence: false,
    fallbackMarginPolicy: defaultFallbackMarginPolicy,
    fallbackMarginPolicyExplicit: false,
  },
};

export function resolveInferenceRoutingPolicy(
  model: Pick<ModelRecord, "routing_strategy" | "adaptive_routing">,
  operation: Operation,
): InferenceRoutingPolicy {
  if (model.adaptive_routing === false) return baselinePolicy;
  const configured = model.adaptive_routing;
  if (!configured) {
    if (model.routing_strategy === "WEIGHTED" && DEFAULT_ADAPTIVE_OPERATIONS.has(operation)) {
      return weightedConversationalPolicy;
    }
    return baselinePolicy;
  }
  const supportedOps = configured.operations;
  if (!supportedOps.includes(operation as AdaptiveRoutingOperation)) return baselinePolicy;
  const requireExecutionEvidence = configured.execution_policy === "protected";
  return {
    ordering: {
      mode: configured.mode,
      first_content_target_ms: configured.first_content_target_ms,
      requireUniformRetryPolicy: !requireExecutionEvidence,
      profile: configured.profile ?? "balanced",
      explorationRate: configured.exploration_rate ?? 0.02,
      slowStartWindowMs: configured.slow_start_window_ms ?? 60_000,
      cacheAffinityMinTokens: configured.cache_affinity_min_tokens ?? 1024,
    },
    failover: {
      requireExecutionEvidence,
      ...(configured.supplier_reserve_limit
        ? { supplierReserveLimit: configured.supplier_reserve_limit }
        : {}),
      fallbackMarginPolicy: configured.fallback_margin_policy ?? defaultFallbackMarginPolicy,
      fallbackMarginPolicyExplicit: configured.fallback_margin_policy !== undefined,
    },
  };
}

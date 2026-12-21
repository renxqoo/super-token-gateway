import { parseDecimalToAtoms } from "./money.ts";
import type {
  AdaptiveRoutingOperation,
  AdaptiveRoutingPolicy,
  AdaptiveRoutingPresetAlias,
  AdaptiveRoutingPresetId,
  AdaptiveRoutingProfile,
  FallbackMarginMode,
  FallbackMarginPolicy,
} from "./values.ts";

export const CHANNEL_FAILURE_KINDS = [
  "connect_error",
  "supplier_funding_failed",
  "upstream_quota_depleted",
  "auth_error",
  "rate_limited_429",
  "channel_saturated",
  "upstream_5xx",
  "logical_stream_error",
  "first_content_timeout",
  "stream_interrupted",
] as const;

export const NON_CHANNEL_FAILURE_KINDS = [
  "client_error",
  "client_aborted",
  "customer_budget_rejected",
  "moderation_blocked",
] as const;

export type ChannelHealthFailureKind = (typeof CHANNEL_FAILURE_KINDS)[number];
export type NonChannelFailureKind = (typeof NON_CHANNEL_FAILURE_KINDS)[number];
export type RequestFailureKind = ChannelHealthFailureKind | NonChannelFailureKind;

export const TTFT_BUCKET_BOUNDS_MS = [
  200, 500, 1000, 2000, 3000, 5000, 10000, 20000, 30000, 45000, 60000, 90000, 120000,
] as const;

export const TTFT_BUCKET_COUNT = TTFT_BUCKET_BOUNDS_MS.length + 1;

export function emptyTtftBuckets(): number[] {
  return Array.from({ length: TTFT_BUCKET_COUNT }, () => 0);
}

export function ttftBucketIndex(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  for (let i = 0; i < TTFT_BUCKET_BOUNDS_MS.length; i++) {
    if (ms <= TTFT_BUCKET_BOUNDS_MS[i]!) return i;
  }
  return TTFT_BUCKET_BOUNDS_MS.length;
}

export function mergeTtftBuckets(target: number[], source: readonly number[]): number[] {
  const out = target.length === TTFT_BUCKET_COUNT ? target : emptyTtftBuckets();
  for (let i = 0; i < TTFT_BUCKET_COUNT; i++) {
    out[i] = (out[i] ?? 0) + (source[i] ?? 0);
  }
  return out;
}

export function estimateTtftQuantileMs(counts: readonly number[], quantile: number): number | null {
  let total = 0;
  for (let i = 0; i < TTFT_BUCKET_COUNT; i++) {
    total += counts[i] ?? 0;
  }
  if (total <= 0) return null;
  const clamped = Math.min(1, Math.max(0, quantile));
  const rank = clamped * total;
  let cumulative = 0;
  for (let i = 0; i < TTFT_BUCKET_COUNT; i++) {
    const bucketCount = counts[i] ?? 0;
    const prev = cumulative;
    cumulative += bucketCount;
    if (cumulative >= rank && bucketCount > 0) {
      const lower = i === 0 ? 0 : TTFT_BUCKET_BOUNDS_MS[i - 1]!;
      const upper =
        i < TTFT_BUCKET_BOUNDS_MS.length
          ? TTFT_BUCKET_BOUNDS_MS[i]!
          : TTFT_BUCKET_BOUNDS_MS[TTFT_BUCKET_BOUNDS_MS.length - 1]! * 1.5;
      const fraction = Math.min(1, Math.max(0, (rank - prev) / bucketCount));
      return Math.round(lower + (upper - lower) * fraction);
    }
  }
  return TTFT_BUCKET_BOUNDS_MS[TTFT_BUCKET_BOUNDS_MS.length - 1]!;
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const MASK_53 = (1n << 53n) - 1n;
const INV_2_53 = 1 / 9007199254740992;

export function hashString64(input: string): bigint {
  let h = FNV_OFFSET;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h ^= BigInt(code & 0xff);
    h = (h * FNV_PRIME) & MASK_64;
    if (code > 0xff) {
      h ^= BigInt((code >>> 8) & 0xff);
      h = (h * FNV_PRIME) & MASK_64;
    }
  }
  h ^= h >> 30n;
  h = (h * 0xbf58476d1ce4e5b9n) & MASK_64;
  h ^= h >> 27n;
  h = (h * 0x94d049bb133111ebn) & MASK_64;
  h ^= h >> 31n;
  return h;
}

export function hashStringHex16(input: string): string {
  return hashString64(input).toString(16).padStart(16, "0");
}

export function weightedHrwRank<T extends { id: string; weight: number }>(
  affinityKey: string,
  candidates: readonly T[],
): T[] {
  if (candidates.length <= 1) return [...candidates];
  const scored = candidates.map((candidate) => {
    const h = hashString64(`${affinityKey}\0${candidate.id}`);
    const uniform = (Number(h & MASK_53) + 1) * INV_2_53;
    const w = candidate.weight > 0 ? candidate.weight : 0.0001;
    const score = -Math.log(uniform) / w;
    return { candidate, score };
  });
  scored.sort((a, b) => a.score - b.score || (a.candidate.id < b.candidate.id ? -1 : 1));
  return scored.map((entry) => entry.candidate);
}

export function routingProfileExponents(profile: AdaptiveRoutingProfile = "balanced"): {
  cost: number;
  experience: number;
  health: number;
} {
  switch (profile) {
    case "cost_first":
      return { cost: 2.0, experience: 0.6, health: 1.2 };
    case "experience_first":
      return { cost: 0.5, experience: 2.0, health: 1.5 };
    case "availability_first":
      return { cost: 0.4, experience: 0.8, health: 2.5 };
    case "balanced":
      return { cost: 1.0, experience: 1.0, health: 1.0 };
  }
}

export function slowStartWeightFactor(
  elapsedMs: number,
  windowMs: number,
  minWeight = 0.1,
  aggression = 1.0,
): number {
  if (windowMs <= 0 || elapsedMs >= windowMs) return 1;
  const clampedElapsed = Math.max(0, elapsedMs);
  const ratio = clampedElapsed / windowMs;
  const power = aggression > 0 ? 1 / aggression : 1;
  return Math.min(1, Math.max(minWeight, ratio ** power));
}

export function adaptiveHeaderGraceMs(
  p90TtftMs: number | null | undefined,
  firstContentTimeoutMs: number,
): number {
  const base =
    p90TtftMs !== null && p90TtftMs !== undefined && Number.isFinite(p90TtftMs) && p90TtftMs > 0
      ? Math.round(p90TtftMs * 1.5)
      : 10_000;
  const bounded = Math.min(15_000, Math.max(5_000, base));
  return Math.max(100, Math.min(bounded, Math.floor(firstContentTimeoutMs * 0.8)));
}

export type ResolvedFallbackMarginRule = {
  mode: FallbackMarginMode;
  maxLossBps: number;
  maxLossPerRequestAtoms: bigint | null;
  maxLossPerHourAtoms: bigint | null;
  currency: string | null;
};

export function resolveFallbackMarginRule(
  policy: FallbackMarginPolicy | undefined,
  customerGroupId: string | null | undefined,
): ResolvedFallbackMarginRule {
  if (!policy) {
    return {
      mode: "no_loss",
      maxLossBps: 0,
      maxLossPerRequestAtoms: null,
      maxLossPerHourAtoms: null,
      currency: null,
    };
  }
  const override =
    customerGroupId && policy.customer_group_overrides
      ? policy.customer_group_overrides[customerGroupId]
      : undefined;
  const mode = override?.mode ?? policy.default_mode;
  const maxLossBps = override?.max_loss_bps ?? policy.max_loss_bps ?? 0;
  const rawPerReq = override?.max_loss_per_request_atoms ?? policy.max_loss_per_request_atoms;
  const rawPerHour = override?.max_loss_per_hour_atoms ?? policy.max_loss_per_hour_atoms;
  return {
    mode,
    maxLossBps,
    maxLossPerRequestAtoms: rawPerReq !== undefined ? BigInt(rawPerReq) : null,
    maxLossPerHourAtoms: rawPerHour !== undefined ? BigInt(rawPerHour) : null,
    currency: policy.currency ?? null,
  };
}

export function computeFallbackExpectedLoss(
  estimatedCustomerAtoms: bigint,
  estimatedSupplierAtoms: bigint,
): bigint {
  return estimatedSupplierAtoms > estimatedCustomerAtoms
    ? estimatedSupplierAtoms - estimatedCustomerAtoms
    : 0n;
}

export type FallbackMarginDecision =
  | { allowed: true; expectedLossAtoms: bigint; consumesSubsidy: boolean }
  | {
      allowed: false;
      expectedLossAtoms: bigint;
      reason: "no_loss_exceeded" | "per_request_subsidy_exceeded" | "hourly_subsidy_exceeded";
    };

export function evaluateFallbackMargin(input: {
  rule: ResolvedFallbackMarginRule;
  estimatedCustomerAtoms: bigint;
  estimatedSupplierAtoms: bigint;
  currentHourLossAtoms?: bigint;
}): FallbackMarginDecision {
  const expectedLoss = computeFallbackExpectedLoss(
    input.estimatedCustomerAtoms,
    input.estimatedSupplierAtoms,
  );
  if (expectedLoss === 0n) {
    return { allowed: true, expectedLossAtoms: 0n, consumesSubsidy: false };
  }
  const { rule } = input;
  if (rule.mode === "availability_first") {
    return { allowed: true, expectedLossAtoms: expectedLoss, consumesSubsidy: false };
  }
  if (rule.mode === "no_loss") {
    const allowedBpsLoss =
      rule.maxLossBps > 0 ? (input.estimatedCustomerAtoms * BigInt(rule.maxLossBps)) / 10_000n : 0n;
    if (expectedLoss <= allowedBpsLoss) {
      return { allowed: true, expectedLossAtoms: expectedLoss, consumesSubsidy: false };
    }
    return { allowed: false, expectedLossAtoms: expectedLoss, reason: "no_loss_exceeded" };
  }
  if (expectedLoss > (rule.maxLossPerRequestAtoms ?? 0n)) {
    return {
      allowed: false,
      expectedLossAtoms: expectedLoss,
      reason: "per_request_subsidy_exceeded",
    };
  }
  const used = input.currentHourLossAtoms ?? 0n;
  if (used + expectedLoss > (rule.maxLossPerHourAtoms ?? 0n)) {
    return {
      allowed: false,
      expectedLossAtoms: expectedLoss,
      reason: "hourly_subsidy_exceeded",
    };
  }
  return { allowed: true, expectedLossAtoms: expectedLoss, consumesSubsidy: true };
}

export function computeSampleQuantile(samples: readonly number[], quantile: number): number | null {
  const finite: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]!;
    if (Number.isFinite(v)) finite.push(v);
  }
  if (finite.length === 0) return null;
  finite.sort((a, b) => a - b);
  if (finite.length === 1) return finite[0]!;
  const q = Math.min(1, Math.max(0, quantile));
  const pos = q * (finite.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return finite[lo]!;
  return finite[lo]! + (finite[hi]! - finite[lo]!) * (pos - lo);
}

export function capacityHeadroomFactor(utilization: number): number {
  if (!Number.isFinite(utilization) || utilization <= 0.5) return 1;
  if (utilization >= 1) return 0;
  const excess = (utilization - 0.5) / 0.5;
  return Math.max(0.05, (1 - excess) ** 1.5);
}

const DEFAULT_ADAPTIVE_OPERATIONS: [AdaptiveRoutingOperation, ...AdaptiveRoutingOperation[]] = [
  "chat",
  "responses",
  "messages",
  "gemini",
];

const PRESET_ALIAS_MAP: Record<AdaptiveRoutingPresetAlias, AdaptiveRoutingPresetId> = {
  agent_cache_shield: "agent_cache_shield",
  balanced: "agent_cache_shield",
  strict_margin: "strict_margin",
  profit_first: "strict_margin",
  vip_availability: "vip_availability",
  sla_first: "vip_availability",
  observe_pilot: "observe_pilot",
};

export const ADAPTIVE_ROUTING_PRESET_POLICIES: Record<
  AdaptiveRoutingPresetId,
  Omit<AdaptiveRoutingPolicy, "operations">
> = {
  agent_cache_shield: {
    mode: "active",
    execution_policy: "protected",
    profile: "balanced",
    first_content_target_ms: 2000,
    cache_affinity_min_tokens: 4096,
    fallback_margin_policy: {
      default_mode: "budgeted_subsidy",
      currency: "USD",
      max_loss_per_request_atoms: parseDecimalToAtoms("0.05", { currency: "USD" }),
      max_loss_per_hour_atoms: parseDecimalToAtoms("20", { currency: "USD" }),
    },
  },
  strict_margin: {
    mode: "active",
    execution_policy: "protected",
    profile: "cost_first",
    first_content_target_ms: 1500,
    fallback_margin_policy: {
      default_mode: "no_loss",
    },
  },
  vip_availability: {
    mode: "active",
    execution_policy: "protected",
    profile: "availability_first",
    first_content_target_ms: 1500,
    cache_affinity_min_tokens: 4096,
    fallback_margin_policy: {
      default_mode: "availability_first",
    },
  },
  observe_pilot: {
    mode: "observe",
    execution_policy: "protected",
    profile: "balanced",
    first_content_target_ms: 1500,
  },
};

export function canonicalAdaptiveRoutingPresetId(
  preset: AdaptiveRoutingPresetAlias,
): AdaptiveRoutingPresetId {
  return PRESET_ALIAS_MAP[preset];
}

export type AdaptiveRoutingPresetOverrides = {
  [K in keyof AdaptiveRoutingPolicy]?: AdaptiveRoutingPolicy[K] | undefined;
};

export function expandAdaptiveRoutingPreset(
  preset: AdaptiveRoutingPresetAlias,
  overrides: AdaptiveRoutingPresetOverrides = {},
): AdaptiveRoutingPolicy {
  const base = ADAPTIVE_ROUTING_PRESET_POLICIES[PRESET_ALIAS_MAP[preset]];
  const fallbackMarginPolicy =
    overrides.fallback_margin_policy !== undefined
      ? overrides.fallback_margin_policy
      : base.fallback_margin_policy
        ? { ...base.fallback_margin_policy }
        : undefined;
  const cacheAffinity =
    overrides.cache_affinity_min_tokens !== undefined
      ? overrides.cache_affinity_min_tokens
      : base.cache_affinity_min_tokens;
  const profile = overrides.profile ?? base.profile;
  return {
    operations: overrides.operations
      ? ([...overrides.operations] as [AdaptiveRoutingOperation, ...AdaptiveRoutingOperation[]])
      : ([...DEFAULT_ADAPTIVE_OPERATIONS] as [
          AdaptiveRoutingOperation,
          ...AdaptiveRoutingOperation[],
        ]),
    mode: overrides.mode ?? base.mode,
    execution_policy: overrides.execution_policy ?? base.execution_policy,
    first_content_target_ms: overrides.first_content_target_ms ?? base.first_content_target_ms,
    ...(profile !== undefined ? { profile } : {}),
    ...(overrides.exploration_rate !== undefined
      ? { exploration_rate: overrides.exploration_rate }
      : {}),
    ...(overrides.slow_start_window_ms !== undefined
      ? { slow_start_window_ms: overrides.slow_start_window_ms }
      : {}),
    ...(cacheAffinity !== undefined ? { cache_affinity_min_tokens: cacheAffinity } : {}),
    ...(overrides.supplier_reserve_limit !== undefined
      ? { supplier_reserve_limit: overrides.supplier_reserve_limit }
      : {}),
    ...(fallbackMarginPolicy !== undefined ? { fallback_margin_policy: fallbackMarginPolicy } : {}),
    ...(overrides.context_window_fallbacks !== undefined
      ? { context_window_fallbacks: overrides.context_window_fallbacks }
      : {}),
    ...(overrides.content_policy_fallbacks !== undefined
      ? { content_policy_fallbacks: overrides.content_policy_fallbacks }
      : {}),
  };
}

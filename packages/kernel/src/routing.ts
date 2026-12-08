import { parseDecimalToAtoms } from "./money.ts";
import type {
  AdaptiveRoutingOperation,
  AdaptiveRoutingPolicy,
  AdaptiveRoutingPresetAlias,
  AdaptiveRoutingPresetId,
  MarginGuardMode,
  MarginGuardPolicy,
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

const TWO_POW_53 = 9007199254740992;

function hashString53(input: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

export function hashStringHex(input: string): string {
  return hashString53(input).toString(16).padStart(14, "0");
}

export function weightedHrwRank<T extends { id: string; weight: number }>(
  affinityKey: string,
  candidates: readonly T[],
): T[] {
  const eligible = candidates.filter(
    (candidate) => Number.isFinite(candidate.weight) && candidate.weight > 0,
  );
  if (eligible.length <= 1) return eligible;
  const scored = eligible.map((candidate) => {
    const uniform = (hashString53(`${affinityKey}\0${candidate.id}`) + 1) / TWO_POW_53;
    const score = -Math.log(uniform) / candidate.weight;
    return { candidate, score };
  });
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      (a.candidate.id < b.candidate.id ? -1 : a.candidate.id > b.candidate.id ? 1 : 0),
  );
  return scored.map((entry) => entry.candidate);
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

export type ResolvedMarginGuardRule = {
  mode: MarginGuardMode;
  maxLossBps: number;
  maxLossPerRequestAtoms: bigint | null;
  maxLossPerHourAtoms: bigint | null;
  currency: string | null;
};

export function resolveMarginGuardRule(
  policy: MarginGuardPolicy,
  customerGroupId: string | null | undefined,
): ResolvedMarginGuardRule {
  const override =
    customerGroupId && policy.customer_group_overrides
      ? policy.customer_group_overrides[customerGroupId]
      : undefined;
  const rawPerReq = override?.max_loss_per_request_atoms ?? policy.max_loss_per_request_atoms;
  const rawPerHour = override?.max_loss_per_hour_atoms ?? policy.max_loss_per_hour_atoms;
  return {
    mode: override?.mode ?? policy.default_mode,
    maxLossBps: override?.max_loss_bps ?? policy.max_loss_bps ?? 0,
    maxLossPerRequestAtoms: rawPerReq !== undefined ? BigInt(rawPerReq) : null,
    maxLossPerHourAtoms: rawPerHour !== undefined ? BigInt(rawPerHour) : null,
    currency: policy.currency ?? null,
  };
}

export type MarginGuardDecision =
  | { allowed: true; expectedLossAtoms: bigint }
  | {
      allowed: false;
      expectedLossAtoms: bigint;
      reason: "no_loss_exceeded" | "per_request_subsidy_exceeded";
    };

export function evaluateMarginGuard(input: {
  rule: ResolvedMarginGuardRule;
  estimatedCustomerAtoms: bigint;
  estimatedSupplierAtoms: bigint;
}): MarginGuardDecision {
  const { rule, estimatedCustomerAtoms, estimatedSupplierAtoms } = input;
  const expectedLoss =
    estimatedSupplierAtoms > estimatedCustomerAtoms
      ? estimatedSupplierAtoms - estimatedCustomerAtoms
      : 0n;
  if (expectedLoss === 0n || rule.mode === "availability_first") {
    return { allowed: true, expectedLossAtoms: expectedLoss };
  }
  if (rule.mode === "no_loss") {
    const allowedBpsLoss =
      rule.maxLossBps > 0 ? (estimatedCustomerAtoms * BigInt(rule.maxLossBps)) / 10_000n : 0n;
    return expectedLoss <= allowedBpsLoss
      ? { allowed: true, expectedLossAtoms: expectedLoss }
      : { allowed: false, expectedLossAtoms: expectedLoss, reason: "no_loss_exceeded" };
  }
  if (rule.maxLossPerRequestAtoms !== null && expectedLoss > rule.maxLossPerRequestAtoms) {
    return {
      allowed: false,
      expectedLossAtoms: expectedLoss,
      reason: "per_request_subsidy_exceeded",
    };
  }
  return { allowed: true, expectedLossAtoms: expectedLoss };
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
    first_content_target_ms: 2000,
    cache_affinity_min_tokens: 4096,
    margin_guard: {
      default_mode: "budgeted_subsidy",
      max_loss_per_request_atoms: parseDecimalToAtoms("0.05"),
      max_loss_per_hour_atoms: parseDecimalToAtoms("20"),
    },
  },
  strict_margin: {
    mode: "active",
    execution_policy: "protected",
    first_content_target_ms: 1500,
    margin_guard: {
      default_mode: "no_loss",
    },
  },
  vip_availability: {
    mode: "active",
    execution_policy: "protected",
    first_content_target_ms: 1500,
    cache_affinity_min_tokens: 4096,
    margin_guard: {
      default_mode: "availability_first",
    },
  },
  observe_pilot: {
    mode: "observe",
    execution_policy: "protected",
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
  const marginGuard =
    overrides.margin_guard !== undefined
      ? overrides.margin_guard
      : base.margin_guard
        ? { ...base.margin_guard }
        : undefined;
  const cacheAffinity =
    overrides.cache_affinity_min_tokens !== undefined
      ? overrides.cache_affinity_min_tokens
      : base.cache_affinity_min_tokens;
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
    ...(cacheAffinity !== undefined ? { cache_affinity_min_tokens: cacheAffinity } : {}),
    ...(overrides.supplier_reserve_limit !== undefined
      ? { supplier_reserve_limit: overrides.supplier_reserve_limit }
      : {}),
    ...(marginGuard !== undefined ? { margin_guard: marginGuard } : {}),
    ...(overrides.context_window_fallbacks !== undefined
      ? { context_window_fallbacks: overrides.context_window_fallbacks }
      : {}),
    ...(overrides.content_policy_fallbacks !== undefined
      ? { content_policy_fallbacks: overrides.content_policy_fallbacks }
      : {}),
  };
}

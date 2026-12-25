import { DomainError } from "../errors.ts";
import { completeCacheWriteUsage } from "../validation.ts";
import type { Dimension, Usage } from "@gateway/ai/values";
import type { CompiledCliffTier, CompiledProgressiveBand, CompiledRateCard } from "./compiler.ts";
import { compileSnapshot } from "./compile-snapshot.ts";
import type { ExactRational, PricingSnapshot } from "./types.ts";

export function computeCliffDriverSum(
  usage: Usage,
  driver: readonly Dimension[],
  hasAggregateCacheWrite: boolean,
): bigint {
  let aggregate: bigint | undefined;
  if (hasAggregateCacheWrite) {
    const { cache_write_tokens, cache_write_5m_tokens, cache_write_1h_tokens } = usage;
    if (cache_write_tokens !== undefined) {
      aggregate = BigInt(cache_write_tokens);
    } else if (cache_write_5m_tokens !== undefined && cache_write_1h_tokens !== undefined) {
      aggregate = BigInt(cache_write_5m_tokens) + BigInt(cache_write_1h_tokens);
    }
  }
  let sum = 0n;
  for (const dim of driver) {
    if (aggregate !== undefined) {
      if (dim === "cache_write_tokens") {
        sum += aggregate;
        continue;
      }
      if (dim === "cache_write_5m_tokens" || dim === "cache_write_1h_tokens") continue;
    }
    const raw = usage[dim];
    if (raw !== undefined) sum += BigInt(raw);
  }
  return sum;
}

export function selectCliffTierIndex(card: CompiledRateCard, usage: Usage): number | null {
  if (!card.cliff) return null;
  const driverSum = computeCliffDriverSum(
    usage,
    card.cliff.driver,
    card.cliff.hasAggregateCacheWrite,
  );
  let matched = 0;
  const tiers = card.cliff.tiers;
  for (let i = 0; i < tiers.length; i++) {
    if (driverSum >= tiers[i]!.minDriver) matched = i;
    else break;
  }
  return matched;
}

function hasPositiveProgressiveRate(
  bands: readonly CompiledProgressiveBand[] | undefined,
): boolean {
  if (!bands) return false;
  for (let i = 0; i < bands.length; i++) {
    if (bands[i]!.rate.numerator > 0n) return true;
  }
  return false;
}

function isDimensionPricedPositive(
  dim: Dimension,
  activeRates: Partial<Record<Dimension, ExactRational>>,
  progressive: Partial<Record<Dimension, readonly CompiledProgressiveBand[]>>,
  cliffOverrides?: Partial<Record<Dimension, ExactRational>>,
): boolean {
  if (cliffOverrides?.[dim] !== undefined) {
    return cliffOverrides[dim]!.numerator > 0n;
  }
  if (progressive[dim] !== undefined) {
    return hasPositiveProgressiveRate(progressive[dim]);
  }
  const rate = activeRates[dim];
  return rate !== undefined && rate.numerator > 0n;
}

function requiredTokenGapMask(
  usage: Usage,
  card: CompiledRateCard,
  tier: CompiledCliffTier | null,
): number {
  const priced = (dim: Dimension) =>
    isDimensionPricedPositive(dim, card.rates, card.progressive, tier?.rates);
  const reasoningRate = tier?.reasoningRate ?? card.reasoningRate;
  return (
    (usage.input_tokens === undefined && priced("input_tokens") ? 1 : 0) |
    (usage.output_tokens === undefined && (priced("output_tokens") || reasoningRate?.numerator)
      ? 2
      : 0)
  );
}

export function hasRequiredTokenCounts(
  usage: Usage,
  card: CompiledRateCard,
  tier: CompiledCliffTier | null,
): boolean {
  return requiredTokenGapMask(usage, card, tier) === 0;
}

export function withTtlCliffEvidence(usage: Usage, card: CompiledRateCard): Usage {
  const cliff = card.cliff;
  if (!cliff?.hasTtlCacheWrite || cliff.hasAggregateCacheWrite) return usage;
  let complete = usage;
  for (const dim of cliff.driver) {
    if (dim !== "cache_write_5m_tokens" && dim !== "cache_write_1h_tokens") continue;
    if (complete[dim] !== undefined) continue;
    const total = complete.cache_write_tokens;
    const other =
      complete[dim === "cache_write_5m_tokens" ? "cache_write_1h_tokens" : "cache_write_5m_tokens"];
    if (total === "0") {
      complete = { ...complete, [dim]: "0" };
    } else if (total !== undefined && other !== undefined) {
      complete = { ...complete, [dim]: (BigInt(total) - BigInt(other)).toString() };
    } else {
      throw new DomainError(
        "invalid_upstream_usage",
        "Upstream omitted cache write usage required by pricing",
      );
    }
  }
  return complete;
}

export function hasCliffDimensionEvidence(
  usage: Usage,
  dim: Dimension,
  requireCacheEvidence: boolean,
  hasAggregateCacheWrite: boolean,
): boolean {
  if (usage[dim] !== undefined) return true;
  if (dim === "cache_write_tokens") {
    const reported5m = usage.cache_write_5m_tokens !== undefined;
    const reported1h = usage.cache_write_1h_tokens !== undefined;
    return (reported5m && reported1h) || (!requireCacheEvidence && !reported5m && !reported1h);
  }
  if (dim === "cache_write_5m_tokens" || dim === "cache_write_1h_tokens") {
    return hasAggregateCacheWrite;
  }
  return dim === "cached_input_tokens" && !requireCacheEvidence;
}

export function hasCliffDriverEvidence(
  usage: Usage,
  card: CompiledRateCard,
  requireCacheEvidence: boolean,
): boolean {
  const cliff = card.cliff;
  return (
    !cliff ||
    cliff.driver.every((dim) =>
      hasCliffDimensionEvidence(usage, dim, requireCacheEvidence, cliff.hasAggregateCacheWrite),
    )
  );
}

function snapshotTokenGapMask(card: CompiledRateCard, usage: Usage): number | undefined {
  if (card.cliff) {
    try {
      usage = withTtlCliffEvidence(usage, card);
      if (!hasCliffDriverEvidence(usage, card, false)) return undefined;
    } catch {
      return undefined;
    }
  }
  const tier = selectCliffTierIndex(card, usage);
  return requiredTokenGapMask(usage, card, tier === null ? null : card.cliff!.tiers[tier]!);
}

export function hasRequiredSnapshotTokenUsage(snapshot: PricingSnapshot, usage: Usage): boolean {
  const compiled = compileSnapshot(snapshot);
  if (compiled.card.formula !== null) return true;
  return snapshotTokenGapMask(compiled.card, usage) === 0;
}

export function missingSnapshotUsageDimensions(
  snapshot: PricingSnapshot,
  usage: Usage,
): Dimension[] {
  const { card } = compileSnapshot(snapshot);
  if (card.formula !== null) return [];
  const mask = snapshotTokenGapMask(card, usage);
  if (mask === undefined && card.cliff) {
    const cliff = card.cliff;
    return cliff.driver.filter(
      (dim) => !hasCliffDimensionEvidence(usage, dim, false, cliff.hasAggregateCacheWrite),
    );
  }
  const missing: Dimension[] = [];
  if ((mask ?? 0) & 1) missing.push("input_tokens");
  if ((mask ?? 0) & 2) missing.push("output_tokens");
  return missing;
}

export function checkCacheWriteCompleteness(
  usage: Usage,
  activeRates: Partial<Record<Dimension, ExactRational>>,
  progressive: Partial<Record<Dimension, readonly CompiledProgressiveBand[]>>,
  cliffOverrides?: Partial<Record<Dimension, ExactRational>>,
): Usage {
  return completeCacheWriteUsage(
    usage,
    isDimensionPricedPositive("cache_write_tokens", activeRates, progressive, cliffOverrides),
    isDimensionPricedPositive("cache_write_5m_tokens", activeRates, progressive, cliffOverrides),
    isDimensionPricedPositive("cache_write_1h_tokens", activeRates, progressive, cliffOverrides),
  );
}

export function hasRatedDimensionUsage(
  usage: Usage,
  card: CompiledRateCard,
  activeRates: Partial<Record<Dimension, ExactRational>>,
  cliffTier: CompiledCliffTier | null,
  requireCacheEvidence: boolean,
): boolean {
  const reasoningRate = cliffTier?.reasoningRate ?? card.reasoningRate;
  if (
    reasoningRate !== null &&
    usage.output_tokens !== "0" &&
    (reasoningRate.numerator > 0n ||
      isDimensionPricedPositive(
        "output_tokens",
        activeRates,
        card.progressive,
        cliffTier?.rates,
      )) &&
    (usage.output_tokens === undefined || usage.reasoning_tokens === undefined)
  ) {
    return false;
  }
  for (const dim of card.activeDimensions) {
    if (usage[dim] !== undefined || dim === "cache_write_12h_tokens") continue;
    if (
      !requireCacheEvidence &&
      (dim === "cached_input_tokens" ||
        dim === "cache_write_tokens" ||
        dim === "cache_write_5m_tokens" ||
        dim === "cache_write_1h_tokens")
    ) {
      continue;
    }
    if (
      usage.cache_write_tokens === "0" &&
      (dim === "cache_write_5m_tokens" || dim === "cache_write_1h_tokens")
    ) {
      continue;
    }
    if (isDimensionPricedPositive(dim, activeRates, card.progressive, cliffTier?.rates)) {
      return false;
    }
  }
  return true;
}

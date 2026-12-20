import { DomainError } from "./errors.ts";
import { cacheWritePartitionMatches, count, dimensions, type Usage } from "@gateway/ai/values";
import type { Pricing } from "./values.ts";

const pricedDimensions = new Set<string>(dimensions);

function isExactCount(value: string): boolean {
  return count(value) !== undefined;
}

function isDecimalDurationString(value: string): boolean {
  const dot = value.indexOf(".");
  if (dot < 0) return isExactCount(value);
  if (!isExactCount(value.slice(0, dot))) return false;
  const fLen = value.length - dot - 1;
  if (fLen === 0 || fLen > 18) return false;
  for (let i = dot + 1; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

export function completeCacheWriteUsage(
  usage: Usage,
  aggregatePriced: boolean,
  fiveMinutesPriced: boolean,
  oneHourPriced: boolean,
): Usage {
  const total = usage.cache_write_tokens;
  const write5m = usage.cache_write_5m_tokens;
  const write1h = usage.cache_write_1h_tokens;
  if (!cacheWritePartitionMatches(total, write5m, write1h, usage.cache_write_12h_tokens)) {
    throw new DomainError("usage_alias_conflict", "Provider cache write partitions disagree");
  }
  if (total === "0" || (total === undefined && write5m === undefined && write1h === undefined))
    return usage;

  const needsTotal = aggregatePriced && total === undefined;
  if (
    (needsTotal && (write5m === undefined || write1h === undefined)) ||
    (fiveMinutesPriced && write5m === undefined) ||
    (oneHourPriced && write1h === undefined)
  ) {
    throw new DomainError(
      "invalid_upstream_usage",
      "Upstream omitted cache write usage required by pricing",
    );
  }
  if (needsTotal && write5m !== undefined && write1h !== undefined) {
    return { ...usage, cache_write_tokens: (BigInt(write5m) + BigInt(write1h)).toString() };
  }
  return usage;
}

export function partitionLongCacheWrites(usage: Usage): Usage {
  if (usage.cache_write_12h_tokens === undefined || usage.cache_write_12h_tokens === "0")
    return usage;
  if (usage.cache_write_tokens === undefined)
    throw new DomainError("invalid_upstream_usage", "Missing total cache writes for 12h usage");
  return {
    ...usage,
    cache_write_tokens: (
      BigInt(usage.cache_write_tokens) - BigInt(usage.cache_write_12h_tokens)
    ).toString(),
  };
}

export function validateUsage(usage: Usage): void {
  const obj = usage as Record<string, unknown>;
  for (const key in obj) {
    if (!Object.hasOwn(obj, key)) continue;
    const value = obj[key];
    if (key !== "reasoning_tokens" && !pricedDimensions.has(key))
      throw new TypeError("Unknown usage dimension");
    const decimal = key === "audio_seconds" || key === "video_seconds";
    if (
      typeof value !== "string" ||
      !(decimal ? isDecimalDurationString(value) : isExactCount(value))
    )
      throw new TypeError("Usage counters must be exact nonnegative integers or decimal durations");
  }
  if (
    (usage.cache_write_tokens !== undefined ||
      usage.cache_write_5m_tokens !== undefined ||
      usage.cache_write_1h_tokens !== undefined) &&
    !cacheWritePartitionMatches(
      usage.cache_write_tokens,
      usage.cache_write_5m_tokens,
      usage.cache_write_1h_tokens,
      usage.cache_write_12h_tokens,
    )
  )
    throw new TypeError("Provider cache write partitions disagree");
  if (
    usage.reasoning_tokens !== undefined &&
    usage.output_tokens !== undefined &&
    BigInt(usage.reasoning_tokens) > BigInt(usage.output_tokens)
  )
    throw new TypeError("Reasoning usage exceeds total output");
}
export function validatePricing(pricing: Pricing, derivedRates = false): void {
  if (!/^[A-Z]{3,8}$/.test(pricing.currency)) throw new TypeError("Invalid currency");
  const isRateComponent = derivedRates
    ? (value: string) => /^(0|[1-9][0-9]*)$/.test(value)
    : isExactCount;
  for (const [key, rate] of Object.entries(pricing.rates)) {
    if (
      !pricedDimensions.has(key) ||
      !rate ||
      typeof rate.numerator !== "string" ||
      typeof rate.denominator !== "string" ||
      !isRateComponent(rate.numerator) ||
      rate.denominator === "0" ||
      !isRateComponent(rate.denominator)
    )
      throw new TypeError("Invalid exact rational rate");
  }
  if (pricing.rates.cache_write_12h_tokens && !pricing.rates.cache_write_tokens)
    throw new TypeError("12h cache write rates require a total cache write rate");
  if (
    pricing.rates.cache_write_tokens &&
    (pricing.rates.cache_write_5m_tokens || pricing.rates.cache_write_1h_tokens)
  )
    throw new TypeError("Choose aggregate or TTL-specific cache write rates");
  for (const prefix of ["audio", "video"] as const)
    if (pricing.rates[`${prefix}_ms`] && pricing.rates[`${prefix}_seconds`])
      throw new TypeError("Choose one duration unit per media type");
}

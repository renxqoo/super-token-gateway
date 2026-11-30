import { DomainError } from "./errors.ts";
import { dimensions } from "./values.ts";
import type { Pricing, Usage } from "./values.ts";

const pricedDimensions = new Set<string>(dimensions);

function isNonNegativeIntString(value: string): boolean {
  const len = value.length;
  if (len === 0 || len > 38) return false;
  const c0 = value.charCodeAt(0);
  if (c0 === 48) return len === 1;
  if (c0 < 49 || c0 > 57) return false;
  for (let i = 1; i < len; i++) {
    const c = value.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

function isDecimalDurationString(value: string): boolean {
  const dot = value.indexOf(".");
  if (dot < 0) return isNonNegativeIntString(value);
  if (!isNonNegativeIntString(value.slice(0, dot))) return false;
  const fLen = value.length - dot - 1;
  if (fLen === 0 || fLen > 18) return false;
  for (let i = dot + 1; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

export function count(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === "string" && isNonNegativeIntString(value)) return value;
  return undefined;
}

export function cacheWritePartitionMatches(
  total: string | undefined,
  write5m: string | undefined,
  write1h: string | undefined,
): boolean {
  if (total === undefined) return true;
  if (write5m === undefined) return write1h === undefined || BigInt(write1h) <= BigInt(total);
  if (write1h === undefined) return BigInt(write5m) <= BigInt(total);
  return BigInt(write5m) + BigInt(write1h) === BigInt(total);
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
  if (!cacheWritePartitionMatches(total, write5m, write1h)) {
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
      !(decimal ? isDecimalDurationString(value) : isNonNegativeIntString(value))
    )
      throw new TypeError("Usage counters must be exact nonnegative integers or decimal durations");
  }
  if (
    !cacheWritePartitionMatches(
      usage.cache_write_tokens,
      usage.cache_write_5m_tokens,
      usage.cache_write_1h_tokens,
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
export function validatePricing(pricing: Pricing): void {
  if (!/^[A-Z]{3,8}$/.test(pricing.currency)) throw new TypeError("Invalid currency");
  for (const [key, rate] of Object.entries(pricing.rates)) {
    if (
      !pricedDimensions.has(key) ||
      !rate ||
      typeof rate.numerator !== "string" ||
      typeof rate.denominator !== "string" ||
      !isNonNegativeIntString(rate.numerator) ||
      rate.denominator === "0" ||
      !isNonNegativeIntString(rate.denominator)
    )
      throw new TypeError("Invalid exact rational rate");
  }
  if (
    pricing.rates.cache_write_tokens &&
    (pricing.rates.cache_write_5m_tokens || pricing.rates.cache_write_1h_tokens)
  )
    throw new TypeError("Choose aggregate or TTL-specific cache write rates");
  for (const prefix of ["audio", "video"] as const)
    if (pricing.rates[`${prefix}_ms`] && pricing.rates[`${prefix}_seconds`])
      throw new TypeError("Choose one duration unit per media type");
}

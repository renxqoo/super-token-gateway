import { dimensions, type Dimension, type Usage } from "@gateway/ai/values";
import { DomainError } from "./errors.ts";
import {
  CURRENCY_DECIMALS,
  currencyDecimals,
  type CurrencyDecimalsMap,
  type SettlementCurrency,
} from "./money.ts";
import { perMillionRateToAtomRational, scaleRatesExact } from "./pricing/rational.ts";
import type { Rational } from "./pricing/types.ts";
import {
  partitionLongCacheWrites,
  completeCacheWriteUsage,
  validatePricing,
  validateUsage,
} from "./validation.ts";
import type { Pricing } from "./values.ts";

const maxAtoms = 10n ** 38n - 1n;
const maxSafeRate = 500_000_000n;
const maxSafeIntegerBigInt = BigInt(Number.MAX_SAFE_INTEGER);
const maxFastQuantity = 999_999n;

type CompiledRateEntry = {
  dimension: Dimension;
  numerator: bigint;
  denominator: bigint;
  numSafe: number;
  unitDen: boolean;
  isDecimalDim: boolean;
};

export type CompiledPricing = {
  currency: string;
  entries: readonly CompiledRateEntry[];
  allUnitSafe: boolean;
  pricesLongWrites: boolean;
};

const compiledPricingByReference = new WeakMap<Pricing, CompiledPricing>();

export function getCompiledPricing(pricing: Pricing): CompiledPricing {
  let compiled = compiledPricingByReference.get(pricing);
  if (!compiled) {
    compiled = compilePricing(pricing);
    compiledPricingByReference.set(pricing, compiled);
  }
  return compiled;
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a;
}

export function hasPricedTokenUsage(usage: Usage, rates: Pricing["rates"]): boolean {
  return (
    (usage.input_tokens !== undefined ||
      !rates.input_tokens ||
      rates.input_tokens.numerator === "0") &&
    (usage.output_tokens !== undefined ||
      !rates.output_tokens ||
      rates.output_tokens.numerator === "0")
  );
}

export function compilePricing(
  pricing: Pricing,
  { derivedRates = false }: { derivedRates?: boolean } = {},
): CompiledPricing {
  validatePricing(pricing, derivedRates);
  const entries: CompiledRateEntry[] = [];
  let allUnitSafe = true;
  let maxUnitSafeTotal = 0n;
  for (const dimension of dimensions) {
    const rate = pricing.rates[dimension];
    if (!rate || rate.numerator === "0") continue;
    const numerator = BigInt(rate.numerator);
    const denominator = BigInt(rate.denominator);
    const unitDen = denominator === 1n;
    const isDecimalDim = dimension === "audio_seconds" || dimension === "video_seconds";
    if (!unitDen || isDecimalDim || numerator > maxSafeRate) {
      allUnitSafe = false;
    } else {
      maxUnitSafeTotal += numerator * maxFastQuantity;
      if (maxUnitSafeTotal > maxSafeIntegerBigInt) allUnitSafe = false;
    }
    entries.push({
      dimension,
      numerator,
      denominator,
      numSafe: unitDen && numerator <= maxSafeRate ? Number(numerator) : 0,
      unitDen,
      isDecimalDim,
    });
  }
  return {
    currency: pricing.currency,
    entries,
    allUnitSafe,
    pricesLongWrites: pricing.rates.cache_write_12h_tokens !== undefined,
  };
}

export function prepareFlatProviderUsage(usage: Usage, pricing: Pricing): Usage {
  const { rates } = pricing;
  for (const { dimension } of getCompiledPricing(pricing).entries) {
    if (
      usage[dimension] !== undefined ||
      dimension === "cached_input_tokens" ||
      dimension === "cache_write_tokens" ||
      dimension === "cache_write_5m_tokens" ||
      dimension === "cache_write_12h_tokens" ||
      dimension === "cache_write_1h_tokens"
    )
      continue;
    const message =
      dimension === "input_tokens" || dimension === "output_tokens"
        ? "Upstream omitted token usage required by pricing"
        : "Upstream omitted usage required by pricing";
    throw new DomainError("invalid_upstream_usage", message);
  }
  return completeCacheWriteUsage(
    usage,
    rates.cache_write_tokens !== undefined && rates.cache_write_tokens.numerator !== "0",
    rates.cache_write_5m_tokens !== undefined && rates.cache_write_5m_tokens.numerator !== "0",
    rates.cache_write_1h_tokens !== undefined && rates.cache_write_1h_tokens.numerator !== "0",
  );
}

export function calculateCompiledCostAtoms(usage: Usage, compiled: CompiledPricing): bigint {
  validateUsage(usage);
  if (compiled.pricesLongWrites) usage = partitionLongCacheWrites(usage);
  const entries = compiled.entries;
  const len = entries.length;
  if (compiled.allUnitSafe) {
    let total = 0;
    let overflowed = false;
    for (let i = 0; i < len; i++) {
      const entry = entries[i]!;
      const quantityText = usage[entry.dimension];
      if (quantityText === undefined || quantityText === "0") continue;
      if (quantityText.length > 6) {
        overflowed = true;
        break;
      }
      total += Number(quantityText) * entry.numSafe;
    }
    if (!overflowed) return BigInt(total);
  }
  let numerator = 0n;
  let denominator = 1n;
  for (let i = 0; i < len; i++) {
    const entry = entries[i]!;
    const quantityText = usage[entry.dimension];
    if (quantityText === undefined || quantityText === "0") continue;
    const decimal = entry.isDecimalDim ? quantityText.indexOf(".") : -1;
    const quantity = BigInt(decimal < 0 ? quantityText : quantityText.replace(".", ""));
    const product = quantity * entry.numerator;
    if (decimal < 0 && entry.unitDen) {
      numerator += product * denominator;
      continue;
    }
    const divisor =
      decimal < 0
        ? entry.denominator
        : entry.denominator * 10n ** BigInt(quantityText.length - decimal - 1);
    numerator = numerator * divisor + product * denominator;
    denominator *= divisor;
    const common = gcd(numerator, denominator);
    numerator /= common;
    denominator /= common;
  }
  const result = (numerator + denominator - 1n) / denominator;
  if (result > maxAtoms) throw new RangeError("Cost exceeds NUMERIC(38,0)");
  return result;
}

export function pricingFromPerMillionRates(
  currency: SettlementCurrency,
  perMillionRates: Partial<Record<Dimension, string | Rational>>,
  decimalsMap?: CurrencyDecimalsMap,
): Pricing {
  currencyDecimals(currency, decimalsMap);
  const rates: Pricing["rates"] = {};
  for (const dimension of dimensions) {
    const raw = perMillionRates[dimension];
    if (raw === undefined) continue;
    rates[dimension] = perMillionRateToAtomRational(raw, currency, decimalsMap);
  }
  return { currency, rates };
}

export function convertUsdPricingToPoints(usdPricing: Pricing, pointsPerUsd: bigint): Pricing {
  if (usdPricing.currency !== "USD") {
    throw new TypeError("Expected USD pricing for USD-to-POINTS conversion");
  }
  if (pointsPerUsd <= 0n) {
    throw new RangeError("pointsPerUsd must be positive");
  }
  const divisor = 10n ** BigInt(CURRENCY_DECIMALS.USD - CURRENCY_DECIMALS.POINTS);
  const scaled = scaleRatesExact(usdPricing.rates, pointsPerUsd, divisor);
  if (!scaled) {
    throw new RangeError("Scaled POINTS rate exceeds NUMERIC(38,0)");
  }
  return { currency: "POINTS", rates: scaled };
}

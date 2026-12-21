import type { Dimension, Usage } from "@gateway/ai/values";
import type { ModelPricingRates } from "@gateway/contracts";
import {
  calculateCompiledCostAtoms,
  compilePricing,
  convertUsdPricingToPoints,
  createOutputBudgetClamper,
  getCompiledPricing,
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
  pricingFromPerMillionRates,
  scaleRatesExact,
  type CompiledPricing,
  type Pricing,
  type Rational,
  type SettlementCurrency,
} from "@gateway/kernel";

export type CatalogPricingRecord = {
  readonly id: string;
  readonly modelId: string;
  readonly version: number;
  readonly effectiveFrom: string;
  readonly supplierRatesUsd: ModelPricingRates;
  readonly customerRatesUsd: ModelPricingRates;
  readonly customerRatesPoints: ModelPricingRates | null;
  readonly source: "MANUAL" | "SYNC";
};

export type CompiledRateBundle = {
  readonly currency: SettlementCurrency;
  readonly pricing: Pricing;
  readonly compiled: CompiledPricing;
  readonly reasoningRate: Rational | null;
  readonly hasSplitCacheWrites: boolean;
  readonly unitCostRankAtoms: bigint;
};

type CompiledModelPricingCache = {
  readonly supplierUsd: CompiledRateBundle;
  readonly customerUsd: CompiledRateBundle;
  readonly customerPointsByFx: Map<bigint, CompiledRateBundle>;
  readonly supplierScaledByBps: Map<number, CompiledRateBundle>;
};

const pricingBundleCache = new WeakMap<CatalogPricingRecord, CompiledModelPricingCache>();
const priceDigestCache = new WeakMap<CatalogPricingRecord, string>();

function mapRatesToDimensions(rates: ModelPricingRates): Partial<Record<Dimension, string>> {
  const out: Partial<Record<Dimension, string>> = {};
  if (rates.input !== undefined) out.input_tokens = rates.input;
  if (rates.output !== undefined) out.output_tokens = rates.output;
  const cacheRead = rates.cache_read ?? rates.input;
  if (cacheRead !== undefined) out.cached_input_tokens = cacheRead;
  if (rates.cache_write_5m !== undefined || rates.cache_write_1h !== undefined) {
    const w5m = rates.cache_write_5m ?? rates.input;
    const w1h = rates.cache_write_1h ?? rates.cache_write_5m ?? rates.input;
    if (w5m !== undefined) out.cache_write_5m_tokens = w5m;
    if (w1h !== undefined) out.cache_write_1h_tokens = w1h;
  } else if (rates.input !== undefined) {
    out.cache_write_tokens = rates.input;
  }
  return out;
}

function buildRateBundle(
  currency: SettlementCurrency,
  rates: ModelPricingRates,
): CompiledRateBundle {
  const mapped = mapRatesToDimensions(rates);
  const pricing = pricingFromPerMillionRates(currency, mapped);
  if (rates.image !== undefined) {
    pricing.rates.images = perUnitRateToAtomRational(rates.image, currency);
  }
  const compiled = getCompiledPricing(pricing);
  const reasoningRate =
    rates.reasoning !== undefined ? perMillionRateToAtomRational(rates.reasoning, currency) : null;
  const hasSplitCacheWrites =
    pricing.rates.cache_write_5m_tokens !== undefined ||
    pricing.rates.cache_write_1h_tokens !== undefined;
  const unitCostRankAtoms = calculateCompiledCostAtoms(
    { input_tokens: "1000", output_tokens: "1000" },
    compiled,
  );
  return {
    currency,
    pricing,
    compiled,
    reasoningRate,
    hasSplitCacheWrites,
    unitCostRankAtoms,
  };
}

function buildScaledBundle(base: CompiledRateBundle, multiplierBps: number): CompiledRateBundle {
  if (multiplierBps === 10_000) return base;
  const scaledRates = scaleRatesExact(base.pricing.rates, BigInt(multiplierBps), 10_000n);
  if (!scaledRates) {
    throw new RangeError("Scaled supplier rate exceeds NUMERIC(38,0)");
  }
  const pricing: Pricing = { currency: base.currency, rates: scaledRates };
  const compiled = compilePricing(pricing, { derivedRates: true });
  let reasoningRate = base.reasoningRate;
  if (reasoningRate) {
    const scaledReasoning = scaleRatesExact(
      { output_tokens: reasoningRate },
      BigInt(multiplierBps),
      10_000n,
    );
    reasoningRate = scaledReasoning?.output_tokens ?? reasoningRate;
  }
  const unitCostRankAtoms = calculateCompiledCostAtoms(
    { input_tokens: "1000", output_tokens: "1000" },
    compiled,
  );
  return {
    currency: base.currency,
    pricing,
    compiled,
    reasoningRate,
    hasSplitCacheWrites: base.hasSplitCacheWrites,
    unitCostRankAtoms,
  };
}

function getOrCreateCache(record: CatalogPricingRecord): CompiledModelPricingCache {
  let cached = pricingBundleCache.get(record);
  if (!cached) {
    cached = {
      supplierUsd: buildRateBundle("USD", record.supplierRatesUsd),
      customerUsd: buildRateBundle("USD", record.customerRatesUsd),
      customerPointsByFx: new Map(),
      supplierScaledByBps: new Map(),
    };
    pricingBundleCache.set(record, cached);
  }
  return cached;
}

export function getPriceDigest(record: CatalogPricingRecord): string {
  let digest = priceDigestCache.get(record);
  if (!digest) {
    digest = new Bun.CryptoHasher("sha256")
      .update(
        JSON.stringify({
          id: record.id,
          version: record.version,
          supplier: record.supplierRatesUsd,
          customerUsd: record.customerRatesUsd,
          customerPoints: record.customerRatesPoints,
        }),
      )
      .digest("hex");
    priceDigestCache.set(record, digest);
  }
  return digest;
}

export function getCustomerRateBundle(
  record: CatalogPricingRecord,
  currency: SettlementCurrency,
  pointsPerUsd: bigint,
): CompiledRateBundle {
  const cache = getOrCreateCache(record);
  if (currency === "USD") return cache.customerUsd;
  let pointsBundle = cache.customerPointsByFx.get(pointsPerUsd);
  if (!pointsBundle) {
    if (record.customerRatesPoints) {
      pointsBundle = buildRateBundle("POINTS", record.customerRatesPoints);
    } else {
      const converted = convertUsdPricingToPoints(cache.customerUsd.pricing, pointsPerUsd);
      const compiled = compilePricing(converted, { derivedRates: true });
      const reasoningRate = cache.customerUsd.reasoningRate
        ? (scaleRatesExact({ output_tokens: cache.customerUsd.reasoningRate }, pointsPerUsd, 1_000n)
            ?.output_tokens ?? null)
        : null;
      const unitCostRankAtoms = calculateCompiledCostAtoms(
        { input_tokens: "1000", output_tokens: "1000" },
        compiled,
      );
      pointsBundle = {
        currency: "POINTS",
        pricing: converted,
        compiled,
        reasoningRate,
        hasSplitCacheWrites: cache.customerUsd.hasSplitCacheWrites,
        unitCostRankAtoms,
      };
    }
    cache.customerPointsByFx.set(pointsPerUsd, pointsBundle);
  }
  return pointsBundle;
}

export function getSupplierRateBundle(
  record: CatalogPricingRecord,
  costMultiplierBps: number,
): CompiledRateBundle {
  const cache = getOrCreateCache(record);
  if (costMultiplierBps === 10_000) return cache.supplierUsd;
  let scaled = cache.supplierScaledByBps.get(costMultiplierBps);
  if (!scaled) {
    scaled = buildScaledBundle(cache.supplierUsd, costMultiplierBps);
    cache.supplierScaledByBps.set(costMultiplierBps, scaled);
  }
  return scaled;
}

function normalizeUsageForBundle(usage: Usage, bundle: CompiledRateBundle): Usage {
  let normalized = usage;
  if (
    bundle.hasSplitCacheWrites &&
    usage.cache_write_tokens !== undefined &&
    usage.cache_write_5m_tokens === undefined &&
    usage.cache_write_1h_tokens === undefined
  ) {
    normalized = {
      ...normalized,
      cache_write_5m_tokens: usage.cache_write_tokens,
      cache_write_1h_tokens: "0",
    };
  }
  if (
    !bundle.hasSplitCacheWrites &&
    usage.cache_write_tokens === undefined &&
    (usage.cache_write_5m_tokens !== undefined || usage.cache_write_1h_tokens !== undefined)
  ) {
    const total =
      BigInt(usage.cache_write_5m_tokens ?? "0") + BigInt(usage.cache_write_1h_tokens ?? "0");
    normalized = {
      ...normalized,
      cache_write_tokens: total.toString(),
    };
  }
  return normalized;
}

function ceilRationalProduct(quantity: bigint, rate: Rational): bigint {
  if (quantity <= 0n || rate.numerator === "0") return 0n;
  const num = quantity * BigInt(rate.numerator);
  const den = BigInt(rate.denominator);
  return (num + den - 1n) / den;
}

export function computeBundleCostAtoms(usage: Usage, bundle: CompiledRateBundle): bigint {
  const normalized = normalizeUsageForBundle(usage, bundle);
  const reasoningTokens =
    normalized.reasoning_tokens !== undefined ? BigInt(normalized.reasoning_tokens) : 0n;
  if (bundle.reasoningRate && reasoningTokens > 0n && normalized.output_tokens !== undefined) {
    const totalOut = BigInt(normalized.output_tokens);
    const nonReasoning = totalOut > reasoningTokens ? totalOut - reasoningTokens : 0n;
    const baseUsage: Usage = {
      ...normalized,
      output_tokens: nonReasoning.toString(),
    };
    delete baseUsage.reasoning_tokens;
    const baseCost = calculateCompiledCostAtoms(baseUsage, bundle.compiled);
    const reasoningCost = ceilRationalProduct(reasoningTokens, bundle.reasoningRate);
    return baseCost + reasoningCost;
  }
  return calculateCompiledCostAtoms(normalized, bundle.compiled);
}

const WORST_INPUT_DIMENSIONS = [
  "input_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
  "cache_write_tokens",
] as const;

export function estimateMaxCostAtoms(
  bundle: CompiledRateBundle,
  estimatedInputTokens: number,
  outputBound: number,
  estimatedImages = 0,
): bigint {
  const inputCount = Math.max(0, Math.ceil(estimatedInputTokens));
  const outputCount = Math.max(0, Math.ceil(outputBound));
  const imageCount = Math.max(0, Math.ceil(estimatedImages));
  const inStr = String(inputCount);
  const outStr = String(outputCount);
  let worstDim: (typeof WORST_INPUT_DIMENSIONS)[number] = "input_tokens";
  if (inputCount > 0) {
    let bestNum = 0n;
    let bestDen = 1n;
    for (const dim of WORST_INPUT_DIMENSIONS) {
      const rate = bundle.pricing.rates[dim];
      if (!rate) continue;
      const num = BigInt(rate.numerator);
      const den = BigInt(rate.denominator);
      if (num * bestDen > bestNum * den) {
        bestNum = num;
        bestDen = den;
        worstDim = dim;
      }
    }
  }
  const baseUsage: Usage = {
    input_tokens: worstDim === "input_tokens" ? inStr : "0",
    ...(worstDim !== "input_tokens" && inputCount > 0 ? { [worstDim]: inStr } : {}),
    output_tokens: outStr,
    ...(imageCount > 0 ? { images: String(imageCount) } : {}),
  };
  const standardCost = computeBundleCostAtoms(baseUsage, bundle);
  if (!bundle.reasoningRate || outputCount === 0) return standardCost;
  const allReasoningCost = computeBundleCostAtoms(
    {
      ...baseUsage,
      reasoning_tokens: outStr,
    },
    bundle,
  );
  return allReasoningCost > standardCost ? allReasoningCost : standardCost;
}

export function estimateMaxCostAtomsForBundles(
  bundles: readonly CompiledRateBundle[],
  estimatedInputTokens: number,
  outputBound: number,
  estimatedImages = 0,
): bigint {
  let maxAtoms = 0n;
  for (const bundle of bundles) {
    const cost = estimateMaxCostAtoms(bundle, estimatedInputTokens, outputBound, estimatedImages);
    if (cost > maxAtoms) maxAtoms = cost;
  }
  return maxAtoms;
}

export type BudgetClampDecision =
  | {
      readonly clamped: false;
      readonly affordable: true;
      readonly outputBound: number;
      readonly maxEstAtoms: bigint;
    }
  | {
      readonly clamped: true;
      readonly affordable: true;
      readonly outputBound: number;
      readonly maxEstAtoms: bigint;
    }
  | {
      readonly clamped: false;
      readonly affordable: false;
      readonly outputBound: number;
      readonly maxEstAtoms: bigint;
    };

export function clampOutputForBudget(input: {
  bundle?: CompiledRateBundle | undefined;
  bundles?: readonly CompiledRateBundle[] | undefined;
  estimatedInputTokens: number;
  requestedOutputBound: number;
  availableBudgetAtoms: bigint;
  minClampedOutputTokens: number;
  requiredOutputTokens?: number | undefined;
}): BudgetClampDecision {
  const activeBundles =
    input.bundles && input.bundles.length > 0 ? input.bundles : input.bundle ? [input.bundle] : [];
  const quoteCost = (bound: number) =>
    estimateMaxCostAtomsForBundles(activeBundles, input.estimatedInputTokens, bound);
  const fullCost = quoteCost(input.requestedOutputBound);
  if (fullCost <= input.availableBudgetAtoms) {
    return {
      clamped: false,
      affordable: true,
      outputBound: input.requestedOutputBound,
      maxEstAtoms: fullCost,
    };
  }
  if (input.availableBudgetAtoms <= 0n || input.requestedOutputBound <= 0) {
    return {
      clamped: false,
      affordable: false,
      outputBound: input.requestedOutputBound,
      maxEstAtoms: fullCost,
    };
  }
  const clamper = createOutputBudgetClamper({
    requestedOutputBound: input.requestedOutputBound,
    minClampedOutputTokens: input.minClampedOutputTokens,
    requiredOutputTokens: input.requiredOutputTokens ?? 0,
    originalSupplierAtoms: fullCost,
    quoteForBound: (bound) => {
      const atoms = quoteCost(bound).toString();
      return { customerAtoms: atoms, supplierAtoms: atoms };
    },
  });
  const result = clamper?.(input.availableBudgetAtoms);
  if (result?.clamped) {
    return {
      clamped: true,
      affordable: true,
      outputBound: result.output_bound,
      maxEstAtoms: BigInt(result.customer_atoms),
    };
  }
  return {
    clamped: false,
    affordable: false,
    outputBound: input.requestedOutputBound,
    maxEstAtoms: fullCost,
  };
}

import { DomainError } from "../errors.ts";
import { currencyDecimals } from "../money.ts";
import { partitionLongCacheWrites, completeCacheWriteUsage, validateUsage } from "../validation.ts";
import { dimensions, type AttrValue, type Dimension, type Usage } from "@gateway/ai/values";
import {
  compileRateCard,
  type CompiledCliffTier,
  type CompiledProgressiveBand,
  type CompiledRateCard,
} from "./compiler.ts";
import { evaluateCompiledFormula, scaleMajorRationalToAtoms } from "./formula-eval.ts";
import { scaleAtomsToMajorRational } from "./formula-guardrails.ts";
import {
  addRational,
  ceilRational,
  compareRational,
  formatDecimalRational,
  multiplyRational,
  parseDecimalToRational,
  parseDerivedPositiveRational,
  quantizeQuantity,
  reduceRational,
  ZERO_RATIONAL,
} from "./rational.ts";
import { isDecimalDimension, validatePricingSnapshot } from "./validate.ts";
import { partitionMediaUsage } from "./media-partition.ts";
import type {
  CostBreakdown,
  CostComponentBreakdown,
  ExactRational,
  PricingSnapshot,
} from "./types.ts";

export type CompiledSnapshot = {
  snapshot: PricingSnapshot;
  card: CompiledRateCard;
  combinedMultiplier: ExactRational;
  effectiveMinChargeAtoms: bigint | null;
  effectiveMaxChargeAtoms: bigint | null;
  baseCurrencyDecimals: number;
  baselineSupplier: CompiledSnapshot | null;
};

const snapshotCompileCache = new WeakMap<PricingSnapshot, CompiledSnapshot>();

export function compileSnapshot(snapshot: PricingSnapshot): CompiledSnapshot {
  const cached = snapshotCompileCache.get(snapshot);
  if (cached) return cached;
  validatePricingSnapshot(snapshot);
  const card = compileRateCard(snapshot.effective_card);
  const combinedMultiplier = parseDerivedPositiveRational(snapshot.combined_multiplier);
  const rawAtomFx = snapshot.atom_fx_rate ?? snapshot.fx_rate;
  const fxRate = rawAtomFx ? parseDerivedPositiveRational(rawAtomFx) : null;
  const effectiveMinChargeAtoms =
    card.minChargeAtoms !== null
      ? fxRate
        ? ceilRational(
            multiplyRational({ numerator: card.minChargeAtoms, denominator: 1n }, fxRate),
          )
        : card.minChargeAtoms
      : null;
  const effectiveMaxChargeAtoms =
    card.maxChargeAtoms !== null
      ? fxRate
        ? ceilRational(
            multiplyRational({ numerator: card.maxChargeAtoms, denominator: 1n }, fxRate),
          )
        : card.maxChargeAtoms
      : null;
  const baseCurrencyDecimals =
    snapshot.base_currency_decimals ?? currencyDecimals(snapshot.base_currency);
  const baselineSupplier = snapshot.baseline_supplier_snapshot
    ? compileSnapshot(snapshot.baseline_supplier_snapshot)
    : null;
  const compiled: CompiledSnapshot = {
    snapshot,
    card,
    combinedMultiplier,
    effectiveMinChargeAtoms,
    effectiveMaxChargeAtoms,
    baseCurrencyDecimals,
    baselineSupplier,
  };
  snapshotCompileCache.set(snapshot, compiled);
  return compiled;
}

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

function selectCliffTierIndex(card: CompiledRateCard, usage: Usage): number | null {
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

function evaluateProgressive(
  quantity: ExactRational,
  bands: readonly CompiledProgressiveBand[],
): ExactRational {
  let prev = ZERO_RATIONAL;
  let total = ZERO_RATIONAL;
  for (let i = 0; i < bands.length; i++) {
    const band = bands[i]!;
    if (band.upTo === null) {
      const span = reduceRational(
        quantity.numerator * prev.denominator - prev.numerator * quantity.denominator,
        quantity.denominator * prev.denominator,
      );
      if (span.numerator > 0n) {
        total = addRational(total, multiplyRational(span, band.rate));
      }
      break;
    }
    const cmp = compareRational(quantity, band.upTo);
    const upper = cmp <= 0 ? quantity : band.upTo;
    const span = reduceRational(
      upper.numerator * prev.denominator - prev.numerator * upper.denominator,
      upper.denominator * prev.denominator,
    );
    if (span.numerator > 0n) {
      total = addRational(total, multiplyRational(span, band.rate));
    }
    if (cmp <= 0) break;
    prev = band.upTo;
  }
  return total;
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

function hasRequiredTokenCounts(
  usage: Usage,
  card: CompiledRateCard,
  tier: CompiledCliffTier | null,
): boolean {
  return requiredTokenGapMask(usage, card, tier) === 0;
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

function checkCacheWriteCompleteness(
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

function hasRatedDimensionUsage(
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

function withTtlCliffEvidence(usage: Usage, card: CompiledRateCard): Usage {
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

function hasCliffDriverEvidence(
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

function hasCliffDimensionEvidence(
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

export type EvaluateSnapshotOptions = {
  inputCharacters?: string | undefined;
  forcedCliffTierIndex?: number | null | undefined;
  collectBreakdown?: boolean;
  skipRequiredTokenCheck?: boolean;
  requireRatedDimensions?: boolean;
  requestMetrics?: Readonly<Record<string, string>> | undefined;
  customMetrics?: Readonly<Record<string, string>> | undefined;
  attrs?: Readonly<Record<string, AttrValue>> | undefined;
  estimatedInputTokens?: number | undefined;
  outputBound?: number | undefined;
};

export function evaluateCompiledSnapshotInternal(
  compiled: CompiledSnapshot,
  rawUsage: Usage,
  options?: EvaluateSnapshotOptions,
): CostBreakdown {
  const { snapshot, card } = compiled;
  if (card.formula !== null) {
    validateUsage(rawUsage);
    let supplierCostMajor: ExactRational | undefined;
    if (card.formula.usesSupplierCost) {
      if (!compiled.baselineSupplier) {
        throw new DomainError(
          "tariff_unavailable",
          "Baseline supplier pricing snapshot is required for supplier_cost formula",
        );
      }
      const supBreakdown = evaluateCompiledSnapshotInternal(compiled.baselineSupplier, rawUsage, {
        ...options,
        collectBreakdown: false,
      });
      const supPre: ExactRational = {
        numerator: BigInt(supBreakdown.pre_modifier_numerator),
        denominator: BigInt(supBreakdown.pre_modifier_denominator),
      };
      const supExactAtoms =
        supBreakdown.clamped_by !== null
          ? { numerator: supBreakdown.total_atoms, denominator: 1n }
          : multiplyRational(supPre, compiled.baselineSupplier.combinedMultiplier);
      supplierCostMajor = scaleAtomsToMajorRational(
        supExactAtoms,
        snapshot.base_currency,
        compiled.baseCurrencyDecimals,
      );
    }
    const collect = options?.collectBreakdown === true;
    const evalRes = evaluateCompiledFormula(
      card.formula.expr,
      {
        usage: rawUsage,
        inputCharacters: options?.inputCharacters,
        requestMetrics: options?.requestMetrics,
        customMetrics: options?.customMetrics,
        attrs: options?.attrs ?? snapshot.formula_context?.attrs,
        runtimeContext: snapshot.formula_context,
        supplierCostMajor,
        estimatedInputTokens: options?.estimatedInputTokens,
        outputBound: options?.outputBound,
      },
      collect,
    );
    const totalRational = scaleMajorRationalToAtoms(
      evalRes.totalMajor,
      snapshot.base_currency,
      compiled.baseCurrencyDecimals,
    );
    const finalRational = multiplyRational(totalRational, compiled.combinedMultiplier);
    const rawAtoms = ceilRational(finalRational);
    let totalAtoms = rawAtoms;
    let clampedBy: "MIN_CHARGE" | "MAX_CHARGE" | null = null;
    if (
      compiled.effectiveMinChargeAtoms !== null &&
      totalAtoms < compiled.effectiveMinChargeAtoms
    ) {
      totalAtoms = compiled.effectiveMinChargeAtoms;
      clampedBy = "MIN_CHARGE";
    }
    if (
      compiled.effectiveMaxChargeAtoms !== null &&
      totalAtoms > compiled.effectiveMaxChargeAtoms
    ) {
      totalAtoms = compiled.effectiveMaxChargeAtoms;
      clampedBy = "MAX_CHARGE";
    }
    const components: CostComponentBreakdown[] = collect
      ? evalRes.terms.map((t) => {
          const termAtoms = scaleMajorRationalToAtoms(
            t.value.numerator < 0n ? ZERO_RATIONAL : t.value,
            snapshot.base_currency,
            compiled.baseCurrencyDecimals,
          );
          return {
            dimension: t.name,
            curve: "FORMULA" as const,
            raw_quantity: "1",
            quantized_quantity: "1",
            numerator: termAtoms.numerator.toString(),
            denominator: termAtoms.denominator.toString(),
          };
        })
      : [];
    return {
      currency: snapshot.currency,
      rate_card_id: snapshot.rate_card_id,
      matched_cliff_tier_index: null,
      components,
      pre_modifier_numerator: totalRational.numerator.toString(),
      pre_modifier_denominator: totalRational.denominator.toString(),
      combined_multiplier: snapshot.combined_multiplier,
      raw_atoms: rawAtoms,
      clamped_by: clampedBy,
      total_atoms: totalAtoms,
    };
  }

  let effectiveUsage: Usage;
  if (snapshot.basis === "REQUEST_COMPLETION") {
    effectiveUsage = { requests: "1" };
  } else if (snapshot.basis === "INPUT_CHARACTERS") {
    effectiveUsage = {
      characters: options?.inputCharacters ?? rawUsage.characters ?? "0",
      requests: "1",
    };
  } else {
    effectiveUsage = rawUsage;
  }
  validateUsage(effectiveUsage);
  if (snapshot.basis === "PROVIDER_USAGE" && options?.forcedCliffTierIndex === undefined) {
    effectiveUsage = withTtlCliffEvidence(effectiveUsage, card);
    if (!hasCliffDriverEvidence(effectiveUsage, card, false)) {
      throw new DomainError("invalid_upstream_usage", "Upstream omitted usage required by pricing");
    }
  }

  const cliffIndex =
    options?.forcedCliffTierIndex !== undefined
      ? options.forcedCliffTierIndex
      : selectCliffTierIndex(card, effectiveUsage);
  const cliffTier = cliffIndex !== null && card.cliff ? card.cliff.tiers[cliffIndex]! : null;

  const activeRates: Partial<Record<Dimension, ExactRational>> = cliffTier
    ? { ...card.rates, ...cliffTier.rates }
    : card.rates;
  const activeReasoningRate = cliffTier?.reasoningRate ?? card.reasoningRate;

  if (snapshot.basis === "PROVIDER_USAGE" && !options?.skipRequiredTokenCheck) {
    if (!hasRequiredTokenCounts(effectiveUsage, card, cliffTier)) {
      throw new DomainError(
        "invalid_upstream_usage",
        "Upstream omitted token usage required by pricing",
      );
    }
    effectiveUsage = checkCacheWriteCompleteness(
      effectiveUsage,
      activeRates,
      card.progressive,
      cliffTier?.rates,
    );
    if (
      options?.requireRatedDimensions &&
      !hasRatedDimensionUsage(effectiveUsage, card, activeRates, cliffTier, false)
    ) {
      throw new DomainError("invalid_upstream_usage", "Upstream omitted usage required by pricing");
    }
    if (card.raw.media_pricing === "partitioned")
      effectiveUsage = partitionMediaUsage(
        effectiveUsage,
        (dim) => activeRates[dim] !== undefined || card.progressive[dim] !== undefined,
        activeReasoningRate !== null,
      );
  }

  if (activeRates.cache_write_12h_tokens !== undefined)
    effectiveUsage = partitionLongCacheWrites(effectiveUsage);
  let totalRational = ZERO_RATIONAL;
  const components: CostComponentBreakdown[] = [];
  const collect = options?.collectBreakdown === true;

  for (let i = 0; i < card.activeDimensions.length; i++) {
    const dim = card.activeDimensions[i]!;
    const rawText = effectiveUsage[dim];
    if (rawText === undefined || rawText === "0") continue;

    const rawQty = isDecimalDimension(dim)
      ? parseDecimalToRational(rawText)
      : { numerator: BigInt(rawText), denominator: 1n };
    if (rawQty.numerator === 0n) continue;

    const q = card.quantizers[dim];
    const quantized = q ? quantizeQuantity(rawQty, q.minUnits, q.step) : rawQty;

    if (
      dim === "output_tokens" &&
      activeReasoningRate !== null &&
      effectiveUsage.reasoning_tokens !== undefined &&
      effectiveUsage.reasoning_tokens !== "0"
    ) {
      const reasoningQty: ExactRational = {
        numerator: BigInt(effectiveUsage.reasoning_tokens),
        denominator: 1n,
      };
      const nonReasoningNum = quantized.numerator - reasoningQty.numerator * quantized.denominator;
      const nonReasoningQty =
        nonReasoningNum > 0n
          ? reduceRational(nonReasoningNum, quantized.denominator)
          : ZERO_RATIONAL;

      const reasoningCost = multiplyRational(reasoningQty, activeReasoningRate);
      totalRational = addRational(totalRational, reasoningCost);
      if (collect) {
        components.push({
          dimension: "reasoning_tokens",
          curve: "REASONING",
          raw_quantity: effectiveUsage.reasoning_tokens,
          quantized_quantity: effectiveUsage.reasoning_tokens,
          numerator: reasoningCost.numerator.toString(),
          denominator: reasoningCost.denominator.toString(),
        });
      }
      if (nonReasoningQty.numerator > 0n) {
        const progBands = card.progressive[dim];
        const useProgressive = progBands !== undefined && !cliffTier?.rates[dim];
        const outCost = useProgressive
          ? evaluateProgressive(nonReasoningQty, progBands)
          : activeRates[dim]
            ? multiplyRational(nonReasoningQty, activeRates[dim]!)
            : ZERO_RATIONAL;
        totalRational = addRational(totalRational, outCost);
        if (collect) {
          components.push({
            dimension: dim,
            curve: useProgressive ? "PROGRESSIVE" : cliffTier?.rates[dim] ? "CLIFF" : "FLAT",
            raw_quantity: (BigInt(rawText) - reasoningQty.numerator).toString(),
            quantized_quantity: formatDecimalRational(nonReasoningQty),
            numerator: outCost.numerator.toString(),
            denominator: outCost.denominator.toString(),
          });
        }
      }
      continue;
    }

    const progBands = card.progressive[dim];
    let dimCost: ExactRational;
    let curve: "FLAT" | "CLIFF" | "PROGRESSIVE";
    if (progBands && !cliffTier?.rates[dim]) {
      dimCost = evaluateProgressive(quantized, progBands);
      curve = "PROGRESSIVE";
    } else {
      const rate = activeRates[dim];
      if (!rate || rate.numerator === 0n) continue;
      dimCost = multiplyRational(quantized, rate);
      curve = cliffTier?.rates[dim] ? "CLIFF" : "FLAT";
    }
    totalRational = addRational(totalRational, dimCost);
    if (collect) {
      components.push({
        dimension: dim,
        curve,
        raw_quantity: rawText,
        quantized_quantity: formatDecimalRational(quantized),
        numerator: dimCost.numerator.toString(),
        denominator: dimCost.denominator.toString(),
      });
    }
  }

  const finalRational = multiplyRational(totalRational, compiled.combinedMultiplier);
  const rawAtoms = ceilRational(finalRational);
  let totalAtoms = rawAtoms;
  let clampedBy: "MIN_CHARGE" | "MAX_CHARGE" | null = null;
  if (compiled.effectiveMinChargeAtoms !== null && totalAtoms < compiled.effectiveMinChargeAtoms) {
    totalAtoms = compiled.effectiveMinChargeAtoms;
    clampedBy = "MIN_CHARGE";
  }
  if (compiled.effectiveMaxChargeAtoms !== null && totalAtoms > compiled.effectiveMaxChargeAtoms) {
    totalAtoms = compiled.effectiveMaxChargeAtoms;
    clampedBy = "MAX_CHARGE";
  }

  return {
    currency: snapshot.currency,
    rate_card_id: snapshot.rate_card_id,
    matched_cliff_tier_index: cliffIndex,
    components,
    pre_modifier_numerator: totalRational.numerator.toString(),
    pre_modifier_denominator: totalRational.denominator.toString(),
    combined_multiplier: snapshot.combined_multiplier,
    raw_atoms: rawAtoms,
    clamped_by: clampedBy,
    total_atoms: totalAtoms,
  };
}

export function evaluateCompiledSnapshotAtoms(
  compiled: CompiledSnapshot,
  usage: Usage,
  inputCharacters?: string,
): bigint {
  return evaluateCompiledSnapshotInternal(compiled, usage, {
    inputCharacters,
    collectBreakdown: false,
    requireRatedDimensions: true,
  }).total_atoms;
}

export function evaluateSnapshotAtoms(
  snapshot: PricingSnapshot,
  usage: Usage,
  inputCharacters?: string,
): bigint {
  return evaluateCompiledSnapshotAtoms(compileSnapshot(snapshot), usage, inputCharacters);
}

export function resolveSnapshotCliffTier(snapshot: PricingSnapshot, usage: Usage): number | null {
  const { card } = compileSnapshot(snapshot);
  return selectCliffTierIndex(card, withTtlCliffEvidence(usage, card));
}

export function hasCompleteSnapshotUsage(snapshot: PricingSnapshot, usage: Usage): boolean {
  if (snapshot.basis === "REQUEST_COMPLETION") return true;
  if (snapshot.basis === "INPUT_CHARACTERS") return usage.characters !== undefined;
  let compiled: CompiledSnapshot;
  try {
    compiled = compileSnapshot(snapshot);
    validateUsage(usage);
    usage = withTtlCliffEvidence(usage, compiled.card);
  } catch {
    return false;
  }
  const { card } = compiled;
  if (card.formula !== null) return true;
  if (!hasCliffDriverEvidence(usage, card, true)) return false;
  const cliffIndex = selectCliffTierIndex(card, usage);
  const cliffTier = cliffIndex !== null && card.cliff ? card.cliff.tiers[cliffIndex]! : null;
  const activeRates: Partial<Record<Dimension, ExactRational>> = cliffTier
    ? { ...card.rates, ...cliffTier.rates }
    : card.rates;
  try {
    const checked = checkCacheWriteCompleteness(
      usage,
      activeRates,
      card.progressive,
      cliffTier?.rates,
    );
    if (card.raw.media_pricing === "partitioned")
      partitionMediaUsage(
        checked,
        (dim) => activeRates[dim] !== undefined || card.progressive[dim] !== undefined,
        (cliffTier?.reasoningRate ?? card.reasoningRate) !== null,
      );
    return hasRatedDimensionUsage(checked, card, activeRates, cliffTier, true);
  } catch {
    return false;
  }
}

export function evaluateSnapshotBreakdown(
  snapshot: PricingSnapshot,
  usage: Usage,
  inputCharacters?: string,
): CostBreakdown {
  return evaluateCompiledSnapshotInternal(compileSnapshot(snapshot), usage, {
    inputCharacters,
    collectBreakdown: true,
    requireRatedDimensions: true,
  });
}

export { dimensions };

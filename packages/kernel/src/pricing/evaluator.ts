import { DomainError } from "../errors.ts";
import { validateUsage } from "../validation.ts";
import { dimensions, type AttrValue, type Dimension, type Usage } from "@gateway/ai/values";
import { compileSnapshot, type CompiledSnapshot } from "./compile-snapshot.ts";
import {
  checkCacheWriteCompleteness,
  computeCliffDriverSum,
  evaluateStructuredSnapshot,
  hasCliffDriverEvidence,
  hasRatedDimensionUsage,
  hasRequiredSnapshotTokenUsage,
  missingSnapshotUsageDimensions,
  selectCliffTierIndex,
  withTtlCliffEvidence,
} from "./eval-structured.ts";
import { evaluateCompiledFormula, scaleMajorRationalToAtoms } from "./formula-eval.ts";
import { scaleAtomsToMajorRational } from "./formula-guardrails.ts";
import { partitionMediaUsage } from "./media-partition.ts";
import { ceilRational, multiplyRational, ZERO_RATIONAL } from "./rational.ts";
import type {
  CostBreakdown,
  CostComponentBreakdown,
  ExactRational,
  PricingSnapshot,
} from "./types.ts";

export {
  compileSnapshot,
  computeCliffDriverSum,
  dimensions,
  hasRequiredSnapshotTokenUsage,
  missingSnapshotUsageDimensions,
  type CompiledSnapshot,
};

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

type UsageNormalizationFlags = {
  readonly hasSplitCacheWrites: boolean;
  readonly hasAggregateCacheWrite: boolean;
  readonly hasReasoningRate: boolean;
};

const normalizationFlagsCache = new WeakMap<CompiledSnapshot, UsageNormalizationFlags>();

function getUsageNormalizationFlags(compiled: CompiledSnapshot): UsageNormalizationFlags {
  let flags = normalizationFlagsCache.get(compiled);
  if (!flags) {
    const { card } = compiled;
    flags = {
      hasSplitCacheWrites:
        card.activeDimensions.includes("cache_write_5m_tokens") ||
        card.activeDimensions.includes("cache_write_1h_tokens"),
      hasAggregateCacheWrite: card.activeDimensions.includes("cache_write_tokens"),
      hasReasoningRate:
        card.reasoningRate !== null ||
        (card.cliff?.tiers.some((tier) => tier.reasoningRate !== null) ?? false),
    };
    normalizationFlagsCache.set(compiled, flags);
  }
  return flags;
}

export function normalizeUsageForSnapshot(compiled: CompiledSnapshot, usage: Usage): Usage {
  const { hasSplitCacheWrites, hasAggregateCacheWrite, hasReasoningRate } =
    getUsageNormalizationFlags(compiled);

  let normalized = usage;
  if (
    hasSplitCacheWrites &&
    !hasAggregateCacheWrite &&
    normalized.cache_write_tokens !== undefined &&
    normalized.cache_write_5m_tokens === undefined &&
    normalized.cache_write_1h_tokens === undefined
  ) {
    normalized = {
      ...normalized,
      cache_write_5m_tokens: normalized.cache_write_tokens,
      cache_write_1h_tokens: "0",
    };
  } else if (
    !hasSplitCacheWrites &&
    hasAggregateCacheWrite &&
    normalized.cache_write_tokens === undefined &&
    (normalized.cache_write_5m_tokens !== undefined ||
      normalized.cache_write_1h_tokens !== undefined)
  ) {
    const total =
      BigInt(normalized.cache_write_5m_tokens ?? "0") +
      BigInt(normalized.cache_write_1h_tokens ?? "0");
    normalized = {
      ...normalized,
      cache_write_tokens: total.toString(),
    };
  }
  if (
    hasReasoningRate &&
    normalized.output_tokens !== undefined &&
    normalized.reasoning_tokens === undefined
  ) {
    normalized = {
      ...normalized,
      reasoning_tokens: "0",
    };
  }
  return normalized;
}

function evaluateFormulaSnapshot(
  compiled: CompiledSnapshot,
  rawUsage: Usage,
  options?: EvaluateSnapshotOptions,
): CostBreakdown {
  const { snapshot, card } = compiled;
  const formula = card.formula!;
  validateUsage(rawUsage);
  let supplierCostMajor: ExactRational | undefined;
  if (formula.usesSupplierCost) {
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
    formula.expr,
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
  if (compiled.effectiveMinChargeAtoms !== null && totalAtoms < compiled.effectiveMinChargeAtoms) {
    totalAtoms = compiled.effectiveMinChargeAtoms;
    clampedBy = "MIN_CHARGE";
  }
  if (compiled.effectiveMaxChargeAtoms !== null && totalAtoms > compiled.effectiveMaxChargeAtoms) {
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

export function evaluateCompiledSnapshotInternal(
  compiled: CompiledSnapshot,
  rawUsage: Usage,
  options?: EvaluateSnapshotOptions,
): CostBreakdown {
  if (compiled.card.formula !== null) {
    return evaluateFormulaSnapshot(compiled, rawUsage, options);
  }
  return evaluateStructuredSnapshot(compiled, rawUsage, options);
}

function normalizeEvalOptions(
  inputCharactersOrOptions: string | EvaluateSnapshotOptions | undefined,
): EvaluateSnapshotOptions {
  if (typeof inputCharactersOrOptions === "string") {
    return { inputCharacters: inputCharactersOrOptions };
  }
  return inputCharactersOrOptions ?? {};
}

export function evaluateCompiledSnapshotAtoms(
  compiled: CompiledSnapshot,
  usage: Usage,
  inputCharactersOrOptions?: string | EvaluateSnapshotOptions,
): bigint {
  return evaluateCompiledSnapshotInternal(compiled, usage, {
    requireRatedDimensions: true,
    ...normalizeEvalOptions(inputCharactersOrOptions),
    collectBreakdown: false,
  }).total_atoms;
}

export function evaluateSnapshotAtoms(
  snapshot: PricingSnapshot,
  usage: Usage,
  inputCharactersOrOptions?: string | EvaluateSnapshotOptions,
): bigint {
  return evaluateCompiledSnapshotAtoms(compileSnapshot(snapshot), usage, inputCharactersOrOptions);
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
    if (card.raw.media_pricing === "partitioned") {
      partitionMediaUsage(
        checked,
        (dim) => activeRates[dim] !== undefined || card.progressive[dim] !== undefined,
        (cliffTier?.reasoningRate ?? card.reasoningRate) !== null,
      );
    }
    return hasRatedDimensionUsage(checked, card, activeRates, cliffTier, true);
  } catch {
    return false;
  }
}

export function evaluateSnapshotBreakdown(
  snapshot: PricingSnapshot,
  usage: Usage,
  inputCharactersOrOptions?: string | EvaluateSnapshotOptions,
): CostBreakdown {
  return evaluateCompiledSnapshotInternal(compileSnapshot(snapshot), usage, {
    requireRatedDimensions: true,
    ...normalizeEvalOptions(inputCharactersOrOptions),
    collectBreakdown: true,
  });
}

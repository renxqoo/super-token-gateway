import { DomainError } from "../errors.ts";
import { partitionLongCacheWrites, validateUsage } from "../validation.ts";
import type { Dimension, Usage } from "@gateway/ai/values";
import type { CompiledProgressiveBand } from "./compiler.ts";
import type { CompiledSnapshot } from "./compile-snapshot.ts";
import { partitionMediaUsage } from "./media-partition.ts";
import {
  addRational,
  ceilRational,
  compareRational,
  formatDecimalRational,
  multiplyRational,
  parseDecimalToRational,
  quantizeQuantity,
  reduceRational,
  ZERO_RATIONAL,
} from "./rational.ts";
import {
  checkCacheWriteCompleteness,
  computeCliffDriverSum,
  hasCliffDriverEvidence,
  hasRatedDimensionUsage,
  hasRequiredSnapshotTokenUsage,
  hasRequiredTokenCounts,
  missingSnapshotUsageDimensions,
  selectCliffTierIndex,
  withTtlCliffEvidence,
} from "./usage-evidence.ts";
import { isDecimalDimension } from "./validate.ts";
import type { CostBreakdown, CostComponentBreakdown, ExactRational } from "./types.ts";

export {
  checkCacheWriteCompleteness,
  computeCliffDriverSum,
  hasCliffDriverEvidence,
  hasRatedDimensionUsage,
  hasRequiredSnapshotTokenUsage,
  missingSnapshotUsageDimensions,
  selectCliffTierIndex,
  withTtlCliffEvidence,
};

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

export type StructuredEvalOptions = {
  inputCharacters?: string | undefined;
  forcedCliffTierIndex?: number | null | undefined;
  collectBreakdown?: boolean;
  skipRequiredTokenCheck?: boolean;
  requireRatedDimensions?: boolean;
};

export function evaluateStructuredSnapshot(
  compiled: CompiledSnapshot,
  rawUsage: Usage,
  options?: StructuredEvalOptions,
): CostBreakdown {
  const { snapshot, card } = compiled;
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
    if (card.raw.media_pricing === "partitioned") {
      effectiveUsage = partitionMediaUsage(
        effectiveUsage,
        (dim) => activeRates[dim] !== undefined || card.progressive[dim] !== undefined,
        activeReasoningRate !== null,
      );
    }
  }

  if (activeRates.cache_write_12h_tokens !== undefined) {
    effectiveUsage = partitionLongCacheWrites(effectiveUsage);
  }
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

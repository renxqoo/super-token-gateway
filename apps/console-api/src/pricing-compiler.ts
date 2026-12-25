import {
  computePriceVersionDigest,
  loadCompiledPricingPlan,
  loadCurrencyDecimalsMap,
  type FxRateRow,
  type PriceVersionRow,
} from "@gateway/db";
import {
  atomRationalToDisplayRateString,
  backfillCardCeilings,
  convertLegacyRatesToPriceVersionPayload,
  convertSignedAtomsByActiveFx as kernelConvertSignedAtomsByActiveFx,
  extractLegacyRatesFromPriceVersion,
  hydrateRateCard as hydrateRateCardFromRow,
  type CompiledRatingPlan,
  type CurrencyCode,
  type CurrencyDecimalsMap,
  type PricingModelSpec,
} from "@gateway/kernel";
import type { SQL } from "bun";

export {
  atomRationalToDisplayRateString,
  backfillCardCeilings,
  computePriceVersionDigest,
  convertLegacyRatesToPriceVersionPayload,
  extractLegacyRatesFromPriceVersion,
  hydrateRateCardFromRow,
  loadCurrencyDecimalsMap,
};

export type PricingModelRef = PricingModelSpec;
export type ActiveFxRow = FxRateRow;
export type PriceVersionDbRow = PriceVersionRow;

export type CompiledConsolePricing = {
  readonly pricingPlan: CompiledRatingPlan;
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly modelsById: ReadonlyMap<string, PricingModelRef>;
  readonly modelsByPublicId: ReadonlyMap<string, PricingModelRef>;
  readonly modifierNamesById: ReadonlyMap<string, string>;
};

export async function loadCompiledConsolePricing(
  db: SQL,
  ratedAtIso?: string,
): Promise<CompiledConsolePricing> {
  const cutoffIso = ratedAtIso ?? new Date().toISOString();
  const loaded = await loadCompiledPricingPlan(db, { ratedAtIso: cutoffIso });
  return {
    pricingPlan: loaded.pricingPlan,
    currencyDecimals: loaded.currencyDecimals,
    modelsById: loaded.modelsById,
    modelsByPublicId: loaded.modelsByPublicId,
    modifierNamesById: loaded.modifierNamesById,
  };
}

export function convertSignedAtomsByActiveFx(input: {
  readonly atoms: bigint;
  readonly fromCurrency: CurrencyCode;
  readonly toCurrency: CurrencyCode;
  readonly activeFxRows: readonly ActiveFxRow[];
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly pointsPerUsdFallback: bigint;
}): bigint | null {
  return kernelConvertSignedAtomsByActiveFx({
    atoms: input.atoms,
    fromCurrency: input.fromCurrency,
    toCurrency: input.toCurrency,
    fxRows: input.activeFxRows,
    decimalsMap: input.currencyDecimals,
    pointsPerUsdFallback: input.pointsPerUsdFallback,
  });
}

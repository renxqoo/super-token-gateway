import {
  computePricingTablesDigest,
  queryNextPricingTransitionDelayMs,
  queryPricingMetadata,
  queryPricingRules,
  queryPricingTables,
  type LoadedPricingMetadata,
  type LoadedPricingRules,
  type LoadedPricingTables,
} from "@gateway/db";
import {
  compileRatingPlanFromRows,
  type CompiledRatingPlan,
  type CurrencyDecimalsMap,
  type PricingModelSpec,
} from "@gateway/kernel";
import type { ModelPricingMeta } from "./pricing.ts";

export {
  computePricingTablesDigest,
  queryNextPricingTransitionDelayMs,
  queryPricingMetadata,
  queryPricingRules,
  queryPricingTables,
  type LoadedPricingMetadata,
  type LoadedPricingRules,
  type LoadedPricingTables,
};

export type PricingModelRef = PricingModelSpec;

export type CompiledGatewayPricing = {
  readonly pricingPlan: CompiledRatingPlan;
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly pricingMetaByModelId: ReadonlyMap<string, ModelPricingMeta>;
};

export function compileGatewayPricing(
  tables: LoadedPricingTables,
  modelsById: ReadonlyMap<string, PricingModelRef>,
): CompiledGatewayPricing {
  const compiled = compileRatingPlanFromRows({
    currencyRows: tables.currencyRows,
    fxRows: tables.fxRows,
    activePriceRows: tables.activePriceRows,
    referencedPriceRows: tables.referencedPriceRows,
    modifierRows: tables.modifierRows,
    overrideRows: tables.overrideRows,
    modelsById,
  });
  return {
    pricingPlan: compiled.pricingPlan,
    currencyDecimals: compiled.currencyDecimals,
    pricingMetaByModelId: compiled.rateCardMetaByModelId,
  };
}

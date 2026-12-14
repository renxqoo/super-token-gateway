import type { ModelPriceRow } from '../model-catalog-contract';
export type { PricingSummary } from '../model-catalog-contract';

export interface PricingRate extends ModelPriceRow {
  id: string;
}

export function createPricingRates(rows: readonly ModelPriceRow[]): PricingRate[] {
  return rows.map((row) => ({ ...row, id: row.code }));
}

export function hasPricingConditions(rate: PricingRate): boolean {
  return (
    rate.contextRange !== undefined ||
    rate.resolution !== null ||
    rate.durations.length > 0 ||
    rate.generateAudio !== null
  );
}

export function needsPricingDetails(rates: readonly PricingRate[]): boolean {
  return (
    rates.some(hasPricingConditions) ||
    new Set(rates.map((rate) => `${rate.category}:${rate.unit}`)).size < rates.length
  );
}

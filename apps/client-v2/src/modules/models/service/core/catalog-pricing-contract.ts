import type {
  CatalogDirectoryPrice,
  DirectoryRate as CatalogDirectoryRate,
  ModelPriceRow as CatalogPriceRow,
  PricingSummary,
} from '../../model-catalog-contract';
import type { CoreModelQuote } from '../../model-runtime-contract';
export type { ContextTokenRange } from '../../model-catalog-contract';

export type ModelPriceRow = Omit<
  CatalogPriceRow,
  'category' | 'discount' | 'discounted' | 'durationPrices'
>;
export type PriceRow = CatalogPriceRow;
export type PriceSummary = PricingSummary;
export type DirectoryRate = CatalogDirectoryRate;
export type DirectoryPrice = CatalogDirectoryPrice;

export interface CatalogPricing {
  status: 'available' | 'unavailable';
  currency: 'CREDITS';
  microPerCredit: 10000;
  rows: PriceRow[];
  summaries: PriceSummary[];
  directoryPrice: DirectoryPrice;
  textQuote: CoreModelQuote | null;
}

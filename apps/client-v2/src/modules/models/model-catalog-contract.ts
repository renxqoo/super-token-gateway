import type { AudioCapabilities, VisualCapabilities } from '../playground';
import type { VideoQuote, VideoQuoteRate } from './video-quote';
import type { DetailPriceGroup } from './detail-pricing-contract';
import type { CoreModelQuote } from './model-runtime-contract';

export interface ContextTokenRange {
  minExclusive: number;
  maxInclusive?: number;
}

export interface OfficialTokenPrice {
  input: string;
  output: string;
}

export interface PricingSummary {
  category: 'input' | 'output' | 'image' | 'video';
  unit: 'million_tokens' | 'image' | 'second';
  minimum: string;
  maximum: string;
  standardPriceMicro?: string;
  discount: number | null;
  discounted: boolean;
  resolution: string | null;
}

export interface DirectoryRate {
  discounted: boolean;
  priceMicro: string;
  standardPriceMicro?: string;
  unit: ModelPriceRow['unit'];
  resolution: string | null;
}

export type CatalogDirectoryPrice =
  | { kind: 'token'; input: DirectoryRate; output: DirectoryRate; discount: number | null }
  | { kind: 'single'; rate: DirectoryRate; discount: number | null }
  | { kind: 'details'; discount: number | null; minimum?: VideoQuoteRate }
  | null;

export interface ModelPriceRow {
  category: PricingSummary['category'];
  discount: number | null;
  discounted: boolean;
  durationPrices: readonly { duration: number; priceMicro: string; standardPriceMicro?: string }[];
  code: string;
  unit: 'million_tokens' | 'image' | 'second';
  priceMicro: string;
  standardPriceMicro?: string;
  officialPriceMicro?: string;
  tokenDirection?: 'input' | 'output';
  contextRange?: ContextTokenRange;
  resolution: string | null;
  durations: readonly number[];
  generateAudio: boolean | null;
}

export interface ModelCatalogDetail {
  modelName: string;
  displayName?: string;
  kind: 'text' | 'image' | 'video';
  available: boolean;
  supportsChat?: boolean;
  supportsSpeech?: boolean;
  audioCapabilities?: AudioCapabilities;
  priceVersion?: number;
  rows: readonly ModelPriceRow[];
  priceGroups: readonly DetailPriceGroup[];
  pricingStatus: 'available' | 'unavailable';
  summaries: readonly PricingSummary[];
  directoryPrice: CatalogDirectoryPrice;
  videoQuote?: VideoQuote;
  videoDurations?: readonly number[];
  officialTokenPrice?: OfficialTokenPrice;
  textQuote: CoreModelQuote | null;
  mediaGeneration?: VisualCapabilities | null;
}

export type ModelCatalogResource =
  | { status: 'available'; detail: ModelCatalogDetail | null }
  | { status: 'unavailable' };

import type { ContextTokenRange } from './model-catalog-contract';
import type { VideoQuoteCondition, VideoQuoteFee, VideoQuoteUnit } from './video-quote';

export interface DetailPriceRate extends Omit<VideoQuoteFee, 'unit'> {
  unit: VideoQuoteUnit | 'image';
  category?: 'input' | 'output' | 'image' | 'video';
  cache?: true;
}

export interface DetailPriceGroup {
  id: string;
  contextRange?: ContextTokenRange;
  conditions: readonly VideoQuoteCondition[];
  durations: readonly number[];
  rates: readonly DetailPriceRate[];
}

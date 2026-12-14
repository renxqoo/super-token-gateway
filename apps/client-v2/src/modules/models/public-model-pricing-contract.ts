import type { ModelCapabilityFacts } from './capabilities/model-capability-data';
import type { PublishedModelAsset, PublishedModelKind } from './published-model-contract';
import type { DetailPriceGroup } from './detail-pricing-contract';
import type {
  ModelPriceRow,
  PricingSummary,
  CatalogDirectoryPrice,
  OfficialTokenPrice,
} from './model-catalog-contract';

export interface CorePricingRow extends ModelPriceRow {}

export interface CoreModelPricing {
  modelId: string;
  modelName: string;
  displayName?: string;
  available: boolean;
  supportsChat?: boolean;
  trialKinds?: readonly PublishedModelKind[];
  priceVersion?: number;
  rows: readonly CorePricingRow[];
  pricingStatus: 'available' | 'unavailable';
  summaries: readonly PricingSummary[];
  directoryPrice: CatalogDirectoryPrice;
  priceGroups?: readonly DetailPriceGroup[];
  officialTokenPrice?: OfficialTokenPrice;
}

export type PublicModelPricing =
  | {
      status: 'available';
      models: readonly CoreModelPricing[];
      incomplete?: boolean;
      unavailableModelIds?: readonly string[];
    }
  | { status: 'unavailable' };

export interface ModelPricingModel extends ModelCapabilityFacts {
  id: string;
  modelId: string;
  name: string;
  developer: string;
  slug?: string;
  logo?: PublishedModelAsset;
  developerLogo?: PublishedModelAsset;
  contextWindowTokens?: number | null;
  maxOutputTokens?: number | null;
}

export function canTryModel({
  modelId,
  modelKind,
  price,
  priceUnavailable,
}: {
  modelId: string;
  modelKind: PublishedModelKind;
  price?: CoreModelPricing | null;
  priceUnavailable: boolean;
}) {
  return (
    !priceUnavailable &&
    price?.modelId === modelId &&
    price.modelName === modelId &&
    price.available &&
    price.trialKinds?.includes(modelKind) === true
  );
}

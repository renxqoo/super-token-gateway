import type {
  CoreModelPricing,
  PublishedModelCard,
  PublishedModelAsset,
  PublishedCategoryFacet,
  PublishedModelKind,
} from '../models';

export type PricingCategory = PublishedModelCard['category']['key'];

export interface PricingEntry {
  id: string;
  modelId: string;
  name: string;
  slug: string;
  developer: string;
  category: PricingCategory;
  modelKind: PublishedModelKind;
  contextWindowTokens: number | null;
  logo?: PublishedModelAsset;
  developerLogo?: PublishedModelAsset;
  priceUnavailable: boolean;
  price?: CoreModelPricing;
}

export type PricingDirectoryResource =
  | { status: 'unavailable' }
  | {
      status: 'ready';
      entries: PricingEntry[];
      categories: PublishedCategoryFacet[];
      pricesUnavailable: boolean;
    };

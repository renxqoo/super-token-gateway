import type { PublishedContentPage, PublishedModelCard } from '../published-model-contract';
import type { PublicModelPricing } from '../public-model-pricing-contract';
import type { CatalogModelPreviews } from './catalog-model-preview';

export type CatalogPage = PublishedContentPage<PublishedModelCard> & {
  pricing: PublicModelPricing;
  previews: CatalogModelPreviews;
};

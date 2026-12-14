import type { HomeMedium } from './home-showcase-contract';
import type { CoreModelPricing, PublishedModelAsset, PublishedModelKind } from '../models';

export interface HomeCatalogModel {
  id: string;
  developerId: string | null;
  slug: string;
  name: string;
  developer: string;
  developerLogo: PublishedModelAsset | null;
  summary: string;
  medium: HomeMedium | 'embedding';
  href: string;
  tasks: string[];
  preview: {
    url: string;
    alt: string;
    width?: number | null;
    height?: number | null;
    sourceLabel?: string;
    sourceUrl?: string;
  } | null;
  price: CoreModelPricing | null;
  modelId: string;
  modelKind: PublishedModelKind;
  priceUnavailable: boolean;
}

export interface HomeCatalogSection {
  state: 'ready' | 'empty' | 'unavailable';
  models: HomeCatalogModel[];
}

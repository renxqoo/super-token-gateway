import 'server-only';

export { catalogPreviews } from './catalog/catalog-previews';

export {
  getPublishedModel,
  getPublishedModels,
  getPublishedModelPage,
} from './service/cms/read-published-models.server';
export { readPublishedModelsQuery } from './service/cms/published-model-query.server';
export { getModelFooterGroups } from './service/cms/read-model-footer.server';
export type {
  PublishedModel,
  PublishedModelCard,
  PublishedModelAsset,
  PublishedModelTranslation,
  PublishedModelsQuery,
  PublishedContentPage,
} from './published-model-contract';
export { publishedModelMetadata } from './published/published-model-metadata';

export { parseModelCard as parsePublishedModelCard } from './service/cms/parse-model-card.server';

export { getPublicModelQuotes } from './service/core/read-public-quotes.server';
export type { CoreModelQuote, PublicModelQuotes } from './model-runtime-contract';

export type { PublishedModelFacets } from './published-model-contract';

export { modelDocumentationDateLabels } from './published/model-documentation-date-labels';

export { serializePublishedModelStructuredData } from './published/published-model-structured-data';

export { readModelPage, readModelPreviewPage } from './service/cms/read-model-documentation.server';

export { matchesRequestExample } from './integration/integration-contract';
export { readModelIntegrations } from './service/cms/read-model-integrations.server';

export { readModelCatalog } from './service/core/read-model-catalog.server';
export type { ModelCatalogResource } from './model-catalog-contract';
export {
  getPublicCatalogModelPricing,
  getPublicModelPricing,
  getPublicPricingCatalog,
} from './service/core/read-public-model-pricing.server';

export { getPublishedModelIndex } from './service/cms/read-published-model-index.server';
export type { PublishedModelIndex } from './model-index-contract';

export {
  isCatalogModelId,
  projectCatalogModel as projectGatewayCatalogModel,
} from './service/core/catalog-projection.server';

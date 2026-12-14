import 'server-only';
import { cache } from 'react';
import {
  getPublishedModels,
  getPublicModelPricing,
  getPublicPricingCatalog,
} from '../models/server';
import { ContentReadError, readAvailableContent } from '../../lib/content/server';
import { type PublishedModelCard, type CoreModelPricing } from '../models';
import type { PricingDirectoryResource } from './pricing-contract';

export const readPricingDirectory = cache(
  async (locale: string): Promise<PricingDirectoryResource> => {
    const [publication, catalog] = await Promise.all([
      readAvailableContent(readAllModels(locale)),
      getPublicPricingCatalog(locale),
    ]);
    if (publication === null) return { status: 'unavailable' };
    const { models, categories } = publication;
    const prices = new Map<string, CoreModelPricing>(
      catalog.status === 'available' ? catalog.models.map((price) => [price.modelName, price]) : [],
    );
    const unavailable =
      catalog.status === 'unavailable'
        ? new Set(models.map((model) => model.modelId))
        : await completePricing(prices, models, locale);
    for (const model of models) {
      if (prices.get(model.modelId)?.pricingStatus === 'unavailable')
        unavailable.add(model.modelId);
    }
    return {
      status: 'ready',
      categories,
      pricesUnavailable: unavailable.size > 0,
      entries: models.map((model) => ({
        id: model.id,
        modelId: model.modelId,
        priceUnavailable: unavailable.has(model.modelId),
        name: model.name,
        slug: model.slug,
        developer: model.developer,
        category: model.category.key,
        modelKind: model.modelKind,
        contextWindowTokens: model.specifications.contextWindowTokens,
        logo: model.logo ?? undefined,
        developerLogo: model.developerLogo ?? undefined,
        price: prices.get(model.modelId),
      })),
    };
  },
);

async function completePricing(
  prices: Map<string, CoreModelPricing>,
  models: PublishedModelCard[],
  locale: string,
) {
  const missing = models.filter((model) => !prices.has(model.modelId));
  const unavailable = new Set<string>();
  for (let offset = 0; offset < missing.length; offset += 16) {
    const resources = await Promise.all(
      missing
        .slice(offset, offset + 16)
        .map((model) => getPublicModelPricing([model.modelId], { locale })),
    );
    for (const [index, resource] of resources.entries()) {
      if (resource.status === 'unavailable') unavailable.add(missing[offset + index].modelId);
      else for (const price of resource.models) prices.set(price.modelId, price);
    }
  }
  return unavailable;
}

async function readAllModels(locale: string) {
  const first = await getPublishedModels(locale, { page: 1, limit: 100, sort: 'order' });
  validatePage(first, 1, first);
  const models: PublishedModelCard[] = [...first.docs];
  for (let page = 2; page <= first.totalPages; page += 4) {
    const pages = await Promise.all(
      Array.from({ length: Math.min(4, first.totalPages - page + 1) }, async (_, offset) => {
        const number = page + offset;
        const next = await getPublishedModels(locale, { page: number, limit: 100, sort: 'order' });
        validatePage(next, number, first);
        return next;
      }),
    );
    for (const next of pages) models.push(...next.docs);
  }
  if (
    new Set(models.map((model) => model.id)).size !== models.length ||
    new Set(models.map((model) => model.slug)).size !== models.length
  )
    throw new ContentReadError('invalid-response');
  return {
    models,
    categories: first.facets.categories,
  };
}

function validatePage(
  value: Awaited<ReturnType<typeof getPublishedModels>>,
  page: number,
  first: Awaited<ReturnType<typeof getPublishedModels>>,
) {
  if (
    value.page !== page ||
    value.limit !== 100 ||
    value.totalDocs !== first.totalDocs ||
    value.totalPages !== Math.ceil(first.totalDocs / 100) ||
    value.docs.length !== Math.min(100, Math.max(0, first.totalDocs - (page - 1) * 100))
  )
    throw new ContentReadError('invalid-response');
}

import 'server-only';
import { ContentReadError } from '../../lib/content/server';
import { walletCreditsPerUsd } from '../../lib/credits';
import { canTryModel, type CoreModelPricing } from '../../modules/models';
import {
  getPublishedModels,
  getPublicCatalogModelPricing,
  type PublishedModelsQuery,
  type PublishedModelCard,
} from '../../modules/models/server';

function withinBudget(price: CoreModelPricing, budget: PublishedModelsQuery['budget']) {
  if (!budget) return true;
  const item = price.directoryPrice;
  if (!item || price.pricingStatus !== 'available') return false;
  const cost =
    item.kind === 'details'
      ? Number(item.minimum?.priceCredits) / walletCreditsPerUsd
      : Number(item.kind === 'token' ? item.input.priceMicro : item.rate.priceMicro) / 1_000_000;
  if (!Number.isFinite(cost) || cost < 0) return false;
  if (budget === 'under1') return cost < 1;
  if (budget === '1to10') return cost >= 1 && cost < 10;
  return cost >= 10;
}

export async function readCatalog(
  locale: string,
  query: PublishedModelsQuery,
  options: NonNullable<Parameters<typeof getPublishedModels>[2]>,
) {
  const { budget, availableOnly, ...filters } = query;
  const priceFor = (docs: PublishedModelCard[]) =>
    getPublicCatalogModelPricing(
      docs.map((model) => model.modelId),
      options.signal,
      locale,
    );
  if (!budget && !availableOnly) {
    const publication = await getPublishedModels(locale, filters, options);
    return { publication, pricing: await priceFor(publication.docs) };
  }
  const batch = (page: number) =>
    getPublishedModels(
      locale,
      { ...filters, page, limit: 100 },
      page === 1 ? options : { signal: options.signal },
    );
  const first = await batch(1);
  const { limit = 20, page = 1 } = query;
  const start = (page - 1) * limit;
  const rows = await selectRows({
    first,
    batch,
    priceFor,
    query,
    start,
    limit,
  });
  return catalogPage(first, rows, { page, limit });
}
function catalogPage(
  first: Awaited<ReturnType<typeof getPublishedModels>>,
  rows: Awaited<ReturnType<typeof selectRows>>,
  { page, limit }: { page: number; limit: number },
) {
  const { docs, totalDocs, models, incomplete } = rows;
  const totalPages = Math.ceil(totalDocs / limit);
  return {
    publication: {
      ...first,
      docs,
      page,
      limit,
      totalDocs,
      totalPages,
      hasPrevPage: page > 1,
      hasNextPage: page < totalPages,
    },
    pricing: {
      status: 'available' as const,
      models,
      ...(incomplete && { incomplete }),
    },
  };
}

async function selectRows({
  first,
  batch,
  priceFor,
  query,
  start,
  limit,
}: {
  first: Awaited<ReturnType<typeof getPublishedModels>>;
  batch: (index: number) => ReturnType<typeof getPublishedModels>;
  priceFor: (docs: PublishedModelCard[]) => ReturnType<typeof getPublicCatalogModelPricing>;
  query: PublishedModelsQuery;
  start: number;
  limit: number;
}) {
  const docs: PublishedModelCard[] = [];
  const models: CoreModelPricing[] = [];
  let incomplete = false;
  let confirmed = first.totalDocs === 0;
  const seen = new Set<string>();
  let totalDocs = 0;
  for (let index = 1; index <= first.totalPages; index++) {
    const slice = index === 1 ? first : await batch(index);
    if (slice.totalDocs !== first.totalDocs) throw new ContentReadError('unavailable');
    const pricing = await priceFor(slice.docs);
    if (pricing.status !== 'available') {
      incomplete = true;
      continue;
    }
    confirmed = true;
    if (pricing.unavailableModelIds?.length) incomplete = true;
    const prices = new Map(pricing.models.map((item) => [item.modelId, item]));
    for (const doc of slice.docs) {
      if (seen.has(doc.id)) throw new ContentReadError('unavailable');
      seen.add(doc.id);
      const price = prices.get(doc.modelId);
      if (!matches(doc, price, query)) continue;
      if (totalDocs >= start && docs.length < limit) {
        docs.push(doc);
        models.push(price);
      }
      totalDocs++;
    }
  }
  if (!confirmed) throw new ContentReadError('unavailable');
  return { docs, totalDocs, models, incomplete };
}

function matches(
  doc: PublishedModelCard,
  price: CoreModelPricing | undefined,
  query: PublishedModelsQuery,
): price is CoreModelPricing {
  return (
    !!price &&
    (!query.availableOnly ||
      canTryModel({
        modelId: doc.modelId,
        modelKind: doc.modelKind,
        price,
        priceUnavailable: false,
      })) &&
    withinBudget(price, query.budget)
  );
}

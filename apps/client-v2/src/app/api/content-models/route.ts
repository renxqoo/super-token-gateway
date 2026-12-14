import type { PublicModelPricing } from '../../../modules/models';
import { readCatalog } from '../../_catalog/read-catalog.server';
import { ContentReadError } from '../../../lib/content/server';
import { readPublishedModelsQuery, catalogPreviews } from '../../../modules/models/server';

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  try {
    if ([...params.keys()].some((key) => params.getAll(key).length !== 1))
      throw new ContentReadError('rejected');
    const locale = params.get('locale');
    if (!locale || !/^[a-z]{2,8}(?:-[a-zA-Z0-9]{2,8})*$/.test(locale))
      throw new ContentReadError('rejected');
    params.delete('locale');
    const readiness = params.get('view') === 'readiness';
    if (readiness) {
      params.delete('view');
      if ([...params.keys()].some((key) => key !== 'page' && key !== 'limit'))
        throw new ContentReadError('rejected');
    }
    const query = readPublishedModelsQuery(Object.fromEntries(params));
    const { publication: page, pricing } = await readCatalog(locale, query, {
      signal: request.signal,
    });
    if (readiness) return readinessResponse(page, pricing);
    const previews = catalogPreviews(page.docs);
    return Response.json(
      { ...page, pricing, previews },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    const status = error instanceof ContentReadError && error.reason === 'rejected' ? 400 : 503;
    return Response.json(
      { error: 'catalog_unavailable' },
      { status, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

function readinessResponse(
  page: Awaited<ReturnType<typeof readCatalog>>['publication'],
  pricing: PublicModelPricing,
) {
  const confirmed = pricing.status === 'available' ? pricing : null;
  const prices = new Map(confirmed?.models.map((item) => [item.modelId, item]));
  const models = page.docs.map(({ modelId }) => {
    if (!confirmed || confirmed.unavailableModelIds?.includes(modelId))
      return { modelId, quote: 'unknown' };
    const price = prices.get(modelId);
    if (!price) return { modelId, quote: 'missing' };
    return {
      modelId,
      quote: price.pricingStatus === 'available' && price.directoryPrice ? 'priced' : 'unknown',
      available: price.available,
    };
  });
  return Response.json(
    { models, hasNextPage: page.hasNextPage },
    { headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } },
  );
}

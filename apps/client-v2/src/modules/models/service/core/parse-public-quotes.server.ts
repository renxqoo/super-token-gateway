import 'server-only';
import { catalogData, projectCatalogModel } from './catalog-projection.server';

export { PublicQuoteError } from './public-quote-error.server';
import { PublicQuoteError } from './public-quote-error.server';

export function parsePublicQuotePage(value: unknown) {
  const data = catalogData(value);
  if (
    !Array.isArray(data.items) ||
    data.items.length > 100 ||
    typeof data.page !== 'number' ||
    !Number.isSafeInteger(data.page) ||
    data.page < 1 ||
    data.size !== 100 ||
    typeof data.total !== 'number' ||
    !Number.isSafeInteger(data.total) ||
    data.total < 0 ||
    data.total > 10000 ||
    data.items.length !== Math.min(100, Math.max(0, data.total - (data.page - 1) * 100))
  )
    throw new PublicQuoteError('invalid-response');
  const details = data.items.map((entry) => projectCatalogModel(entry, data));
  const itemNames = details.map((detail) => detail.modelName);
  if (new Set(itemNames).size !== details.length) throw new PublicQuoteError('invalid-response');
  return {
    page: data.page,
    total: data.total,
    itemNames,
    quotes: details.flatMap((detail) => (detail.textQuote ? [detail.textQuote] : [])),
  };
}

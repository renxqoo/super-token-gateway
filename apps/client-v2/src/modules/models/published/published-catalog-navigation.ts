import type { PublishedModelCard, PublishedModelsQuery } from '../published-model-contract';

export function publishedCatalogHref(query: PublishedModelsQuery, hash = '') {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined)
      params.set(key, Array.isArray(value) ? value.join(',') : String(value));
  const suffix = params.toString();
  return `/models${suffix ? `?${suffix}` : ''}${hash}`;
}

export function publishedModelHref(
  model: PublishedModelCard,
  query: PublishedModelsQuery,
  hash = '',
) {
  const catalog = publishedCatalogHref(query, hash);
  if (catalog === '/models') return `/models/${model.slug}`;
  const params = new URLSearchParams({ catalog });
  return `/models/${model.slug}?${params}`;
}

export function safePublishedCatalogHref(value: unknown) {
  if (typeof value !== 'string' || value.length > 4096) return '/models';
  try {
    const url = new URL(value, 'https://oneaster.invalid');
    if (url.origin !== 'https://oneaster.invalid' || url.pathname !== '/models') return '/models';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/models';
  }
}

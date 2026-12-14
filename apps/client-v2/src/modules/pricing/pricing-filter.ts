import type { PricingCategory, PricingEntry } from './pricing-contract';
import { parseEstimatorRate } from './pricing-estimator-rates';

function hasPublishedRate(entry: PricingEntry): boolean {
  return (
    (entry.price?.summaries.length ?? 0) > 0 ||
    (entry.price?.directoryPrice?.kind === 'details' && Boolean(entry.price.directoryPrice.minimum))
  );
}

export function orderPricedFirst(entries: readonly PricingEntry[]): PricingEntry[] {
  const indexed = entries.map((entry, index) => {
    const rate = parseEstimatorRate(entry);
    const priced = hasPublishedRate(entry) || rate !== null;
    const discount = rate?.discountRatio ?? 0;
    return { entry, index, priced, discount };
  });
  return indexed
    .toSorted((a, b) => {
      if (a.priced !== b.priced) return a.priced ? -1 : 1;
      if (a.discount !== b.discount) return b.discount - a.discount;
      return a.index - b.index;
    })
    .map(({ entry }) => entry);
}

export function filterPricingEntries(
  entries: readonly PricingEntry[],
  category: PricingCategory,
  search: string,
) {
  const query = search.trim().normalize('NFKC').toLowerCase();
  return entries.filter(
    (entry) =>
      (category === 'all' || entry.category === category) &&
      [entry.name, entry.modelId, entry.developer].some((value) =>
        value.normalize('NFKC').toLowerCase().includes(query),
      ),
  );
}

export function selectTopProviders(entries: readonly PricingEntry[], limit = 6): string[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (!entry.developer) continue;
    counts.set(entry.developer, (counts.get(entry.developer) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([developer]) => developer);
}

import 'server-only';
import { cache } from 'react';
import { readAvailableContent } from '../../../lib/content/server';
import { walletCreditsPerUsd } from '../../../lib/credits';
import { type CoreModelPricing, type PublishedModelCard } from '../../models';
import { getPublishedModels, getPublicPricingCatalog } from '../../models/server';
import type { AuthShowcaseRate } from '../auth-showcase';

interface CandidateRate {
  id: string;
  developer: string;
  kind: PublishedModelCard['modelKind'];
  label: string;
  price: string;
  discountRatio: number;
  order: number;
}

const PREFERRED_KINDS = ['image', 'video', 'text'] as const;
const MAX_SHOWCASE_ROWS = 3;

export const readAuthShowcaseRates = cache(
  async (locale: string): Promise<readonly AuthShowcaseRate[]> => {
    const [publication, catalog] = await Promise.all([
      readAvailableContent(getPublishedModels(locale, { page: 1, limit: 100, sort: 'order' })),
      getPublicPricingCatalog(locale).catch(() => ({ status: 'unavailable' as const })),
    ]);
    if (!publication || catalog.status !== 'available') return [];
    const prices = new Map<string, CoreModelPricing>(
      catalog.models.map((price) => [price.modelName, price]),
    );
    return selectAuthShowcaseRates(publication.docs, prices);
  },
);

export function selectAuthShowcaseRates(
  models: readonly PublishedModelCard[],
  prices: ReadonlyMap<string, CoreModelPricing>,
): readonly AuthShowcaseRate[] {
  const candidates = models
    .flatMap((model, order) => {
      const candidate = extractCandidate(model, prices.get(model.modelId), order);
      return candidate ? [candidate] : [];
    })
    .toSorted((a, b) => b.discountRatio - a.discountRatio || a.order - b.order);

  const picked: CandidateRate[] = [];
  const usedIds = new Set<string>();
  const usedDevelopers = new Set<string>();

  for (const kind of PREFERRED_KINDS) {
    const match =
      candidates.find((item) => item.kind === kind && !usedDevelopers.has(item.developer)) ??
      candidates.find((item) => item.kind === kind);
    if (!match || usedIds.has(match.id)) continue;
    picked.push(match);
    usedIds.add(match.id);
    if (match.developer) usedDevelopers.add(match.developer);
  }

  for (const item of candidates) {
    if (picked.length >= MAX_SHOWCASE_ROWS) break;
    if (usedIds.has(item.id) || (item.developer && usedDevelopers.has(item.developer))) continue;
    picked.push(item);
    usedIds.add(item.id);
    if (item.developer) usedDevelopers.add(item.developer);
  }

  for (const item of candidates) {
    if (picked.length >= MAX_SHOWCASE_ROWS) break;
    if (usedIds.has(item.id)) continue;
    picked.push(item);
    usedIds.add(item.id);
  }

  return picked
    .toSorted((a, b) => b.discountRatio - a.discountRatio || a.order - b.order)
    .map(({ id, label, price, discountRatio }) => ({
      id,
      label,
      price,
      discount: `-${(discountRatio * 100).toFixed(1)}%`,
    }));
}

function extractCandidate(
  model: PublishedModelCard,
  price: CoreModelPricing | undefined,
  order: number,
): CandidateRate | null {
  if (!price?.available) return null;
  const kind = model.modelKind;
  const parsed = parseShowcasePrice(price);
  if (!parsed) return null;
  const resolution = kind === 'image' ? parsed.resolution : null;
  const label =
    resolution && !model.name.toLowerCase().includes(resolution.toLowerCase())
      ? `${model.name} · ${resolution}`
      : model.name;
  return {
    id: model.id,
    developer: model.developer,
    kind,
    label,
    price: `${formatCompactUsd(parsed.unitCost)} ${parsed.unitSuffix}`,
    discountRatio: parsed.discountRatio,
    order,
  };
}

function parseDetailsShowcasePrice(price: CoreModelPricing) {
  const details = price.directoryPrice;
  if (details?.kind !== 'details' || !details.minimum) return null;
  const credits = Number.parseFloat(details.minimum.priceCredits);
  const discountRatio = normalizeDiscount(details.discount);
  if (!Number.isFinite(credits) || credits <= 0 || discountRatio === null) return null;
  const rawUnit =
    details.minimum.unit === 'token' && details.minimum.unitQuantity === '1000000'
      ? 'million_tokens'
      : details.minimum.unit;
  return {
    unitCost: credits / walletCreditsPerUsd,
    unitSuffix: formatUnitSuffix(rawUnit),
    discountRatio,
    resolution: null,
  };
}

function parseShowcasePrice(price: CoreModelPricing) {
  const detailsRate = parseDetailsShowcasePrice(price);
  if (detailsRate) return detailsRate;
  const primary = price.summaries.find((item) => item.category === 'input') ?? price.summaries[0];
  if (!primary) return null;
  const unitCost = parsePositiveMicroUsd(primary.minimum);
  if (unitCost === null) return null;
  const explicitDiscount = normalizeDiscount(primary.discount ?? price.directoryPrice?.discount);
  const reference = parsePositiveMicroUsd(findReferenceMicro(price, primary));
  const discountRatio =
    explicitDiscount ??
    (reference !== null && reference > unitCost ? (reference - unitCost) / reference : null);
  if (discountRatio === null) return null;
  const resolution =
    primary.resolution ??
    (price.directoryPrice?.kind === 'single' ? price.directoryPrice.rate.resolution : null) ??
    null;
  return {
    unitCost,
    unitSuffix: formatUnitSuffix(primary.unit, primary.category),
    discountRatio,
    resolution,
  };
}

function findReferenceMicro(
  price: CoreModelPricing,
  primary: CoreModelPricing['summaries'][number],
) {
  if (primary.discounted && primary.standardPriceMicro) return primary.standardPriceMicro;
  const exact = price.rows.find(
    (row) => row.category === primary.category && row.priceMicro === primary.minimum,
  );
  if (exact?.officialPriceMicro) return exact.officialPriceMicro;
  if (exact?.discounted && exact.standardPriceMicro) return exact.standardPriceMicro;
  if (primary.category === 'input') return price.officialTokenPrice?.input ?? null;
  if (primary.category === 'output') return price.officialTokenPrice?.output ?? null;
  return null;
}

function normalizeDiscount(value: number | null | undefined) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const ratio = value <= 1 ? value : value / 100;
  return ratio > 0 && ratio < 1 ? ratio : null;
}

function parsePositiveMicroUsd(value: string | null | undefined) {
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed / 1_000_000 : null;
}

function formatUnitSuffix(unit: string, category?: string) {
  if (unit === 'image') return '/ img';
  if (unit === 'second') return '/ sec';
  if (unit === 'million_tokens') return category === 'input' ? '/ 1M in' : '/ 1M';
  return `/ ${unit.replace(/_/g, ' ')}`;
}

function formatCompactUsd(value: number) {
  if (value >= 1) return `$${value.toFixed(2)}`;
  if (value >= 0.01) {
    return Math.abs(value * 100 - Math.round(value * 100)) < 1e-6
      ? `$${value.toFixed(2)}`
      : `$${value.toFixed(3)}`;
  }
  if (value >= 0.001) return `$${value.toFixed(3)}`;
  return `$${value.toFixed(4)}`;
}

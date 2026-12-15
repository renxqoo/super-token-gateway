import { projectDetailPriceGroups } from '../service/core/detail-pricing.server';
import type {
  ModelPriceRow,
  PricingSummary,
  CatalogDirectoryPrice,
} from '../model-catalog-contract';

type FixtureRow = Pick<ModelPriceRow, 'code' | 'unit' | 'priceMicro'> & Partial<ModelPriceRow>;

function fixtureDiscount(price: string, standard?: string) {
  if (standard === undefined || BigInt(standard) === 0n) return null;
  return Number(((BigInt(standard) - BigInt(price)) * 1000n) / BigInt(standard)) / 1000;
}

function fixtureCategory(row: FixtureRow): ModelPriceRow['category'] {
  if (row.unit === 'million_tokens')
    return row.tokenDirection ?? (row.code === 'input' ? 'input' : 'output');
  return row.unit === 'image' ? 'image' : 'video';
}

function fixtureRow(raw: FixtureRow): ModelPriceRow {
  const standard = raw.standardPriceMicro;
  return {
    ...raw,
    category: fixtureCategory(raw),
    resolution: raw.resolution ?? null,
    durations: raw.durations ?? [],
    generateAudio: raw.generateAudio ?? null,
    discounted: standard !== undefined && BigInt(standard) > BigInt(raw.priceMicro),
    discount: fixtureDiscount(raw.priceMicro, standard ?? raw.officialPriceMicro),
    durationPrices: (raw.durations ?? []).map((duration) => ({
      duration,
      priceMicro: String(BigInt(raw.priceMicro) * BigInt(duration)),
      ...(standard === undefined
        ? {}
        : { standardPriceMicro: String(BigInt(standard) * BigInt(duration)) }),
    })),
  };
}

function compareRows(a: ModelPriceRow, b: ModelPriceRow) {
  if (BigInt(a.priceMicro) < BigInt(b.priceMicro)) return -1;
  return BigInt(a.priceMicro) > BigInt(b.priceMicro) ? 1 : 0;
}

function fixtureSummary(group: ModelPriceRow[]): PricingSummary {
  const sorted = group.toSorted(compareRows);
  const [first] = sorted;
  const candidates = sorted.filter((row) => row.priceMicro === first.priceMicro);
  const standards = candidates.map((row) => row.standardPriceMicro);
  const standardPriceMicro = standards.every((value) => value !== undefined)
    ? standards.reduce((a, b) => (BigInt(a) < BigInt(b) ? a : b))
    : undefined;
  const selected = candidates.find((row) => row.standardPriceMicro === standardPriceMicro) ?? first;
  const last = sorted.at(-1);
  const discounts = candidates.map((row) => row.discount);
  if (!last) throw new Error('Empty pricing fixture group');
  return {
    category: first.category,
    unit: first.unit,
    minimum: first.priceMicro,
    maximum: last.priceMicro,
    resolution: selected.resolution,
    discounted:
      standardPriceMicro !== undefined && BigInt(standardPriceMicro) > BigInt(first.priceMicro),
    discount: discounts.every((value): value is number => value !== null)
      ? Math.min(...discounts)
      : null,
    ...(standardPriceMicro === undefined ? {} : { standardPriceMicro }),
  };
}

function directoryRate(summary: PricingSummary) {
  return {
    priceMicro: summary.minimum,
    unit: summary.unit,
    resolution: summary.resolution,
    discounted: summary.discounted,
    ...(summary.standardPriceMicro === undefined
      ? {}
      : { standardPriceMicro: summary.standardPriceMicro }),
  };
}

function fixtureDirectoryPrice(summaries: PricingSummary[]): CatalogDirectoryPrice {
  const input = summaries.find((summary) => summary.category === 'input');
  const output = summaries.find((summary) => summary.category === 'output');
  if (input && output)
    return {
      kind: 'token',
      input: directoryRate(input),
      output: directoryRate(output),
      discount: input.discount === output.discount ? input.discount : null,
    };
  const [first] = summaries;
  return first ? { kind: 'single', rate: directoryRate(first), discount: first.discount } : null;
}

export function modelPricingFixture<const T extends { rows: readonly FixtureRow[] }>(model: T) {
  const rows = model.rows.map(fixtureRow);
  const groups = new Map<string, ModelPriceRow[]>();
  for (const row of rows) {
    const key = `${row.category}:${row.unit}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const summaries = [...groups.values()].map(fixtureSummary);
  return {
    ...model,
    rows,
    priceGroups: projectDetailPriceGroups(rows),
    summaries,
    directoryPrice: fixtureDirectoryPrice(summaries),
    pricingStatus: rows.length > 0 ? ('available' as const) : ('unavailable' as const),
  };
}

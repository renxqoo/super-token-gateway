import 'server-only';
import { isRecord } from '../../../../lib/validation';
import { PublicQuoteError } from './public-quote-error.server';
import {
  showsVideoFeeInDetail,
  type VideoQuote,
  type VideoQuoteBenchmark,
} from '../../video-quote';
import { unitPriceMicro, videoDirectoryMinimum } from './video-quote.server';
import { priceRows } from './catalog-price-rows.server';
import { officialPrices } from './catalog-official-pricing.server';
import type {
  CatalogPricing,
  DirectoryPrice,
  DirectoryRate,
  ModelPriceRow,
  PriceRow,
  PriceSummary,
} from './catalog-pricing-contract';

export function catalogPricing(
  value: Record<string, unknown> & { model_name: string },
  metadata: Record<string, unknown>,
  kind: 'text' | 'image',
): CatalogPricing {
  if (!isRecord(value.pricing)) throw new PublicQuoteError('invalid-response');
  const pricing = { ...value, ...value.pricing };
  const baseRows = equivalentPriceRows({ ...value, pricing }, metadata, kind);
  const rows = officialPrices(baseRows, value.official_price, value.model_name).map(completeRow);
  const summaries = summarize(rows);
  const input = rows.find((row) => row.code === 'input');
  const output = rows.find((row) => row.code === 'output');
  const textQuote =
    kind === 'text' && input && output
      ? {
          id: value.model_name,
          available: Array.isArray(value.enable_groups) && value.enable_groups.length > 0,
          currency: 'CREDITS' as const,
          microPerCredit: 10000 as const,
          inputPricePerMillion: input.priceMicro,
          outputPricePerMillion: output.priceMicro,
        }
      : null;
  return {
    textQuote,
    status: rows.length > 0 ? 'available' : 'unavailable',
    currency: 'CREDITS',
    microPerCredit: 10000,
    rows,
    summaries,
    directoryPrice: directoryPrice(summaries),
  };
}

export function catalogImagePricing(
  quote: VideoQuote,
  model: Record<string, unknown> & { model_name: string },
  metadata: Record<string, unknown>,
): CatalogPricing {
  const comparisons = imageComparisons(model, metadata);
  const rows = quote.rows.flatMap((row, index) => {
    const output = structuredImageRow(row, index, comparisons);
    return output ? [output] : [];
  });
  const summaries = summarize(rows);
  const minimum = quote.minimums.find(
    ({ fee }) => fee.key === 'image_count' && fee.unit === 'count',
  )?.fee;
  return {
    textQuote: null,
    status: 'available',
    currency: 'CREDITS',
    microPerCredit: 10000,
    rows,
    summaries,
    directoryPrice: (rows.length === quote.rows.length ? directoryPrice(summaries) : null) ?? {
      kind: 'details',
      discount: null,
      ...(minimum && { minimum }),
    },
  };
}

function imageComparisons(
  model: Record<string, unknown> & { model_name: string },
  metadata: Record<string, unknown>,
): readonly PriceRow[] {
  const { pricing } = model;
  if (!isRecord(pricing) || !Object.hasOwn(pricing, 'display')) return [];
  try {
    return catalogPricing(model, metadata, 'image').rows;
  } catch (error) {
    if (!(error instanceof PublicQuoteError)) throw error;
    return [];
  }
}

function structuredImageRow(
  { conditions, fees }: VideoQuote['rows'][number],
  index: number,
  comparisons: readonly PriceRow[],
): PriceRow | undefined {
  if (conditions.some(({ key, value }) => key !== 'resolution' || typeof value !== 'string'))
    return undefined;
  const resolution = conditions[0]?.value;
  const fee = fees.find(({ key, unit }) => key === 'image_count' && unit === 'count');
  const priceMicro = fee && unitPriceMicro(fee.priceCredits);
  if (!priceMicro || (typeof resolution === 'string' && resolution.length > 120)) return undefined;
  const comparable = comparisons.find(
    (row) =>
      row.unit === 'image' &&
      row.resolution === (resolution ?? null) &&
      row.priceMicro === priceMicro &&
      row.durations.length === 0 &&
      row.generateAudio === null,
  );
  return completeRow({
    code: `image-${index}`,
    unit: 'image',
    priceMicro,
    resolution: typeof resolution === 'string' ? resolution : null,
    durations: [],
    generateAudio: null,
    ...(comparable?.standardPriceMicro === undefined
      ? {}
      : {
          standardPriceMicro: comparable.standardPriceMicro,
        }),
  });
}

export function catalogVideoPricing(
  quote: VideoQuote | undefined,
  allowVideoRows = true,
): CatalogPricing {
  const unitRows = allowVideoRows ? (quote?.rows.flatMap(videoSecondRow) ?? []) : [];
  const comparable =
    quote?.rows.length === unitRows.length &&
    new Set(quote.rows.map(({ fees }) => fees[0].key)).size === 1;
  const rows = comparable ? unitRows.map(completeRow) : [];
  const summaries = summarize(rows);
  const exact = quote && videoDirectoryMinimum(quote);
  let directory = directoryPrice(summaries);
  const directoryDiscount = exact?.discount ?? null;
  if (directory) directory = { ...directory, discount: directoryDiscount };
  else if (quote)
    directory = { kind: 'details', discount: directoryDiscount, minimum: exact?.minimum };
  return {
    textQuote: null,
    status: quote ? 'available' : 'unavailable',
    currency: 'CREDITS',
    microPerCredit: 10000,
    rows,
    summaries,
    directoryPrice: directory,
  };
}

function videoSecondRow(
  { conditions, fees }: VideoQuote['rows'][number],
  index: number,
): ModelPriceRow[] {
  const [fee] = fees;
  if (fees.length !== 1 || fee.unit !== 'second' || fee.unitLabel || !showsVideoFeeInDetail(fee))
    return [];
  let resolution: string | null = null;
  let generateAudio: boolean | null = null;
  for (const { key, value } of conditions) {
    if (key === 'resolution' && typeof value === 'string' && value.length <= 120)
      resolution = value;
    else if (key === 'generate_audio' && typeof value === 'boolean') generateAudio = value;
    else return [];
  }
  const priceMicro = unitPriceMicro(fee.priceCredits);
  if (priceMicro === null) return [];
  return [
    {
      code: `video-${index}`,
      unit: 'second',
      priceMicro,
      resolution,
      durations: [],
      generateAudio,
      ...videoBenchmarkPrices(fee.benchmark),
    },
  ];
}

function videoBenchmarkPrices(benchmark: VideoQuoteBenchmark | undefined) {
  if (!benchmark) return {};
  const amount = unitPriceMicro(benchmark.priceCredits);
  if (amount === null) return {};
  return benchmark.kind === 'standard'
    ? { standardPriceMicro: amount }
    : { officialPriceMicro: amount };
}

function equivalentPriceRows(
  value: Record<string, unknown> & { pricing: Record<string, unknown> },
  metadata: Record<string, unknown>,
  kind: 'text' | 'image',
): ModelPriceRow[] {
  const { pricing } = value;
  const rows = priceRows(value, metadata, kind);
  if (pricing.rows !== undefined || !Array.isArray(pricing.billing_plugin_variants)) return rows;
  const signature = rowSignature(rows);
  const equivalent = pricing.billing_plugin_variants.every((variant: unknown) => {
    if (!isRecord(variant) || variant.mode !== pricing.mode) return false;
    const candidate = priceRows(
      {
        ...value,
        pricing: { ...variant, generation_capabilities: value.generation_capabilities },
      },
      metadata,
      kind,
    );
    return rowSignature(candidate) === signature;
  });
  return equivalent ? rows : [];
}

function rowSignature(rows: ModelPriceRow[]): string {
  return JSON.stringify(rows.map((row) => JSON.stringify(row)).toSorted());
}

export function catalogPriceDiscount(price: string, standard?: string): number | null {
  if (standard === undefined || BigInt(standard) === 0n) return null;
  return Number(((BigInt(standard) - BigInt(price)) * 1000n) / BigInt(standard)) / 1000;
}

function priceCategory(row: ModelPriceRow): PriceRow['category'] {
  if (row.unit === 'image') return 'image';
  if (row.unit === 'second') return 'video';
  return row.tokenDirection ?? (row.code === 'input' ? 'input' : 'output');
}

function completeRow(row: ModelPriceRow): PriceRow {
  const durations = [...new Set(row.durations)].toSorted((a, b) => a - b);
  return {
    ...row,
    category: priceCategory(row),
    discounted:
      row.standardPriceMicro !== undefined &&
      BigInt(row.standardPriceMicro) > BigInt(row.priceMicro),
    discount: catalogPriceDiscount(
      row.priceMicro,
      row.standardPriceMicro ?? row.officialPriceMicro,
    ),
    durations,
    durationPrices: durations.map((duration) => ({
      duration,
      priceMicro: String(BigInt(row.priceMicro) * BigInt(duration)),
      ...(row.standardPriceMicro === undefined
        ? {}
        : { standardPriceMicro: String(BigInt(row.standardPriceMicro) * BigInt(duration)) }),
    })),
  };
}

function summarize(rows: PriceRow[]): PriceSummary[] {
  const groups = new Map<string, PriceRow[]>();
  for (const row of rows) {
    const key = `${row.category}:${row.unit}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()].map((group) => {
    const [first] = group;
    let minimum = first.priceMicro;
    let maximum = first.priceMicro;
    for (const row of group) {
      if (BigInt(row.priceMicro) < BigInt(minimum)) minimum = row.priceMicro;
      if (BigInt(row.priceMicro) > BigInt(maximum)) maximum = row.priceMicro;
    }
    const candidates = group.filter((row) => BigInt(row.priceMicro) === BigInt(minimum));
    const standards = candidates.map((row) => row.standardPriceMicro);
    const standardPriceMicro = standards.every((value): value is string => value !== undefined)
      ? standards.reduce((lowest, value) => (BigInt(value) < BigInt(lowest) ? value : lowest))
      : undefined;
    const selected =
      candidates.find((row) => row.standardPriceMicro === standardPriceMicro) ?? candidates[0];
    const discounts = candidates.map((row) => row.discount);
    return {
      category: first.category,
      unit: first.unit,
      minimum,
      maximum,
      resolution: selected.resolution,
      ...(standardPriceMicro === undefined ? {} : { standardPriceMicro }),
      discounted: standardPriceMicro !== undefined && BigInt(standardPriceMicro) > BigInt(minimum),
      discount: discounts.every((value): value is number => value !== null)
        ? Math.min(...discounts)
        : null,
    };
  });
}

function directoryRate(summary: PriceSummary): DirectoryRate {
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

function directoryPrice(summaries: PriceSummary[]): DirectoryPrice {
  const input = summaries.find((summary) => summary.category === 'input');
  const output = summaries.find((summary) => summary.category === 'output');
  if (input && output)
    return {
      kind: 'token',
      input: directoryRate(input),
      output: directoryRate(output),
      discount:
        input.discount !== null && input.discount === output.discount ? input.discount : null,
    };
  const summary =
    summaries.find((entry) => entry.category === 'image' || entry.category === 'video') ??
    summaries[0];
  return summary
    ? { kind: 'single', rate: directoryRate(summary), discount: summary.discount }
    : null;
}

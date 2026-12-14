import 'server-only';

import { formatMicroCreditsPlain } from '../../../../lib/credits';
import type { DetailPriceGroup, DetailPriceRate } from '../../detail-pricing-contract';
import type { ModelPriceRow } from '../../model-catalog-contract';
import type { VideoQuote, VideoQuoteBenchmark, VideoQuoteCondition } from '../../video-quote';
import type { DetailCachePrice } from './catalog-official-pricing.server';
import { catalogPriceDiscount } from './catalog-pricing.server';

function credits(micro: string) {
  return formatMicroCreditsPlain(micro).replace(/0+$/, '').replace(/\.$/, '');
}

function benchmark(row: ModelPriceRow): VideoQuoteBenchmark | undefined {
  const standard = row.standardPriceMicro;
  const official = row.unit === 'image' && row.resolution ? undefined : row.officialPriceMicro;
  const price = standard ?? official;
  if (price === undefined) return undefined;
  return {
    kind: standard === undefined ? 'official' : 'standard',
    priceCredits: credits(price),
    discount: row.discount,
    strike: BigInt(price) > BigInt(row.priceMicro),
  };
}

function priceRate(row: ModelPriceRow): DetailPriceRate {
  const market = benchmark(row);
  return {
    key: row.code,
    category: row.category,
    unit: row.unit === 'million_tokens' ? 'token' : row.unit,
    unitQuantity: row.unit === 'million_tokens' ? '1000000' : '1',
    priceCredits: credits(row.priceMicro),
    ...(market && { benchmark: market }),
  };
}

export function projectDetailPriceGroups(
  rows: readonly ModelPriceRow[],
  quote?: VideoQuote,
  cachePrices: readonly DetailCachePrice[] = [],
): DetailPriceGroup[] {
  if (quote) return structuredGroups(quote, rows);
  const groups = new Map<string, DetailPriceGroup & { rates: DetailPriceRate[] }>();
  for (const row of rows) {
    const { resolution, generateAudio, durations, contextRange } = row;
    const conditions: VideoQuoteCondition[] = [];
    if (resolution) conditions.push({ key: 'resolution', value: resolution });
    if (generateAudio !== null) conditions.push({ key: 'generate_audio', value: generateAudio });
    const id = JSON.stringify([contextRange, conditions, durations]);
    let group = groups.get(id);
    if (!group) {
      group = { id, ...(contextRange && { contextRange }), conditions, durations, rates: [] };
      groups.set(id, group);
    }
    group.rates.push(priceRate(row));
  }
  for (const { contextRange, key, priceMicro, officialPriceMicro } of cachePrices) {
    groups.get(JSON.stringify([contextRange, [], []]))?.rates.push({
      key,
      unit: 'token',
      unitQuantity: '1000000',
      priceCredits: credits(priceMicro),
      cache: true,
      ...(officialPriceMicro !== undefined && {
        benchmark: {
          kind: 'official',
          priceCredits: credits(officialPriceMicro),
          discount: catalogPriceDiscount(priceMicro, officialPriceMicro),
          strike: BigInt(officialPriceMicro) > BigInt(priceMicro),
        },
      }),
    });
  }
  return [...groups.values()];
}

function structuredGroups(quote: VideoQuote, rows: readonly ModelPriceRow[]): DetailPriceGroup[] {
  return quote.rows.map(({ conditions, fees }) => ({
    id: JSON.stringify(conditions.map(({ key, value }) => [key, value])),
    conditions,
    durations: [],
    rates: fees.map((fee) => {
      if (fee.unit === 'count' && ['image_count', 'input_image_count'].includes(fee.key)) {
        const resolution = conditions.find(({ key }) => key === 'resolution')?.value ?? null;
        const comparable = conditions.every(({ key }) => key === 'resolution');
        const row =
          comparable && fee.key === 'image_count'
            ? rows.find(
                (entry) =>
                  entry.resolution === resolution && credits(entry.priceMicro) === fee.priceCredits,
              )
            : undefined;
        return { ...fee, unit: 'image', benchmark: row ? benchmark(row) : undefined };
      }
      return fee;
    }),
  }));
}

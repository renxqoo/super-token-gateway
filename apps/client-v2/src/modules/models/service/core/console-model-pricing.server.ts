import 'server-only';
import { atomsToMicroCredits } from '../../../../lib/console-api/atoms';
import { formatMicroCreditsPlain } from '../../../../lib/credits';
import { isRecord } from '../../../../lib/validation';
import type {
  CatalogDirectoryPrice,
  DirectoryRate,
  ModelPriceRow,
  PricingSummary,
} from '../../model-catalog-contract';
import type { CoreModelQuote } from '../../model-runtime-contract';
import type { DetailCachePrice } from './catalog-official-pricing.server';
import { catalogPriceDiscount } from './catalog-pricing.server';

export interface RateKeySpec {
  key: string;
  multiplier?: bigint;
}

export interface RatePair {
  effective: Record<string, unknown>;
  list: Record<string, unknown>;
}

export interface PricingBundle {
  rows: ModelPriceRow[];
  summaries: PricingSummary[];
  directoryPrice: CatalogDirectoryPrice;
  textQuote: CoreModelQuote | null;
  cachePrices: DetailCachePrice[];
}

const inputRateKeys: RateKeySpec[] = [
  { key: 'input_per_1m' },
  { key: 'input_tokens_per_1m' },
  { key: 'input_tokens', multiplier: 1_000_000n },
  { key: 'input' },
];
const outputRateKeys: RateKeySpec[] = [
  { key: 'output_per_1m' },
  { key: 'output_tokens_per_1m' },
  { key: 'output_tokens', multiplier: 1_000_000n },
  { key: 'output' },
];
const imageRateKeys: RateKeySpec[] = [
  { key: 'images' },
  { key: 'per_image' },
  { key: 'image' },
  { key: 'requests' },
  { key: 'per_request' },
];
const videoSecondKeys: RateKeySpec[] = [
  { key: 'video_seconds' },
  { key: 'video_ms', multiplier: 1000n },
  { key: 'per_second' },
  { key: 'video_second' },
];
const audioSecondKeys: RateKeySpec[] = [
  { key: 'audio_seconds' },
  { key: 'audio_ms', multiplier: 1000n },
  { key: 'music_ms', multiplier: 1000n },
];
const requestRateKeys: RateKeySpec[] = [{ key: 'requests' }, { key: 'per_request' }];

const cacheRateSpecs: Array<{ key: DetailCachePrice['key']; keys: RateKeySpec[] }> = [
  { key: 'cr', keys: [{ key: 'cached_input_tokens', multiplier: 1_000_000n }] },
  {
    key: 'cc',
    keys: [
      { key: 'cache_write_5m_tokens', multiplier: 1_000_000n },
      { key: 'cache_write_tokens', multiplier: 1_000_000n },
    ],
  },
  { key: 'cc1h', keys: [{ key: 'cache_write_1h_tokens', multiplier: 1_000_000n }] },
];

function readRationalAtoms(val: unknown, multiplier: bigint): string | null {
  if (typeof val === 'string' && /^\d+$/.test(val)) return (BigInt(val) * multiplier).toString();
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return (BigInt(Math.trunc(val)) * multiplier).toString();
  }
  if (!isRecord(val)) return null;
  const num = val.numerator;
  const den = val.denominator;
  if (
    typeof num === 'string' &&
    /^\d+$/.test(num) &&
    typeof den === 'string' &&
    /^\d+$/.test(den) &&
    BigInt(den) > 0n
  ) {
    return ((BigInt(num) * multiplier) / BigInt(den)).toString();
  }
  return null;
}

function optionalMicro(rates: Record<string, unknown>, keys: RateKeySpec[], currency: string) {
  for (const { key, multiplier = 1n } of keys) {
    const atoms = readRationalAtoms(rates[key], multiplier);
    if (atoms !== null) return atomsToMicroCredits(atoms, currency);
  }
  return null;
}

function compareDiscount(priceMicro: string, standardMicro: string | null) {
  if (!standardMicro || BigInt(standardMicro) <= BigInt(priceMicro)) {
    return { discounted: false, discount: null as number | null };
  }
  return {
    discounted: true,
    discount: catalogPriceDiscount(priceMicro, standardMicro),
    standardPriceMicro: standardMicro,
  };
}

function makeDirectoryRate(
  priceMicro: string,
  standardMicro: string | null,
  unit: ModelPriceRow['unit'],
): DirectoryRate {
  const { discounted, standardPriceMicro } = compareDiscount(priceMicro, standardMicro);
  return {
    discounted,
    priceMicro,
    ...(standardPriceMicro ? { standardPriceMicro } : {}),
    unit,
    resolution: null,
  };
}

function makePriceRow(spec: {
  category: ModelPriceRow['category'];
  unit: ModelPriceRow['unit'];
  priceMicro: string;
  standardMicro: string | null;
}): ModelPriceRow {
  const { category, unit, priceMicro, standardMicro } = spec;
  const { discounted, discount, standardPriceMicro } = compareDiscount(priceMicro, standardMicro);
  return {
    category,
    code: category,
    unit,
    priceMicro,
    ...(standardPriceMicro ? { standardPriceMicro } : {}),
    discount,
    discounted,
    durationPrices: [],
    ...(category === 'input' || category === 'output' ? { tokenDirection: category } : {}),
    resolution: null,
    durations: [],
    generateAudio: null,
  };
}

function makeSummary(spec: {
  category: PricingSummary['category'];
  unit: PricingSummary['unit'];
  priceMicro: string;
  standardMicro: string | null;
}): PricingSummary {
  const { category, unit, priceMicro, standardMicro } = spec;
  const { discounted, discount, standardPriceMicro } = compareDiscount(priceMicro, standardMicro);
  return {
    category,
    unit,
    minimum: priceMicro,
    maximum: priceMicro,
    ...(standardPriceMicro ? { standardPriceMicro } : {}),
    discount,
    discounted,
    resolution: null,
  };
}

function readCachePrices(rates: Record<string, unknown>, currency: string): DetailCachePrice[] {
  const result: DetailCachePrice[] = [];
  for (const spec of cacheRateSpecs) {
    const micro = optionalMicro(rates, spec.keys, currency);
    if (micro !== null && BigInt(micro) > 0n) {
      result.push({ key: spec.key, priceMicro: micro });
    }
  }
  return result;
}

function buildTextQuote(
  raw: Record<string, unknown>,
  meta: { modelName: string; available: boolean; inputMicro: string; outputMicro: string },
): CoreModelQuote {
  return {
    id: meta.modelName,
    available: meta.available,
    currency: 'CREDITS',
    microPerCredit: 10000,
    inputPricePerMillion: meta.inputMicro,
    outputPricePerMillion: meta.outputMicro,
    ...(typeof raw.context_length === 'number' && raw.context_length > 0
      ? { inputLimit: raw.context_length }
      : {}),
    ...(typeof raw.max_output_tokens === 'number' && raw.max_output_tokens > 0
      ? { outputLimit: raw.max_output_tokens }
      : {}),
  };
}

function buildSinglePricing(
  kind: 'image' | 'video',
  priceMicro: string,
  standardMicro: string | null,
): PricingBundle {
  const unit = kind === 'image' ? 'image' : 'second';
  const { discount } = compareDiscount(priceMicro, standardMicro);
  return {
    rows: [makePriceRow({ category: kind, unit, priceMicro, standardMicro })],
    summaries: [makeSummary({ category: kind, unit, priceMicro, standardMicro })],
    directoryPrice: {
      kind: 'single',
      rate: makeDirectoryRate(priceMicro, standardMicro, unit),
      discount,
    },
    textQuote: null,
    cachePrices: [],
  };
}

function buildRequestPricing(priceMicro: string, standardMicro: string | null): PricingBundle {
  const base = buildSinglePricing('video', priceMicro, standardMicro);
  const priceCredits = formatMicroCreditsPlain(priceMicro).replace(/0+$/, '').replace(/\.$/, '');
  return {
    ...base,
    directoryPrice: {
      kind: 'details',
      discount: compareDiscount(priceMicro, standardMicro).discount,
      minimum: { priceCredits, unit: 'task', unitQuantity: '1' },
    },
  };
}

function buildMediaPricing(
  meta: { kind: 'text' | 'image' | 'video'; audio: boolean; currency: string },
  pair: RatePair,
): PricingBundle | null {
  const { kind, audio, currency } = meta;
  if (kind === 'image') {
    const micro = optionalMicro(pair.effective, imageRateKeys, currency);
    return micro !== null
      ? buildSinglePricing('image', micro, optionalMicro(pair.list, imageRateKeys, currency))
      : null;
  }
  if (kind === 'video' || audio) {
    const secondKeys = kind === 'video' ? videoSecondKeys : audioSecondKeys;
    const secMicro = optionalMicro(pair.effective, secondKeys, currency);
    if (secMicro !== null) {
      return buildSinglePricing('video', secMicro, optionalMicro(pair.list, secondKeys, currency));
    }
    const reqMicro = optionalMicro(pair.effective, requestRateKeys, currency);
    if (reqMicro !== null) {
      return buildRequestPricing(reqMicro, optionalMicro(pair.list, requestRateKeys, currency));
    }
  }
  return null;
}

function buildTokenPricing(
  raw: Record<string, unknown>,
  meta: { modelName: string; available: boolean; currency: string },
  pair: RatePair,
): PricingBundle {
  const inputMicro = optionalMicro(pair.effective, inputRateKeys, meta.currency);
  const outputMicro = optionalMicro(pair.effective, outputRateKeys, meta.currency);
  if (inputMicro === null || outputMicro === null) {
    return { rows: [], summaries: [], directoryPrice: null, textQuote: null, cachePrices: [] };
  }
  const listIn = optionalMicro(pair.list, inputRateKeys, meta.currency);
  const listOut = optionalMicro(pair.list, outputRateKeys, meta.currency);
  const inSpec = {
    category: 'input' as const,
    unit: 'million_tokens' as const,
    priceMicro: inputMicro,
    standardMicro: listIn,
  };
  const outSpec = {
    category: 'output' as const,
    unit: 'million_tokens' as const,
    priceMicro: outputMicro,
    standardMicro: listOut,
  };
  return {
    rows: [makePriceRow(inSpec), makePriceRow(outSpec)],
    summaries: [makeSummary(inSpec), makeSummary(outSpec)],
    directoryPrice: {
      kind: 'token',
      input: makeDirectoryRate(inputMicro, listIn, 'million_tokens'),
      output: makeDirectoryRate(outputMicro, listOut, 'million_tokens'),
      discount:
        compareDiscount(inputMicro, listIn).discount ??
        compareDiscount(outputMicro, listOut).discount,
    },
    textQuote: buildTextQuote(raw, {
      modelName: meta.modelName,
      available: meta.available,
      inputMicro,
      outputMicro,
    }),
    cachePrices: readCachePrices(pair.effective, meta.currency),
  };
}

export function buildConsolePricingBundle(
  raw: Record<string, unknown>,
  meta: {
    modelName: string;
    kind: 'text' | 'image' | 'video';
    audio: boolean;
    available: boolean;
    currency: string;
  },
  pair: RatePair,
): PricingBundle {
  return buildMediaPricing(meta, pair) ?? buildTokenPricing(raw, meta, pair);
}

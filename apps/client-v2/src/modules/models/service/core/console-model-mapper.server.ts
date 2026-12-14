import 'server-only';
import { asText, atomsToMicroCredits } from '../../../../lib/console-api/atoms';
import { isRecord } from '../../../../lib/validation';
import type {
  CatalogDirectoryPrice,
  ModelCatalogDetail,
  ModelPriceRow,
  PricingSummary,
} from '../../model-catalog-contract';
import type { CoreModelQuote } from '../../model-runtime-contract';

function readRationalAtoms(val: unknown, multiplier: bigint): string | null {
  if (typeof val === 'string' && /^\d+$/.test(val)) {
    return (BigInt(val) * multiplier).toString();
  }
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return (BigInt(Math.trunc(val)) * multiplier).toString();
  }
  if (isRecord(val)) {
    const numRaw = val.numerator;
    const denRaw = val.denominator;
    if (
      typeof numRaw === 'string' &&
      /^\d+$/.test(numRaw) &&
      typeof denRaw === 'string' &&
      /^\d+$/.test(denRaw) &&
      BigInt(denRaw) > 0n
    ) {
      return ((BigInt(numRaw) * multiplier) / BigInt(denRaw)).toString();
    }
  }
  return null;
}

function readAtomsRate(
  rates: Record<string, unknown>,
  keys: Array<{ key: string; multiplier?: bigint }>,
): string | null {
  for (const { key, multiplier = 1n } of keys) {
    const parsed = readRationalAtoms(rates[key], multiplier);
    if (parsed !== null) return parsed;
  }
  return null;
}

function inferKind(operations: string[]): 'text' | 'image' | 'video' {
  if (
    operations.some((op) => op === 'video' || op.startsWith('videos.') || op.startsWith('video.'))
  ) {
    return 'video';
  }
  if (
    operations.some((op) => op === 'image' || op.startsWith('images.') || op.startsWith('image.'))
  ) {
    return 'image';
  }
  return 'text';
}

function readRatesObject(
  raw: Record<string, unknown>,
  pricingObj: Record<string, unknown> | null,
  marketPrice: Record<string, unknown> | null,
): Record<string, unknown> {
  if (isRecord(pricingObj?.effective_rates)) return pricingObj.effective_rates;
  if (isRecord(pricingObj?.list_rates)) return pricingObj.list_rates;
  if (isRecord(raw.effective_rates)) return raw.effective_rates;
  if (isRecord(raw.rates)) return raw.rates;
  if (isRecord(raw.list_rates)) return raw.list_rates;
  if (isRecord(marketPrice?.rates)) return marketPrice.rates;
  return {};
}

function makeTokenRow(direction: 'input' | 'output', priceMicro: string): ModelPriceRow {
  return {
    category: direction,
    code: direction,
    unit: 'million_tokens',
    priceMicro,
    discount: null,
    discounted: false,
    durationPrices: [],
    tokenDirection: direction,
    resolution: null,
    durations: [],
    generateAudio: null,
  };
}

function makeTokenSummary(direction: 'input' | 'output', priceMicro: string): PricingSummary {
  return {
    category: direction,
    unit: 'million_tokens',
    minimum: priceMicro,
    maximum: priceMicro,
    discount: null,
    discounted: false,
    resolution: null,
  };
}

function buildTextPricing(
  raw: Record<string, unknown>,
  rates: { inputMicro: string; outputMicro: string; modelName: string; available: boolean },
) {
  const { inputMicro, outputMicro, modelName, available } = rates;
  const rows: ModelPriceRow[] = [
    makeTokenRow('input', inputMicro),
    makeTokenRow('output', outputMicro),
  ];
  const summaries: PricingSummary[] = [
    makeTokenSummary('input', inputMicro),
    makeTokenSummary('output', outputMicro),
  ];
  const directoryPrice: CatalogDirectoryPrice = {
    kind: 'token',
    input: { discounted: false, priceMicro: inputMicro, unit: 'million_tokens', resolution: null },
    output: {
      discounted: false,
      priceMicro: outputMicro,
      unit: 'million_tokens',
      resolution: null,
    },
    discount: null,
  };
  const textQuote: CoreModelQuote = {
    id: modelName,
    available,
    currency: 'CREDITS',
    microPerCredit: 10000,
    inputPricePerMillion: inputMicro,
    outputPricePerMillion: outputMicro,
    ...(typeof raw.context_length === 'number' && raw.context_length > 0
      ? { inputLimit: raw.context_length }
      : {}),
    ...(typeof raw.max_output_tokens === 'number' && raw.max_output_tokens > 0
      ? { outputLimit: raw.max_output_tokens }
      : {}),
  };
  return { rows, summaries, directoryPrice, textQuote };
}

function buildSinglePricing(kind: 'image' | 'video', priceMicro: string) {
  const unit = kind === 'image' ? ('image' as const) : ('second' as const);
  const rows: ModelPriceRow[] = [
    {
      category: kind,
      code: kind,
      unit,
      priceMicro,
      discount: null,
      discounted: false,
      durationPrices: [],
      resolution: null,
      durations: [],
      generateAudio: null,
    },
  ];
  const summaries: PricingSummary[] = [
    {
      category: kind,
      unit,
      minimum: priceMicro,
      maximum: priceMicro,
      discount: null,
      discounted: false,
      resolution: null,
    },
  ];
  const directoryPrice: CatalogDirectoryPrice = {
    kind: 'single',
    rate: { discounted: false, priceMicro, unit, resolution: null },
    discount: null,
  };
  return { rows, summaries, directoryPrice, textQuote: null };
}

const inputRateKeys = [
  { key: 'input_per_1m' },
  { key: 'input_tokens_per_1m' },
  { key: 'input_tokens', multiplier: 1_000_000n },
  { key: 'input' },
];
const outputRateKeys = [
  { key: 'output_per_1m' },
  { key: 'output_tokens_per_1m' },
  { key: 'output_tokens', multiplier: 1_000_000n },
  { key: 'output' },
];
const imageRateKeys = [
  { key: 'per_image' },
  { key: 'images' },
  { key: 'image' },
  { key: 'per_request' },
];
const videoRateKeys = [
  { key: 'per_second' },
  { key: 'video_second' },
  { key: 'video_seconds' },
  { key: 'per_request' },
];

function buildPricingBundle(
  raw: Record<string, unknown>,
  meta: {
    modelName: string;
    kind: 'text' | 'image' | 'video';
    available: boolean;
    currency: string;
  },
  ratesObj: Record<string, unknown>,
) {
  if (meta.kind === 'text') {
    const inputAtoms = readAtomsRate(ratesObj, inputRateKeys);
    const outputAtoms = readAtomsRate(ratesObj, outputRateKeys);
    if (inputAtoms !== null && outputAtoms !== null) {
      return buildTextPricing(raw, {
        inputMicro: atomsToMicroCredits(inputAtoms, meta.currency),
        outputMicro: atomsToMicroCredits(outputAtoms, meta.currency),
        modelName: meta.modelName,
        available: meta.available,
      });
    }
  }
  if (meta.kind === 'image') {
    const atoms = readAtomsRate(ratesObj, imageRateKeys);
    if (atoms !== null)
      return buildSinglePricing('image', atomsToMicroCredits(atoms, meta.currency));
  }
  if (meta.kind === 'video') {
    const atoms = readAtomsRate(ratesObj, videoRateKeys);
    if (atoms !== null)
      return buildSinglePricing('video', atomsToMicroCredits(atoms, meta.currency));
  }
  return { rows: [], summaries: [], directoryPrice: null, textQuote: null };
}

function readSupportsChat(kind: 'text' | 'image' | 'video', operations: string[]): boolean {
  if (kind !== 'text') return false;
  if (operations.length === 0) return true;
  return operations.some((op) =>
    ['chat', 'chat.completions', 'responses', 'messages', 'gemini.generate'].includes(op),
  );
}

function readSupportsSpeech(operations: string[]): boolean {
  return operations.some((op) => op === 'audio' || op.startsWith('audio.'));
}

function readCurrency(
  raw: Record<string, unknown>,
  pricingObj: Record<string, unknown> | null,
  marketPrice: Record<string, unknown> | null,
): string {
  return asText(
    pricingObj?.currency ?? raw.currency ?? raw.effective_currency ?? marketPrice?.currency,
    'USD',
  ).toUpperCase();
}

export function consoleModelToCatalogDetail(raw: unknown): ModelCatalogDetail | null {
  if (!isRecord(raw) || typeof raw.name !== 'string' || !raw.name) return null;
  const modelName = raw.name;
  const displayName =
    typeof raw.display_name === 'string' && raw.display_name.trim() ? raw.display_name : undefined;
  const operations = Array.isArray(raw.operations)
    ? raw.operations.filter((item): item is string => typeof item === 'string')
    : [];
  const kind = inferKind(operations);
  const available = raw.enabled !== false;
  const pricingObj = isRecord(raw.pricing) ? raw.pricing : null;
  const marketPrice = isRecord(raw.market_price) ? raw.market_price : null;
  const currency = readCurrency(raw, pricingObj, marketPrice);
  const pricing = buildPricingBundle(
    raw,
    { modelName, kind, available, currency },
    readRatesObject(raw, pricingObj, marketPrice),
  );
  return {
    modelName,
    ...(displayName ? { displayName } : {}),
    kind,
    available,
    ...(readSupportsChat(kind, operations) ? { supportsChat: true } : {}),
    ...(readSupportsSpeech(operations) ? { supportsSpeech: true } : {}),
    rows: pricing.rows,
    priceGroups: [],
    pricingStatus: pricing.rows.length > 0 ? 'available' : 'unavailable',
    summaries: pricing.summaries,
    directoryPrice: pricing.directoryPrice,
    textQuote: pricing.textQuote,
  };
}

export function consoleModelToQuote(raw: unknown): CoreModelQuote | null {
  const detail = consoleModelToCatalogDetail(raw);
  return detail?.textQuote ?? null;
}

import { formatMicroCredits, formatQuoteCredits, walletCreditsPerUsd } from '../../lib/credits';
import type { CoreModelPricing } from '../models';
import type { PricingEntry } from './pricing-contract';

type PricingSummary = CoreModelPricing['summaries'][number];

export type EstimatorModality = 'image' | 'video' | 'text' | 'audio';

export type ParsedUnitKey =
  | 'image'
  | 'second'
  | 'million_tokens'
  | 'minute'
  | 'thousand_characters'
  | 'unit';

export interface EstimatorSpec {
  modality: EstimatorModality;
  label: string;
  stops: readonly [number, number, number, number];
  step: number;
  defaultVolume: number;
  presets: readonly { label: string; value: number }[];
}

export const IMAGE_SPEC: EstimatorSpec = {
  modality: 'image',
  label: 'kindImage',
  stops: [500, 5000, 25000, 100000],
  step: 500,
  defaultVolume: 5000,
  presets: [
    { label: 'presetImageSmall', value: 1000 },
    { label: 'presetImageMedium', value: 5000 },
    { label: 'presetImageLarge', value: 50000 },
  ],
};

export const ESTIMATOR_SPECS: readonly EstimatorSpec[] = [
  IMAGE_SPEC,
  {
    modality: 'video',
    label: 'kindVideo',
    stops: [100, 3000, 10000, 50000],
    step: 100,
    defaultVolume: 3000,
    presets: [
      { label: 'presetVideoSmall', value: 500 },
      { label: 'presetVideoMedium', value: 3000 },
      { label: 'presetVideoLarge', value: 20000 },
    ],
  },
  {
    modality: 'text',
    label: 'kindText',
    stops: [1, 50, 150, 500],
    step: 1,
    defaultVolume: 50,
    presets: [
      { label: 'presetTextSmall', value: 10 },
      { label: 'presetTextMedium', value: 50 },
      { label: 'presetTextLarge', value: 250 },
    ],
  },
  {
    modality: 'audio',
    label: 'kindAudio',
    stops: [100, 2000, 10000, 50000],
    step: 100,
    defaultVolume: 2000,
    presets: [
      { label: 'presetAudioSmall', value: 500 },
      { label: 'presetAudioMedium', value: 2000 },
      { label: 'presetAudioLarge', value: 10000 },
    ],
  },
];

export interface ParsedRate {
  entry: PricingEntry;
  unitCost: number;
  outputUnitCost: number | null;
  referenceUnitCost: number | null;
  referenceOutputUnitCost: number | null;
  discountRatio: number | null;
  unitKey: ParsedUnitKey;
  unitName: string;
  resolution: string | null;
  creditsHint: string;
}

function normalizeDiscount(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const ratio = value <= 1 ? value : value / 100;
  return ratio > 0 && ratio < 1 ? ratio : null;
}

function parsePositiveMicroUsd(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed / 1_000_000 : null;
}

function resolveUnitKey(unit: string): ParsedUnitKey {
  if (unit === 'image') return 'image';
  if (unit === 'second') return 'second';
  if (unit === 'million_tokens') return 'million_tokens';
  if (unit === 'minute') return 'minute';
  if (unit === 'thousand_characters') return 'thousand_characters';
  return 'unit';
}

function formatUnitShort(unitKey: ParsedUnitKey, fallback?: string): string {
  if (unitKey === 'image') return 'image';
  if (unitKey === 'second') return 'sec';
  if (unitKey === 'million_tokens') return '1M tokens';
  if (unitKey === 'minute') return 'min';
  if (unitKey === 'thousand_characters') return '1K chars';
  const cleaned = fallback?.replace(/_/g, ' ');
  return cleaned && cleaned.length > 0 ? cleaned : 'unit';
}

function parseDetailsRate(entry: PricingEntry): ParsedRate | null {
  const details = entry.price?.directoryPrice;
  if (details?.kind !== 'details' || !details.minimum) return null;
  const credits = Number.parseFloat(details.minimum.priceCredits);
  if (!Number.isFinite(credits) || credits <= 0) return null;
  const unitCost = credits / walletCreditsPerUsd;
  const discountRatio = normalizeDiscount(details.discount);
  const referenceUnitCost = discountRatio !== null ? unitCost / (1 - discountRatio) : null;
  const rawUnit =
    details.minimum.unit === 'token' && details.minimum.unitQuantity === '1000000'
      ? 'million_tokens'
      : details.minimum.unit;
  const unitKey = resolveUnitKey(rawUnit);
  const unitName = details.minimum.unitLabel?.en ?? formatUnitShort(unitKey, rawUnit);
  return {
    entry,
    unitCost,
    outputUnitCost: null,
    referenceUnitCost,
    referenceOutputUnitCost: null,
    discountRatio,
    unitKey,
    unitName,
    resolution: null,
    creditsHint: `${formatQuoteCredits(details.minimum.priceCredits, 'en')} credits / ${unitName}`,
  };
}

function findOfficialTokenMicro(
  price: CoreModelPricing,
  category: PricingSummary['category'],
): string | null {
  if (category === 'input') return price.officialTokenPrice?.input ?? null;
  if (category === 'output') return price.officialTokenPrice?.output ?? null;
  return null;
}

function findSummaryReferenceMicro(
  price: CoreModelPricing,
  summary: PricingSummary,
): string | undefined {
  if (summary.discounted && summary.standardPriceMicro) return summary.standardPriceMicro;
  const exactRow = price.rows.find(
    (row) => row.category === summary.category && row.priceMicro === summary.minimum,
  );
  if (exactRow?.officialPriceMicro) return exactRow.officialPriceMicro;
  if (exactRow?.discounted && exactRow.standardPriceMicro) return exactRow.standardPriceMicro;
  const categoryRow = price.rows.find(
    (row) => row.category === summary.category && row.officialPriceMicro,
  );
  return (
    categoryRow?.officialPriceMicro ?? findOfficialTokenMicro(price, summary.category) ?? undefined
  );
}

function resolvePrimaryReference(
  unitCost: number,
  rawReference: number | null,
  explicitDiscount: number | null,
): number | null {
  if (rawReference !== null && rawReference > unitCost) return rawReference;
  if (explicitDiscount !== null) return unitCost / (1 - explicitDiscount);
  return null;
}

function resolveDiscountRatio(
  unitCost: number,
  referenceUnitCost: number | null,
  explicitDiscount: number | null,
): number | null {
  if (explicitDiscount !== null) return explicitDiscount;
  if (referenceUnitCost !== null && referenceUnitCost > unitCost)
    return (referenceUnitCost - unitCost) / referenceUnitCost;
  return null;
}

function resolveResolution(price: CoreModelPricing, primary: PricingSummary): string | null {
  if (primary.resolution) return primary.resolution;
  if (price.directoryPrice?.kind === 'single' && price.directoryPrice.rate.resolution)
    return price.directoryPrice.rate.resolution;
  const matched = price.rows.find(
    (row) => row.category === primary.category && row.priceMicro === primary.minimum,
  );
  return matched?.resolution ?? null;
}

function buildCreditsHint(
  primary: PricingSummary,
  outputSummary: PricingSummary | undefined,
  unitName: string,
): string {
  const primaryCredits = formatMicroCredits(primary.minimum, 'en', { trimTrailingZeros: true });
  if (!outputSummary || outputSummary === primary) return `${primaryCredits} credits / ${unitName}`;
  const outputCredits = formatMicroCredits(outputSummary.minimum, 'en', {
    trimTrailingZeros: true,
  });
  return `${primaryCredits} / ${outputCredits} credits / ${unitName}`;
}

function resolveOutputReference(
  price: CoreModelPricing,
  outputSummary: PricingSummary | undefined,
  outputUnitCost: number | null,
): number | null {
  if (!outputSummary || outputUnitCost === null) return null;
  const raw = parsePositiveMicroUsd(findSummaryReferenceMicro(price, outputSummary));
  return raw !== null && raw > outputUnitCost ? raw : null;
}

export function parseEstimatorRate(entry: PricingEntry): ParsedRate | null {
  const { price } = entry;
  if (!price?.available || entry.priceUnavailable || price.pricingStatus === 'unavailable')
    return null;
  const detailsRate = parseDetailsRate(entry);
  if (detailsRate) return detailsRate;
  const inputSummary = price.summaries.find((item) => item.category === 'input');
  const outputSummary = price.summaries.find((item) => item.category === 'output');
  const primary = inputSummary ?? price.summaries[0];
  if (!primary) return null;
  const unitCost = parsePositiveMicroUsd(primary.minimum);
  if (unitCost === null) return null;
  const pairedOutput = outputSummary && outputSummary !== primary ? outputSummary : undefined;
  const outputUnitCost = pairedOutput ? parsePositiveMicroUsd(pairedOutput.minimum) : null;
  const explicitDiscount = normalizeDiscount(primary.discount ?? price.directoryPrice?.discount);
  const rawReference = parsePositiveMicroUsd(findSummaryReferenceMicro(price, primary));
  const referenceUnitCost = resolvePrimaryReference(unitCost, rawReference, explicitDiscount);
  const referenceOutputUnitCost = resolveOutputReference(price, pairedOutput, outputUnitCost);
  const unitKey = resolveUnitKey(primary.unit);
  const unitName = formatUnitShort(unitKey, primary.unit);

  return {
    entry,
    unitCost,
    outputUnitCost,
    referenceUnitCost,
    referenceOutputUnitCost,
    discountRatio: resolveDiscountRatio(unitCost, referenceUnitCost, explicitDiscount),
    unitKey,
    unitName,
    resolution: resolveResolution(price, primary),
    creditsHint: buildCreditsHint(primary, pairedOutput, unitName),
  };
}

export function findMaxDiscountPercent(entries: readonly PricingEntry[]): string | null {
  let best = 0;
  for (const entry of entries) {
    const parsed = parseEstimatorRate(entry);
    if (parsed?.discountRatio && parsed.discountRatio > best) best = parsed.discountRatio;
  }
  return best > 0 ? (best * 100).toFixed(1) : null;
}

export function formatEstimatorUsd(value: number): string {
  if (value >= 100)
    return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (value >= 1) return `$${value.toFixed(2)}`;
  if (value >= 0.001) return `$${value.toFixed(3)}`;
  return `$${value.toFixed(4)}`;
}

export function formatMonthlyUsd(value: number): string {
  if (value > 0 && value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatCompactCount(value: number): string {
  if (value >= 100) return Math.round(value).toLocaleString('en-US');
  const rounded = Number(value.toFixed(2));
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export function formatOutputPerDollar(rate: ParsedRate): string {
  if (rate.unitCost <= 0) return '—';
  const perDollar = 1 / rate.unitCost;
  if (rate.unitKey === 'million_tokens') {
    const tokens = perDollar * 1_000_000;
    if (tokens >= 1_000_000) return `${formatCompactCount(tokens / 1_000_000)}M tokens`;
    if (tokens >= 1_000) return `${Math.floor(tokens / 1_000).toLocaleString('en-US')}K tokens`;
    return `${Math.round(tokens).toLocaleString('en-US')} tokens`;
  }
  if (rate.unitKey === 'second') {
    const formatted =
      perDollar >= 100
        ? Math.round(perDollar).toLocaleString('en-US')
        : Number(perDollar.toFixed(1));
    return `${formatted} sec`;
  }
  if (rate.unitKey === 'image') {
    const count = perDollar >= 10 ? Math.round(perDollar) : Number(perDollar.toFixed(1));
    return `${count.toLocaleString('en-US')} ${count === 1 ? 'image' : 'images'}`;
  }
  if (rate.unitKey === 'minute') {
    const count = perDollar >= 10 ? Math.floor(perDollar) : Number(perDollar.toFixed(1));
    return `${count.toLocaleString('en-US')} min`;
  }
  if (rate.unitKey === 'thousand_characters') {
    const chars = perDollar * 1_000;
    if (chars >= 1_000_000) return `${formatCompactCount(chars / 1_000_000)}M chars`;
    return `${Math.round(chars / 1_000).toLocaleString('en-US')}K chars`;
  }
  const count = perDollar >= 10 ? Math.round(perDollar) : Number(perDollar.toFixed(1));
  return `${count.toLocaleString('en-US')} ${rate.unitName}`;
}

export function formatVolumeDisplay(rate: ParsedRate, volume: number): string {
  if (rate.unitKey === 'million_tokens') return `${volume.toLocaleString('en-US')}M tokens`;
  if (rate.unitKey === 'image')
    return `${volume.toLocaleString('en-US')} ${volume === 1 ? 'image' : 'images'}`;
  if (rate.unitKey === 'second') return `${volume.toLocaleString('en-US')} sec`;
  if (rate.unitKey === 'minute') return `${volume.toLocaleString('en-US')} min`;
  if (rate.unitKey === 'thousand_characters') return `${volume.toLocaleString('en-US')}K chars`;
  return `${volume.toLocaleString('en-US')} ${rate.unitName}`;
}

export function volumeToSliderPosition(
  volume: number,
  stops: readonly [number, number, number, number],
): number {
  if (volume <= stops[0]) return 0;
  if (volume >= stops[3]) return 300;
  for (let i = 0; i < 3; i += 1) {
    const low = stops[i];
    const high = stops[i + 1];
    if (volume <= high) {
      const ratio = high > low ? (volume - low) / (high - low) : 0;
      return Math.round((i + ratio) * 100);
    }
  }
  return 300;
}

export function sliderPositionToVolume(
  position: number,
  stops: readonly [number, number, number, number],
  step: number,
): number {
  const clamped = Math.max(0, Math.min(300, position));
  const segment = Math.min(2, Math.floor(clamped / 100));
  const ratio = (clamped - segment * 100) / 100;
  const low = stops[segment];
  const high = stops[segment + 1];
  const raw = low + (high - low) * ratio;
  const snapped = Math.round(raw / step) * step;
  return Math.max(stops[0], Math.min(stops[3], snapped));
}

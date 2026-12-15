'use client';

import { useState } from 'react';
import { cn } from '../../../lib/cn';
import { creditUnitLabel, formatMicroCredits, formatQuoteCredits } from '../../../lib/credits';
import { useFormattingLocale, useTranslations } from '../../../lib/i18n';
import type { ModelCatalogDetail, PricingSummary } from '../model-catalog-contract';
import type { PublishedModelKind } from '../published-model-contract';
import { showsVideoFeeInDetail } from '../video-quote';

interface PresetOption {
  id: string;
  title: string;
  detail: string;
  displayValue: string;
}

function parseMicro(value: string | undefined): bigint | null {
  if (!value || !/^\d+$/.test(value)) return null;
  return BigInt(value);
}

function findSummary(summaries: readonly PricingSummary[], category: string) {
  return summaries.find((item) => item.category === category);
}

function formatMicro(micro: bigint, locale: string) {
  return formatMicroCredits(micro.toString(), locale, { trimTrailingZeros: true });
}

function buildTextPresets(summaries: readonly PricingSummary[], locale: string): PresetOption[] {
  const inputMicro = parseMicro(findSummary(summaries, 'input')?.minimum);
  if (inputMicro === null) return [];
  const outputMicro = parseMicro(findSummary(summaries, 'output')?.minimum) ?? 0n;
  const calc = (input: bigint, output: bigint) =>
    (inputMicro * input + outputMicro * output) / 1_000_000n;
  return [
    {
      id: 'short',
      title: 'Short Q&A',
      detail: '1K · 500',
      displayValue: formatMicro(calc(1000n, 500n), locale),
    },
    {
      id: 'typical',
      title: 'Typical task',
      detail: '10K · 2K',
      displayValue: formatMicro(calc(10_000n, 2000n), locale),
    },
    {
      id: 'long',
      title: 'Long doc',
      detail: '32K · 4K',
      displayValue: formatMicro(calc(32_000n, 4000n), locale),
    },
  ];
}

const IMAGE_SCALE_PRESETS: readonly (readonly [string, string, string, bigint])[] = [
  ['1', 'Single', '1 image', 1n],
  ['10', 'Batch', '10 images', 10n],
  ['100', 'Catalog', '100 images', 100n],
];

const VIDEO_SCALE_PRESETS: readonly (readonly [string, string, string, bigint])[] = [
  ['5s', '5s clip', '5 sec', 5n],
  ['8s', '8s clip', '8 sec', 8n],
  ['10s', '10s clip', '10 sec', 10n],
];

const AUDIO_SCALE_PRESETS: readonly (readonly [string, string, string, bigint])[] = [
  ['1', 'Short reply', '1 unit', 1n],
  ['5', '1-min script', '5 units', 5n],
  ['20', 'Chapter', '20 units', 20n],
];

function mapScaledPresets(
  specs: readonly (readonly [string, string, string, bigint])[],
  unit: bigint,
  locale: string,
): PresetOption[] {
  return specs.map(([id, title, detail, factor]) => ({
    id,
    title,
    detail,
    displayValue: formatMicro(unit * factor, locale),
  }));
}

function buildImagePresets(detail: ModelCatalogDetail, locale: string): PresetOption[] {
  const resGroups = detail.priceGroups
    .map((group) => {
      const res = group.conditions.find((c) => c.key === 'resolution')?.value;
      const [rate] = group.rates;
      if (!res || !rate) return null;
      return { res: String(res), credits: rate.priceCredits };
    })
    .filter((item): item is { res: string; credits: string } => item !== null);
  const distinctPrices = new Set(resGroups.map((g) => g.credits));
  if (resGroups.length >= 2 && distinctPrices.size >= 2) {
    return resGroups.slice(0, 3).map((group) => ({
      id: group.res,
      title: group.res,
      detail: '1 image',
      displayValue: formatQuoteCredits(group.credits, locale),
    }));
  }
  const unit = parseMicro(
    findSummary(detail.summaries, 'image')?.minimum ?? detail.summaries[0]?.minimum,
  );
  if (unit === null) return [];
  return mapScaledPresets(IMAGE_SCALE_PRESETS, unit, locale);
}

function scaleDecimalString(credits: string, factor: number, locale: string) {
  const parsed = Number.parseFloat(credits);
  if (!Number.isFinite(parsed)) return credits;
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(parsed * factor);
}

function buildVideoPresets(detail: ModelCatalogDetail, locale: string): PresetOption[] {
  const quote = detail.videoQuote;
  if (quote && quote.rows.length >= 2) {
    const tiers = quote.rows
      .map((row) => {
        const fee = row.fees.find(showsVideoFeeInDetail);
        if (!fee) return null;
        const res = row.conditions.find((c) => c.key === 'resolution')?.value;
        const audio = row.conditions.find((c) => c.key === 'generate_audio')?.value === true;
        const label = res ? `${res}${audio ? ' + Audio' : ''}` : 'Standard';
        return { label, credits: fee.priceCredits };
      })
      .filter((item): item is { label: string; credits: string } => item !== null);
    if (tiers.length >= 2) {
      const durations = [5, 8, 10];
      const picks =
        tiers.length >= 3
          ? [tiers[0], tiers[1], tiers[2]]
          : [tiers[0], tiers[1], tiers.at(-1) ?? tiers[1]];
      return picks.map((tier, idx) => ({
        id: `${durations[idx]}-${tier.label}-${idx}`,
        title: `${durations[idx]}s · ${tier.label}`,
        detail: `${durations[idx]} sec`,
        displayValue: scaleDecimalString(tier.credits, durations[idx], locale),
      }));
    }
  }
  const unit = parseMicro(
    findSummary(detail.summaries, 'video')?.minimum ?? detail.summaries[0]?.minimum,
  );
  if (unit === null) return [];
  return mapScaledPresets(VIDEO_SCALE_PRESETS, unit, locale);
}

function buildPresets(
  kind: PublishedModelKind,
  detail: ModelCatalogDetail | null,
  locale: string,
): PresetOption[] {
  if (!detail?.available) return [];
  if (kind === 'text' || kind === 'embedding') return buildTextPresets(detail.summaries, locale);
  if (kind === 'image') return buildImagePresets(detail, locale);
  if (kind === 'video') return buildVideoPresets(detail, locale);
  const unit = parseMicro(detail.summaries[0]?.minimum);
  if (unit === null) return [];
  return mapScaledPresets(AUDIO_SCALE_PRESETS, unit, locale);
}

function estimatorLabel(kind: PublishedModelKind) {
  if (kind === 'video') return 'Cost per clip (est.)';
  if (kind === 'audio') return 'Cost per narration (est.)';
  return 'Cost per call (est.)';
}

export function HeroPriceEstimator({
  kind,
  detail,
}: {
  kind: PublishedModelKind;
  detail: ModelCatalogDetail | null;
}) {
  const locale = useFormattingLocale();
  const labels = useTranslations('modelSections');
  const presets = buildPresets(kind, detail, locale);
  const [selectedId, setSelectedId] = useState(presets[1]?.id ?? presets[0]?.id ?? '');
  if (presets.length === 0) return null;
  const active = presets.find((item) => item.id === selectedId) ?? presets[0];

  return (
    <div className="mt-5 rounded-2xl bg-surface-low p-4 sm:p-5">
      <div className="mb-3.5 flex items-baseline justify-between gap-3">
        <span className="text-xs font-medium text-on-surface-variant">
          {kind === 'image' ? labels('estimatedTotal') : estimatorLabel(kind)}
        </span>
        <span className="font-mono-tabular text-2xl font-black tracking-tight text-foreground sm:text-3xl">
          {active.displayValue}{' '}
          <span className="text-xs font-semibold text-on-surface-variant">{creditUnitLabel}</span>
        </span>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {presets.map((preset) => {
          const isSelected = preset.id === active.id;
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => setSelectedId(preset.id)}
              className={cn(
                'px-2 py-2 text-center transition-all',
                kind === 'image' ? 'rounded-full' : 'rounded-xl',
                isSelected
                  ? 'bg-surface-lowest font-semibold text-foreground shadow-sm'
                  : 'text-on-surface-variant hover:bg-surface-lowest/60 hover:text-foreground',
              )}
            >
              <span className="block text-[11px] leading-tight">{preset.title}</span>
              <span className="font-mono-tabular mt-0.5 block text-[10px] opacity-75">
                {preset.detail}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

'use client';

import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Link } from '../../lib/navigation';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { Slider } from '../../components/ui/slider';
import { canTryModel } from '../models';
import type { PricingEntry } from './pricing-contract';
import {
  ESTIMATOR_SPECS as SPECS,
  IMAGE_SPEC,
  formatEstimatorUsd as formatUsd,
  formatMonthlyUsd,
  formatOutputPerDollar,
  formatVolumeDisplay,
  parseEstimatorRate,
  sliderPositionToVolume,
  volumeToSliderPosition,
  type EstimatorModality,
  type EstimatorSpec,
  type ParsedRate,
} from './pricing-estimator-rates';

function resolveInitialModality(
  parsed: readonly ParsedRate[],
  available: readonly EstimatorSpec[],
): EstimatorModality {
  const imageDiscounted = parsed.some(
    (item) => item.entry.modelKind === 'image' && item.discountRatio !== null,
  );
  if (imageDiscounted) return 'image';
  let bestModality: EstimatorModality | null = null;
  let bestDiscount = 0;
  for (const item of parsed) {
    if (item.discountRatio === null || item.discountRatio <= bestDiscount) continue;
    const match = available.find((spec) => spec.modality === item.entry.modelKind);
    if (match) {
      bestDiscount = item.discountRatio;
      bestModality = match.modality;
    }
  }
  return bestModality ?? available[0]?.modality ?? 'image';
}

function selectDefaultModel(models: readonly ParsedRate[]): ParsedRate | undefined {
  let bestDiscounted: ParsedRate | undefined;
  for (const item of models) {
    if (
      item.discountRatio !== null &&
      (!bestDiscounted || item.discountRatio > (bestDiscounted.discountRatio ?? 0))
    ) {
      bestDiscounted = item;
    }
  }
  return bestDiscounted ?? models[0];
}

function EstimatorReceipt({ activeModel, volume }: { activeModel: ParsedRate; volume: number }) {
  const t = useTranslations('pricingPage');
  const monthlyCost = activeModel.unitCost * volume;
  const referenceMonthly = activeModel.referenceUnitCost
    ? activeModel.referenceUnitCost * volume
    : null;
  const savingsMonthly = referenceMonthly ? Math.max(0, referenceMonthly - monthlyCost) : null;

  return (
    <div className="flex flex-col justify-between rounded-2xl bg-surface-low p-5 sm:p-7 lg:col-span-5">
      <div>
        <div className="mb-6 flex items-center justify-between gap-3">
          <span className="font-mono-tabular text-[11px] font-semibold tracking-[0.12em] text-on-surface-variant uppercase">
            {t('receiptEyebrow')}
          </span>
          {activeModel.discountRatio !== null && (
            <span className="font-mono-tabular shrink-0 rounded-full bg-savings-surface px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-savings-foreground">
              {t('savePercent', { percent: (activeModel.discountRatio * 100).toFixed(1) })}
            </span>
          )}
        </div>

        <dl className="mb-6 space-y-3.5 font-mono-tabular text-xs sm:text-sm">
          <div className="flex items-center justify-between gap-3">
            <dt className="shrink-0 text-on-surface-variant">{t('modelRate')}</dt>
            <dd className="text-end font-semibold whitespace-nowrap text-foreground">
              <bdi dir="ltr">
                {formatUsd(activeModel.unitCost)} / {activeModel.unitName}
              </bdi>
            </dd>
          </div>
          {activeModel.referenceUnitCost !== null && (
            <div className="flex items-center justify-between gap-3">
              <dt className="shrink-0 text-on-surface-variant">{t('referenceRate')}</dt>
              <dd className="text-end whitespace-nowrap text-outline line-through">
                <bdi dir="ltr">
                  {formatUsd(activeModel.referenceUnitCost)} / {activeModel.unitName}
                </bdi>
              </dd>
            </div>
          )}
          <div className="flex items-center justify-between gap-3">
            <dt className="shrink-0 text-on-surface-variant">{t('outputPerDollar')}</dt>
            <dd className="text-end font-semibold whitespace-nowrap text-foreground">
              <bdi dir="ltr">{formatOutputPerDollar(activeModel)}</bdi>
            </dd>
          </div>
        </dl>

        <div className="my-5 h-px bg-surface-highest" />

        <div className="mb-5 space-y-2.5">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-sm font-medium text-on-surface-variant">
              {t('estimatedOnOneAster')}
            </span>
            <span className="font-mono-tabular shrink-0 text-xl font-bold tracking-tight whitespace-nowrap text-foreground sm:text-[28px]">
              <bdi dir="ltr">
                {formatMonthlyUsd(monthlyCost)} {t('perMonth')}
              </bdi>
            </span>
          </div>
          {referenceMonthly !== null && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-xs text-on-surface-variant">{t('atReferencePricing')}</span>
              <span className="font-mono-tabular shrink-0 text-sm whitespace-nowrap text-outline line-through">
                <bdi dir="ltr">
                  {formatMonthlyUsd(referenceMonthly)} {t('perMonth')}
                </bdi>
              </span>
            </div>
          )}
        </div>

        {savingsMonthly !== null && savingsMonthly > 0 && (
          <div className="mb-6 rounded-xl bg-savings-surface px-4 py-3 text-center">
            <span className="font-mono-tabular text-xs font-semibold text-savings-foreground sm:text-sm">
              {t('estimatedSavings', { amount: formatMonthlyUsd(savingsMonthly) })}
            </span>
          </div>
        )}
      </div>

      <Link
        href={`/models/${activeModel.entry.slug}`}
        className="inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-primary px-6 py-3.5 text-center text-sm font-semibold text-primary-foreground transition-all hover:opacity-90 active:scale-[0.98]"
      >
        <span>{t(canTryModel(activeModel.entry) ? 'startWithModel' : 'viewAction')}</span>
        <span aria-hidden="true">→</span>
      </Link>
    </div>
  );
}

function EstimatorControls({
  tabs,
  modality,
  spec,
  modalityModels,
  activeModel,
  volume,
  onModalityChange,
  onModelChange,
  onVolumeChange,
}: {
  tabs: readonly EstimatorSpec[];
  modality: EstimatorModality;
  spec: EstimatorSpec;
  modalityModels: readonly ParsedRate[];
  activeModel: ParsedRate;
  volume: number;
  onModalityChange: (next: EstimatorModality) => void;
  onModelChange: (slug: string) => void;
  onVolumeChange: (next: number) => void;
}) {
  const t = useTranslations('pricingPage');
  const sliderPos = volumeToSliderPosition(volume, spec.stops);
  const formattedVolume = formatVolumeDisplay(activeModel, volume);

  return (
    <div className="flex flex-col justify-between lg:col-span-7">
      <div>
        <p className="font-mono-tabular mb-4 text-[11px] font-semibold tracking-[0.12em] text-on-surface-variant uppercase">
          {t('estimatorEyebrow')}
        </p>

        <div className="mb-7 inline-flex flex-wrap items-center gap-1.5 rounded-full bg-surface-low p-1.5">
          {tabs.map((item) => (
            <button
              key={item.modality}
              type="button"
              aria-pressed={item.modality === modality}
              onClick={() => onModalityChange(item.modality)}
              className={cn(
                'rounded-full px-4 py-1.5 text-xs font-semibold transition-all',
                item.modality === modality
                  ? 'bg-primary text-primary-foreground'
                  : 'text-on-surface-variant hover:text-foreground',
              )}
            >
              {t(item.label)}
            </button>
          ))}
        </div>

        <div className="mb-7">
          <label
            htmlFor="estimator-model-select"
            className="mb-2 block text-xs font-medium text-on-surface-variant"
          >
            {t('selectedModel')}
          </label>
          <div className="relative">
            <select
              id="estimator-model-select"
              value={activeModel.entry.slug}
              onChange={(event) => onModelChange(event.currentTarget.value)}
              className="w-full cursor-pointer appearance-none rounded-full border-0 bg-surface-low py-3.5 ps-5 pe-11 text-sm font-semibold text-foreground transition-colors focus:ring-2 focus:ring-brand-secondary focus:outline-none"
            >
              {modalityModels.map((item) => (
                <option key={item.entry.slug} value={item.entry.slug}>
                  {item.entry.name}
                  {item.resolution ? ` · ${item.resolution}` : ''}
                  {item.entry.developer ? ` (${item.entry.developer})` : ''} —{' '}
                  {formatUsd(item.unitCost)} / {item.unitName}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none absolute end-4 top-1/2 size-5 -translate-y-1/2 text-on-surface-variant"
            />
          </div>
        </div>

        <div className="mb-7">
          <div className="mb-3 flex items-center justify-between gap-3">
            <label
              htmlFor="estimator-volume"
              className="text-sm font-medium text-on-surface-variant"
            >
              {t('monthlyVolume')}
            </label>
            <span className="font-mono-tabular text-base font-bold text-foreground">
              <bdi dir="ltr">{formattedVolume}</bdi>
            </span>
          </div>
          <Slider
            id="estimator-volume"
            min={0}
            max={300}
            step={1}
            value={sliderPos}
            aria-valuetext={formattedVolume}
            onChange={(event) =>
              onVolumeChange(
                sliderPositionToVolume(Number(event.currentTarget.value), spec.stops, spec.step),
              )
            }
          />
          <div className="font-mono-tabular mt-2 flex justify-between text-[11px] text-outline">
            {spec.stops.map((stop) => (
              <span key={stop}>{stop.toLocaleString('en-US')}</span>
            ))}
          </div>
        </div>
      </div>

      <div>
        <p className="mb-2.5 text-xs font-medium text-on-surface-variant">{t('quickPresets')}</p>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {spec.presets.map((preset) => (
            <button
              key={t(preset.label)}
              type="button"
              aria-pressed={volume === preset.value}
              onClick={() => onVolumeChange(preset.value)}
              className={cn(
                'rounded-full px-4 py-2.5 text-center text-xs font-semibold transition-all',
                volume === preset.value
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-surface-low text-on-surface-variant hover:text-foreground',
              )}
            >
              {t(preset.label)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function PricingEstimator({ entries }: { entries: readonly PricingEntry[] }) {
  const t = useTranslations('pricingPage');
  const parsed = entries
    .map(parseEstimatorRate)
    .filter((item): item is ParsedRate => item !== null);
  const availableModalities = SPECS.filter((spec) =>
    parsed.some((item) => item.entry.modelKind === spec.modality),
  );
  const [choice, setChoice] = useState<{ modality: EstimatorModality; volume: number } | null>(
    null,
  );
  const modality =
    choice && availableModalities.some((item) => item.modality === choice.modality)
      ? choice.modality
      : resolveInitialModality(parsed, availableModalities);
  const spec = SPECS.find((item) => item.modality === modality) ?? IMAGE_SPEC;
  const modalityModels = parsed
    .filter((item) => item.entry.modelKind === modality)
    .toSorted((a, b) => (b.discountRatio ?? 0) - (a.discountRatio ?? 0));
  const [selectedSlug, setSelectedSlug] = useState<string>('');
  const volume = choice?.modality === modality ? choice.volume : spec.defaultVolume;

  const activeModel =
    modalityModels.find((item) => item.entry.slug === selectedSlug) ??
    selectDefaultModel(modalityModels);
  if (!activeModel) return null;

  function switchModality(next: EstimatorModality) {
    const nextSpec = SPECS.find((item) => item.modality === next) ?? IMAGE_SPEC;
    setChoice({ modality: next, volume: nextSpec.defaultVolume });
    setSelectedSlug('');
  }

  return (
    <section aria-label={t('estimatorLabel')} className="pb-16">
      <div className="rounded-[32px] bg-surface-lowest p-6 shadow-[0_12px_40px_rgba(15,23,42,0.06)] sm:p-10 dark:bg-card dark:shadow-[0_24px_60px_rgba(0,0,0,0.56)]">
        <div className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-12 lg:gap-12">
          <EstimatorControls
            tabs={availableModalities}
            modality={modality}
            spec={spec}
            modalityModels={modalityModels}
            activeModel={activeModel}
            volume={volume}
            onModalityChange={switchModality}
            onModelChange={setSelectedSlug}
            onVolumeChange={(value) => setChoice({ modality, volume: value })}
          />
          <EstimatorReceipt activeModel={activeModel} volume={volume} />
        </div>
      </div>
    </section>
  );
}

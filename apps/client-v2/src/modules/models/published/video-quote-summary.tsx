'use client';

import { formatQuoteCredits, formatQuoteUsd } from '../../../lib/credits';
import { useLocale, useFormattingLocale, useTranslations } from '../../../lib/i18n';
import { PriceComparison } from '../pricing/price-comparison';
import { useVideoFeeUnit, videoQuoteLabel } from '../pricing/use-video-fee-unit';
import {
  showsVideoFeeInDetail,
  type VideoQuote,
  type VideoQuoteCondition,
  type VideoQuoteFee,
  type VideoQuoteMinimum,
} from '../video-quote';

function useFeeLabel(fee: VideoQuoteFee) {
  const t = useTranslations('cmsModel');
  return videoQuoteLabel(fee.label, useLocale(), fee.key || t('priceAmount'));
}

export function VideoQuoteSummary({ quote }: { quote: VideoQuote }) {
  const t = useTranslations('cmsModel');
  const locale = useLocale();
  const formattingLocale = useFormattingLocale();
  const minimums = quote.minimums.filter(({ fee }) => showsVideoFeeInDetail(fee));
  const [first] = minimums;
  if (!first) return <p className="text-sm font-medium">—</p>;
  const single = minimums.length === 1;
  const title = single ? videoQuoteLabel(first.fee.label, locale, t('ownPrice')) : t('ownPrice');
  const extraTiers = buildExtraVideoTiers({ quote, minimum: first, locale, t });
  return (
    <>
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <p aria-hidden={single} className="font-medium text-on-surface-variant">
          {title}
        </p>
        <a
          href="#pricing"
          className="shrink-0 text-on-surface-variant underline underline-offset-4"
        >
          {t('specifications')}
        </a>
      </div>
      <dl className="mt-2.5 grid gap-x-4 gap-y-2 [grid-template-columns:repeat(auto-fit,minmax(min(9rem,100%),1fr))]">
        {minimums.map((minimum) => (
          <VideoQuoteSummaryFee key={minimum.fee.key} minimum={minimum} single={single} />
        ))}
      </dl>
      {extraTiers.length > 0 && (
        <div className="mt-3.5 space-y-2 border-t border-divider pt-3">
          {extraTiers.map((tier) => (
            <VideoTierRow key={tier.label} tier={tier} formattingLocale={formattingLocale} />
          ))}
        </div>
      )}
    </>
  );
}

interface ExtraVideoTier {
  label: string;
  fee: VideoQuoteFee;
}

function buildExtraVideoTiers({
  quote,
  minimum,
  locale,
  t,
}: {
  quote: VideoQuote;
  minimum: VideoQuoteMinimum;
  locale: string;
  t: ReturnType<typeof useTranslations<'cmsModel'>>;
}): ExtraVideoTier[] {
  const seen = new Set<string>([minimum.fee.priceCredits]);
  const tiers: ExtraVideoTier[] = [];
  for (const row of quote.rows) {
    const fee = row.fees.find(
      (entry) => showsVideoFeeInDetail(entry) && entry.key === minimum.fee.key,
    );
    if (!fee || seen.has(fee.priceCredits)) continue;
    const label = row.conditions
      .map((condition) => {
        const value =
          typeof condition.value === 'boolean'
            ? t(condition.value ? 'booleanTrue' : 'booleanFalse')
            : condition.value;
        const resolved = videoQuoteLabel(condition.valueLabel, locale, value);
        if (condition.key === 'resolution') return resolved;
        if (condition.key === 'generate_audio' && condition.value === true) return '+ Audio';
        return `${videoQuoteLabel(condition.label, locale, condition.key)} ${resolved}`;
      })
      .filter(Boolean)
      .join(' ');
    if (!label) continue;
    seen.add(fee.priceCredits);
    tiers.push({ label, fee });
    if (tiers.length >= 2) break;
  }
  return tiers;
}

function VideoTierRow({
  tier,
  formattingLocale,
}: {
  tier: ExtraVideoTier;
  formattingLocale: string;
}) {
  const unit = useVideoFeeUnit(tier.fee);
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="text-on-surface-variant">{tier.label}</span>
      <span className="font-mono-tabular font-semibold text-foreground">
        {formatQuoteCredits(tier.fee.priceCredits, formattingLocale)}{' '}
        <span className="text-xs font-normal text-on-surface-variant">{unit}</span>
      </span>
    </div>
  );
}

function VideoQuoteSummaryFee({
  minimum: { fee, conditions },
  single,
}: {
  minimum: VideoQuoteMinimum;
  single: boolean;
}) {
  const t = useTranslations('cmsModel');
  const locale = useFormattingLocale();
  const unit = useVideoFeeUnit(fee);
  const heading = useFeeLabel(fee);
  return (
    <div className="min-w-0">
      <dt className={single ? 'sr-only' : 'text-xs font-medium text-on-surface-variant'}>
        {heading}
      </dt>
      <dd className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <bdi className="font-mono-tabular text-[28px] leading-8 font-bold break-all text-foreground">
            {formatQuoteCredits(fee.priceCredits, locale)}
          </bdi>
          <span className="text-xs text-on-surface-variant">{unit}</span>
        </div>
        <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-xs text-on-surface-variant">
          <bdi className="font-mono-tabular">{formatQuoteUsd(fee.priceCredits, locale)}</bdi>
          {conditions.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <VideoQuoteConditions conditions={conditions} />
            </>
          )}
        </div>
        {fee.benchmark && (
          <PriceComparison
            locale={locale}
            discount={fee.benchmark.discount}
            discounted={fee.benchmark.strike}
            benchmarkCredits={fee.benchmark.priceCredits}
            label={
              fee.benchmark.kind === 'official' && t.has('officialPrice')
                ? t('officialPrice')
                : t('listPrice')
            }
          />
        )}
      </dd>
    </div>
  );
}

function VideoQuoteConditions({ conditions }: { conditions: readonly VideoQuoteCondition[] }) {
  const t = useTranslations('cmsModel');
  const locale = useLocale();
  return (
    <span className="inline-flex flex-wrap gap-x-2 text-xs text-on-surface-variant">
      {conditions.length === 0
        ? '—'
        : conditions.map((condition) => {
            const value =
              typeof condition.value === 'boolean'
                ? t(condition.value ? 'booleanTrue' : 'booleanFalse')
                : condition.value;
            const title = videoQuoteLabel(condition.label, locale, condition.key);
            return (
              <span key={condition.key} title={title}>
                {condition.key !== 'resolution' && <span className="me-1">{title}</span>}
                <bdi>{videoQuoteLabel(condition.valueLabel, locale, value)}</bdi>
              </span>
            );
          })}
    </span>
  );
}

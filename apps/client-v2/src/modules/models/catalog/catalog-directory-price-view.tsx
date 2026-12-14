'use client';

import { useFormattingLocale, useTranslations } from '../../../lib/i18n';
import { formatMicroCredits, formatQuoteCredits } from '../../../lib/credits';
import type { CatalogDirectoryPrice, OfficialTokenPrice } from '../model-catalog-contract';
import type { VideoQuoteRate } from '../video-quote';
import { useVideoFeeUnit } from '../pricing/use-video-fee-unit';

export function CatalogDirectoryPriceView({
  value,
  variant,
  unconfirmed = false,
}: {
  value: CatalogDirectoryPrice;
  unconfirmed?: boolean;
  variant: 'card' | 'table';
}) {
  const t = useTranslations('catalog');
  if (value?.kind === 'single') return <SinglePriceView value={value} variant={variant} />;
  if (value?.kind === 'token') return <TokenPriceView value={value} variant={variant} />;
  if (value?.kind === 'details') {
    return value.minimum ? (
      <VideoStartingPrice fee={value.minimum} variant={variant} />
    ) : (
      <span className="text-muted-foreground">—</span>
    );
  }
  return (
    <span
      className={
        variant === 'table'
          ? 'font-mono-tabular text-[13px] text-[#94A3B8]'
          : 'text-xs font-normal text-on-surface-variant'
      }
    >
      {unconfirmed ? '—' : t('directory.noPrice')}
    </span>
  );
}

function VideoStartingPrice({ fee, variant }: { fee: VideoQuoteRate; variant: 'card' | 'table' }) {
  const t = useTranslations('catalog');
  const locale = useFormattingLocale();
  const unit = useVideoFeeUnit(fee);
  if (variant === 'table') {
    return (
      <div className="text-start">
        <bdi className="font-mono-tabular block text-[15px] leading-tight font-bold text-[#047857] dark:text-[#34D399]">
          <strong>{formatQuoteCredits(fee.priceCredits, locale)}</strong>
        </bdi>
        <span className="mt-0.5 block text-[11.5px] leading-tight font-normal text-[#64748B] dark:text-muted-foreground">
          {fee.unit === 'second' && !fee.unitLabel ? t('directory.perSecond') : unit}
        </span>
      </div>
    );
  }
  return (
    <bdi className="inline-flex max-w-full flex-wrap items-baseline gap-x-1 tabular-nums">
      <strong className="text-sm font-bold text-on-surface dark:text-foreground">
        {formatQuoteCredits(fee.priceCredits, locale)}
      </strong>
      <span className="text-xs font-normal text-on-surface-variant">
        {fee.unit === 'second' && !fee.unitLabel ? t('directory.perSecond') : unit}
      </span>
    </bdi>
  );
}

export function OfficialTokenPriceView({
  price,
  variant = 'detail',
}: {
  price: OfficialTokenPrice;
  variant?: 'detail' | 'table';
}) {
  const t = useTranslations('catalog');
  const labels = useTranslations('cmsModel');
  const locale = useFormattingLocale();
  return (
    <div
      className={
        variant === 'table'
          ? 'font-mono-tabular mt-1 flex flex-col gap-0.5 text-[11px] leading-[1.35] wrap-anywhere whitespace-normal text-[#94A3B8]'
          : 'mt-1 flex flex-col gap-0.5 text-[11px] leading-[1.35] wrap-anywhere whitespace-normal text-muted-foreground'
      }
    >
      {variant === 'detail' && <span>{labels('referencePrice')}</span>}
      <bdi dir="ltr" className={variant === 'table' ? 'line-through tabular-nums' : 'tabular-nums'}>
        {t('input')}{' '}
        <span>{formatMicroCredits(price.input, locale, { trimTrailingZeros: true })}</span>
        {' / '}
        {t('output')}{' '}
        <span>{formatMicroCredits(price.output, locale, { trimTrailingZeros: true })}</span>
      </bdi>
      <span>{t('directory.perMillion')}</span>
    </div>
  );
}

type TokenPrice = Extract<NonNullable<CatalogDirectoryPrice>, { kind: 'token' }>;
type SinglePrice = Extract<NonNullable<CatalogDirectoryPrice>, { kind: 'single' }>;

function TokenPriceView({ value, variant }: { value: TokenPrice; variant: 'card' | 'table' }) {
  const t = useTranslations('catalog');
  const locale = useFormattingLocale();
  if (variant === 'table') {
    return (
      <div className="text-start">
        <bdi
          dir="ltr"
          className="font-mono-tabular block text-[13.5px] leading-tight font-bold whitespace-nowrap text-[#047857] dark:text-[#34D399]"
        >
          <span>{t('input')} </span>
          <strong>
            {formatMicroCredits(value.input.priceMicro, locale, { trimTrailingZeros: true })}
          </strong>
          <span className="font-normal text-[#64748B] dark:text-muted-foreground"> / </span>
          <span>{t('output')} </span>
          <strong>
            {formatMicroCredits(value.output.priceMicro, locale, { trimTrailingZeros: true })}
          </strong>
        </bdi>
        <span className="mt-0.5 block text-[11.5px] leading-tight font-normal text-[#64748B] dark:text-muted-foreground">
          {t('directory.perMillion')}
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-start text-xs leading-[1.35] font-normal text-on-surface-variant">
      <bdi dir="ltr" className="whitespace-nowrap tabular-nums max-[360px]:whitespace-normal">
        <span>{t('input')} </span>
        <strong className="font-bold text-on-surface dark:text-foreground">
          {formatMicroCredits(value.input.priceMicro, locale, { trimTrailingZeros: true })}
        </strong>
        <span className="text-on-surface-variant/70"> / </span>
        <span>{t('output')} </span>
        <strong className="font-bold text-on-surface dark:text-foreground">
          {formatMicroCredits(value.output.priceMicro, locale, { trimTrailingZeros: true })}
        </strong>
      </bdi>
      <span className="inline-block text-[11px] font-normal whitespace-nowrap text-on-surface-variant">
        {t('directory.perMillion')}
      </span>
    </div>
  );
}

function SinglePriceView({ value, variant }: { value: SinglePrice; variant: 'card' | 'table' }) {
  const t = useTranslations('catalog');
  const content = useTranslations('cmsModel');
  const locale = useFormattingLocale();
  const amount = formatMicroCredits(value.rate.priceMicro, locale, { trimTrailingZeros: true });
  const standard =
    value.rate.discounted && value.rate.standardPriceMicro !== undefined
      ? formatMicroCredits(value.rate.standardPriceMicro, locale, { trimTrailingZeros: true })
      : null;
  const unitKeys = {
    image: 'directory.perImage',
    second: 'directory.perSecond',
    million_tokens: 'directory.perMillion',
  } as const;
  const unit = t(unitKeys[value.rate.unit]);
  let billingUnit = unit;
  if (variant === 'table') {
    if (value.rate.unit === 'image') billingUnit = t('directory.billedPerImage');
    if (value.rate.unit === 'second') billingUnit = t('directory.billedPerSecond');
  }
  return (
    <div className="text-start">
      <bdi
        dir="ltr"
        className="inline-flex max-w-full flex-wrap items-baseline gap-x-1 whitespace-nowrap tabular-nums max-[360px]:whitespace-normal"
      >
        {standard && variant === 'card' && (
          <del
            title={content('listPrice')}
            className="text-xs font-normal text-on-surface-variant/70 decoration-on-surface-variant/60"
          >
            {standard}
          </del>
        )}
        <strong
          className={
            variant === 'card'
              ? 'text-sm font-bold text-on-surface dark:text-foreground'
              : 'font-mono-tabular text-[15px] leading-tight font-bold text-[#047857] dark:text-[#34D399]'
          }
        >
          {amount}
        </strong>
        {variant === 'card' && (
          <span className="text-xs font-normal text-on-surface-variant">{unit}</span>
        )}
      </bdi>
      {variant === 'table' && (
        <span className="mt-0.5 block text-[11.5px] leading-tight text-[#64748B] dark:text-muted-foreground">
          {value.rate.resolution && `${value.rate.resolution} · `}
          {billingUnit}
        </span>
      )}
    </div>
  );
}

export function CatalogDiscountBadge({
  value,
  showStandard = false,
  variant = 'card',
}: {
  value: CatalogDirectoryPrice;
  showStandard?: boolean;
  variant?: 'card' | 'table';
}) {
  const t = useTranslations('catalog');
  const content = useTranslations('cmsModel');
  const locale = useFormattingLocale();
  if (!value || value.discount === null || value.discount < 0.001) return null;
  let standard;
  if (value.kind === 'single') standard = value.rate.standardPriceMicro;
  if (value.kind === 'token') standard = value.input.standardPriceMicro;
  const outputStandard = value.kind === 'token' ? value.output.standardPriceMicro : null;
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <span
        className={
          variant === 'table'
            ? 'font-mono-tabular inline-flex items-center gap-1 rounded-full bg-[#ECFDF5] px-2 py-0.5 text-[11.5px] leading-tight font-semibold text-[#047857] dark:bg-savings-surface dark:text-savings-foreground'
            : 'font-mono-tabular inline-flex items-center gap-1 rounded-full bg-savings-bright px-2.5 py-1 text-[10px] leading-tight font-bold tracking-wider text-white shadow-xs dark:text-primary-foreground'
        }
      >
        <bdi dir="ltr">
          {new Intl.NumberFormat(locale, {
            style: 'percent',
            maximumFractionDigits: 1,
          }).format(value.discount)}
        </bdi>{' '}
        <span>{t('directory.off')}</span>
      </span>
      {showStandard && standard && (
        <span
          className={
            variant === 'table'
              ? 'font-mono-tabular text-[11.5px] text-[#94A3B8]'
              : 'text-[10px] text-muted-foreground'
          }
        >
          {content('listPrice')}{' '}
          <del>{formatMicroCredits(standard, locale, { trimTrailingZeros: true })}</del>
          {outputStandard && (
            <>
              {' / '}
              <del>{formatMicroCredits(outputStandard, locale, { trimTrailingZeros: true })}</del>
            </>
          )}
        </span>
      )}
    </span>
  );
}

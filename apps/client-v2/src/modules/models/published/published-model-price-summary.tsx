'use client';

import { useFormattingLocale, useTranslations } from '../../../lib/i18n';
import { formatQuoteCredits, formatQuoteUsd } from '../../../lib/credits';
import { cn } from '../../../lib/cn';
import type {
  ModelCatalogDetail,
  ModelCatalogResource,
  PricingSummary,
} from '../model-catalog-contract';
import { PriceAmount } from '../pricing/price-amount';
import { DetailPriceValue } from '../pricing/detail-price-table';
import { useVideoFeeUnit } from '../pricing/use-video-fee-unit';
import type { VideoQuoteRate } from '../video-quote';
import { PriceComparison } from '../pricing/price-comparison';
import { VideoQuoteSummary } from './video-quote-summary';
import { PriceCategory } from '../pricing/price-rate-labels';

export function PublishedModelPriceSummary({
  catalog,
  anchor = false,
}: {
  catalog: ModelCatalogResource;
  anchor?: boolean;
}) {
  const t = useTranslations('cmsModel');
  const detail = catalog.status === 'available' ? catalog.detail : null;
  return (
    <section
      id={anchor ? 'pricing' : undefined}
      aria-label={anchor ? t('pricing') : undefined}
      className="min-w-0"
    >
      <aside aria-label={t('priceAmount')} className="min-w-0 max-w-2xl">
        {detail?.videoQuote ? (
          <VideoQuoteSummary quote={detail.videoQuote} />
        ) : (
          <>
            <p className="sr-only">{t('priceAmount')}</p>
            <AvailablePrice
              detail={detail}
              upstreamUnavailable={catalog.status === 'unavailable'}
            />
          </>
        )}
      </aside>
    </section>
  );
}

function findCacheReadPrice(detail: ModelCatalogDetail | null) {
  if (!detail) return null;
  for (const group of detail.priceGroups) {
    const rate = group.rates.find(
      (item) => item.cache === true && (item.key === 'cr' || item.key.includes('read')),
    );
    if (rate) return rate.priceCredits;
  }
  return null;
}

function AvailablePrice({
  detail,
  upstreamUnavailable,
}: {
  detail: ModelCatalogDetail | null;
  upstreamUnavailable: boolean;
}) {
  const t = useTranslations('cmsModel');
  const catalog = useTranslations('catalog');
  const errors = useTranslations('auth.errors');
  if (detail?.directoryPrice?.kind === 'details' && detail.directoryPrice.minimum)
    return <MeteredMinimum rate={detail.directoryPrice.minimum} />;
  if (detail?.summaries.length) {
    return (
      <PriceSummaryRates
        rates={detail.summaries}
        cacheReadCredits={detail.kind === 'text' ? findCacheReadPrice(detail) : null}
      />
    );
  }
  if (detail?.priceGroups.length)
    return (
      <a href="#pricing" className="text-sm font-medium text-brand-secondary underline">
        {t('pricing')}
      </a>
    );
  return (
    <div className="rounded-2xl bg-surface-low px-4 py-3.5">
      <p className="text-sm font-semibold text-foreground">
        {upstreamUnavailable || detail?.pricingStatus === 'unavailable'
          ? '—'
          : catalog('directory.noPrice')}
      </p>
      {upstreamUnavailable && (
        <p role="status" className="mt-1 text-xs text-on-surface-variant">
          {errors('network')}
        </p>
      )}
    </div>
  );
}

function MeteredMinimum({ rate }: { rate: VideoQuoteRate }) {
  const locale = useFormattingLocale();
  const unit = useVideoFeeUnit(rate);
  return (
    <span className="inline-flex flex-col items-center">
      <DetailPriceValue usd={false} amount={rate.priceCredits} locale={locale} unit={unit} />
      <bdi className="text-xs text-muted-foreground">
        {formatQuoteUsd(rate.priceCredits, locale)}
      </bdi>
    </span>
  );
}

function rateGridCols(showCacheTile: boolean, rateCount: number) {
  if (showCacheTile) return 'grid-cols-3';
  return rateCount > 1 ? 'grid-cols-2' : 'grid-cols-1';
}

function PriceSummaryRates({
  rates,
  cacheReadCredits,
}: {
  rates: readonly PricingSummary[];
  cacheReadCredits: string | null;
}) {
  const t = useTranslations('cmsModel');
  const catalog = useTranslations('catalog');
  const locale = useFormattingLocale();
  const singleMedia =
    rates.length === 1 && (rates[0].category === 'image' || rates[0].category === 'video');
  const hasTokenPair =
    rates.length === 2 &&
    rates.some((item) => item.category === 'input') &&
    rates.some((item) => item.category === 'output');
  const showCacheTile = hasTokenPair && cacheReadCredits !== null;

  if (singleMedia) {
    const [rate] = rates;
    const comparison = (
      <PriceComparison
        discount={rate.discount}
        discounted={rate.discounted}
        standardPriceMicro={rate.standardPriceMicro}
        locale={locale}
        label={t('listPrice')}
      />
    );
    return (
      <dl className="rounded-2xl bg-surface-low p-4">
        <div className="min-w-0">
          <dt className="sr-only">
            <PriceCategory category={rate.category} />
          </dt>
          <dd className="min-w-0 [&_del]:min-w-0 [&_del]:break-all">
            <PriceAmount
              unit={rate.unit}
              minimum={rate.minimum}
              variant="emphasized"
              className="max-w-full flex-wrap justify-start whitespace-normal max-sm:max-w-full [&>span:first-child]:font-mono-tabular [&>span:first-child]:text-[28px] [&>span:first-child]:leading-9 [&>span:first-child]:font-bold [&>span:first-child]:break-all"
            />
            {comparison}
          </dd>
        </div>
      </dl>
    );
  }

  return (
    <dl className={cn('grid gap-2.5', rateGridCols(showCacheTile, rates.length))}>
      {rates.map((rate) => {
        const comparison = (
          <PriceComparison
            discount={rate.discount}
            discounted={rate.discounted}
            standardPriceMicro={rate.standardPriceMicro}
            locale={locale}
            label={t('listPrice')}
          />
        );
        const card = (
          <div
            key={rate.category}
            className={cn('min-w-0 rounded-2xl bg-surface-low', showCacheTile ? 'p-3' : 'p-3.5')}
          >
            <dt className="mb-1 text-[11px] font-medium text-on-surface-variant">
              <PriceCategory category={rate.category} />
            </dt>
            <dd className="min-w-0 [&_del]:min-w-0 [&_del]:break-all">
              <PriceAmount
                unit={rate.unit}
                minimum={rate.minimum}
                variant="stacked"
                comparison={comparison}
                className="min-w-0 [&>span:first-child]:font-mono-tabular [&>span:first-child]:text-lg [&>span:first-child]:leading-6 [&>span:first-child]:font-bold [&>span:first-child]:break-all [&>span:last-child]:text-[10px] [&>span:last-child]:leading-4"
              />
            </dd>
          </div>
        );
        if (showCacheTile && rate.category === 'input') {
          return (
            <div key="input-and-cache" className="contents">
              {card}
              <div className="min-w-0 rounded-2xl bg-surface-low p-3">
                <dt className="mb-1 text-[11px] font-medium text-on-surface-variant">
                  Cached Input
                </dt>
                <dd className="min-w-0">
                  <span className="font-mono-tabular block text-lg leading-6 font-bold text-brand-secondary">
                    {formatQuoteCredits(cacheReadCredits, locale)}
                  </span>
                  <span className="block text-[10px] leading-4 text-text-tertiary">
                    {catalog('directory.perMillion')}
                  </span>
                </dd>
              </div>
            </div>
          );
        }
        return card;
      })}
    </dl>
  );
}

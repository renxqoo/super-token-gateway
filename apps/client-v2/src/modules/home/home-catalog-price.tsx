import { useTranslations } from 'next-intl';
import { useFormattingLocale } from '../../lib/i18n';
import { useVideoFeeUnit, PriceComparison, type CoreModelPricing } from '../models/home';
import { cn } from '../../lib/cn';
import { formatMicroCredits, formatQuoteCredits } from '../../lib/credits';

import type { CompactModelRate } from './home-price-helpers';

function DetailedUnit({ fee }: { fee: Exclude<CompactModelRate['unit'], string> }) {
  return useVideoFeeUnit(fee);
}

export function HomeRateUnit({ unit }: { unit: CompactModelRate['unit'] }) {
  const t = useTranslations('homeUi.catalog');
  return typeof unit === 'string' ? t(`priceUnits.${unit}`) : <DetailedUnit fee={unit} />;
}

function videoStartingAmount(
  price: Extract<CoreModelPricing['directoryPrice'], { kind: 'details' }>,
  locale: string,
) {
  const { minimum } = price;
  if (minimum?.unit !== 'second' || minimum.unitQuantity !== '1' || minimum.unitLabel) return null;
  return formatQuoteCredits(minimum.priceCredits, locale);
}

function HomeRateAmount({
  amount,
  unit,
  tone,
}: {
  amount: string;
  unit: string;
  tone: 'light' | 'dark';
}) {
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-1">
      <span
        className={cn(
          'font-mono-tabular leading-5 font-bold tracking-tight break-all',
          'text-[13px]',
          tone === 'dark' ? 'text-white' : 'text-[#0B0E14] dark:text-foreground',
        )}
      >
        <bdi dir="ltr">{amount}</bdi>
      </span>
      <span
        className={cn(
          'leading-4',
          'text-[11px] font-medium tracking-tight wrap-anywhere',
          tone === 'dark' ? 'text-white/65' : 'text-[#475569] dark:text-on-surface-variant',
        )}
      >
        {unit}
      </span>
    </span>
  );
}

function HomeSummaryPriceList({
  summaries,
  locale,
  tone,
}: {
  summaries: CoreModelPricing['summaries'];
  locale: string;
  tone: 'light' | 'dark';
}) {
  const t = useTranslations('homeUi.catalog');
  return (
    <div className="min-w-0">
      <dl className="min-w-0">
        {summaries.map((rate) => (
          <div key={rate.category} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            <dt className="sr-only">{t(`priceCategories.${rate.category}`)}</dt>
            <dd className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
              <HomeRateAmount
                amount={formatMicroCredits(rate.minimum, locale, { trimTrailingZeros: true })}
                unit={t(`priceUnits.${rate.unit}`)}
                tone={tone}
              />
              {summaries.length === 1 ? (
                <PriceComparison
                  discount={rate.discount}
                  discounted={rate.discounted}
                  standardPriceMicro={rate.standardPriceMicro}
                  locale={locale}
                  label={t('standardPrice')}
                />
              ) : (
                rate.discounted &&
                rate.standardPriceMicro && (
                  <del
                    aria-label={t('standardPrice')}
                    className="font-mono-tabular min-w-0 text-[11px] break-all text-text-tertiary"
                  >
                    <bdi dir="ltr">
                      {formatMicroCredits(rate.standardPriceMicro, locale, {
                        trimTrailingZeros: true,
                      })}
                    </bdi>
                  </del>
                )
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function HomeDetailsPrice({
  directoryPrice,
  locale,
  tone,
}: {
  directoryPrice: Extract<CoreModelPricing['directoryPrice'], { kind: 'details' }>;
  locale: string;
  tone: 'light' | 'dark';
}) {
  const t = useTranslations('homeUi.catalog');
  const amount = videoStartingAmount(directoryPrice, locale);
  if (amount === null) return null;
  return (
    <div className="min-w-0">
      <HomeRateAmount amount={amount} unit={t('videoStartingUnit')} tone={tone} />
    </div>
  );
}

export function HomeCatalogPrice({
  price,
  pending = false,
  tone = 'light',
}: {
  price: CoreModelPricing | null;
  pending?: boolean;
  tone?: 'light' | 'dark';
}) {
  const t = useTranslations('homeUi.catalog');
  const locale = useFormattingLocale();
  const summaries = price?.summaries ?? [];

  if (pending) {
    return (
      <p role="status" className={cn('text-[11px]', 'text-on-surface-variant')}>
        {t('loading')}
      </p>
    );
  }

  if (price?.directoryPrice?.kind === 'details') {
    return <HomeDetailsPrice directoryPrice={price.directoryPrice} locale={locale} tone={tone} />;
  }

  if (summaries.length > 0) {
    return <HomeSummaryPriceList summaries={summaries} locale={locale} tone={tone} />;
  }

  return null;
}

'use client';

import { useFormattingLocale, useTranslations } from '../../../lib/i18n';
import { hasPricingConditions, type PricingRate } from './pricing-data';

export function PriceCategory({ category }: { category: PricingRate['category'] }) {
  const catalog = useTranslations('catalog');
  return category === 'input' || category === 'output'
    ? catalog(category)
    : catalog(`publishedModalities.${category}`);
}

export function PriceConditions({ rate }: { rate: PricingRate }) {
  const content = useTranslations('cmsModel');
  const catalog = useTranslations('catalog');
  const locale = useFormattingLocale();
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
      <TokenContextCondition rate={rate} />
      {rate.resolution && <bdi className="font-medium text-foreground">{rate.resolution}</bdi>}
      {rate.durations.length > 0 && (
        <span>
          <bdi>
            {rate.durations.map((n) => new Intl.NumberFormat(locale).format(n)).join(' / ')}
          </bdi>{' '}
          {content('unitSecond')}
        </span>
      )}
      {rate.generateAudio !== null && (
        <span>
          {catalog('publishedModalities.audio')} ·{' '}
          {content(rate.generateAudio ? 'booleanTrue' : 'booleanFalse')}
        </span>
      )}
      {!hasPricingConditions(rate) && <span aria-hidden="true">—</span>}
    </div>
  );
}

function TokenContextCondition({ rate }: { rate: PricingRate }) {
  const content = useTranslations('cmsModel');
  const catalog = useTranslations('catalog');
  const locale = useFormattingLocale();
  const range = rate.contextRange;
  if (!range) return null;
  const format = new Intl.NumberFormat(locale);
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1">
      <PriceCategory category={rate.category} />
      <span>· {catalog('context')}</span>
      <bdi dir="ltr">
        {range.minExclusive > 0 && `> ${format.format(range.minExclusive)}`}
        {range.minExclusive > 0 && range.maxInclusive !== undefined && ' · '}
        {range.maxInclusive !== undefined && `≤ ${format.format(range.maxInclusive)}`}
      </bdi>
      <span>{content('unitToken')}</span>
    </span>
  );
}

'use client';

import { useLocale, useFormattingLocale, useTranslations } from '../../../lib/i18n';
import type { VideoQuoteLabels, VideoQuoteRate } from '../video-quote';

export function videoQuoteLabel(
  labels: VideoQuoteLabels | undefined,
  locale: string,
  fallback: string,
) {
  if (!labels) return fallback;
  const variants = new Map(
    Object.entries(labels).map(([key, label]) => [key.toLowerCase(), label]),
  );
  const language = locale.toLowerCase();
  return (
    variants.get(language) ?? variants.get(language.split('-')[0]) ?? variants.get('en') ?? fallback
  );
}

export function useVideoFeeUnit(
  fee: Omit<VideoQuoteRate, 'unit'> & { unit: VideoQuoteRate['unit'] | 'image' },
) {
  const t = useTranslations('cmsModel');
  const catalog = useTranslations('catalog');
  const locale = useLocale();
  const formatting = useFormattingLocale();
  const number = new Intl.NumberFormat(formatting);
  const unit = {
    second: () => t('unitSecond'),
    image: () => t('unitImage', { count: 1 }),
    count: () => (t.has('unitItem') ? t('unitItem') : `${number.format(1)} ${t('billingUnit')}`),
    token: () => t('unitToken'),
    credit: () => `credit (${catalog('provider')})`,
    task: () => t('unitRequest', { count: 1 }),
  }[fee.unit]();
  const unitLabel = videoQuoteLabel(fee.unitLabel, locale, unit);
  const quantity = number.format(Number(fee.unitQuantity));
  const billingUnit = fee.unitQuantity === '1' ? unitLabel : `${quantity} ${unitLabel}`;
  return `${t('unitCredit')} / ${billingUnit}`;
}

'use client';

import type { ReactNode } from 'react';
import { useFormattingLocale, useTranslations } from '../../../lib/i18n';
import { formatMicroCredits } from '../../../lib/credits';
import { cn } from '../../../lib/cn';
import type { PricingRate } from './pricing-data';

const amountPlaceholder = '{amount}';

const priceStyles = {
  plain: {
    root: 'font-normal whitespace-normal text-foreground',
    amount: undefined,
    unit: undefined,
  },
  concise: {
    root: 'font-normal whitespace-nowrap text-muted-foreground',
    amount: undefined,
    unit: 'text-xs text-muted-foreground',
  },
  emphasized: {
    root: 'inline-flex items-baseline justify-center gap-x-1.5 gap-y-0.5 whitespace-nowrap max-sm:max-w-40 max-sm:flex-wrap max-sm:whitespace-normal',
    amount: 'text-lg font-semibold text-foreground',
    unit: 'text-xs font-normal text-muted-foreground',
  },
  stacked: {
    root: 'block text-foreground',
    amount: 'block text-xl leading-8 font-medium tracking-[-.03em]',
    unit: 'block text-xs leading-5 font-normal text-text-tertiary',
  },
};

export function PriceAmount({
  unit,
  minimum,
  maximum = minimum,
  variant = 'plain',
  showUnit = false,
  comparison,
  className,
}: {
  unit: PricingRate['unit'];
  minimum: string;
  maximum?: string;
  variant?: keyof typeof priceStyles;
  showUnit?: boolean;
  comparison?: ReactNode;
  className?: string;
}) {
  const plain = variant === 'plain';
  const concise = variant === 'concise';
  const { amount, display, unitLabel } = usePriceLabel({
    unit,
    minimum,
    maximum,
    trimTrailingZeros: !plain,
  });
  const styles = priceStyles[variant];

  return (
    <bdi
      dir="ltr"
      title={plain ? undefined : display}
      className={cn('tabular-nums', styles.root, className)}
    >
      {plain ? (
        display
      ) : (
        <>
          <span className={styles.amount}>{amount}</span>
          {!concise && ' '}
          {variant === 'stacked' && comparison}
          <span className={concise && !showUnit ? 'sr-only' : styles.unit}>
            {concise && ' '}
            {concise && showUnit ? unitLabel.replace(/\s*\/\s*/g, '/') : unitLabel}
          </span>
        </>
      )}
    </bdi>
  );
}

function usePriceLabel({
  unit,
  minimum,
  maximum,
  trimTrailingZeros,
}: {
  unit: PricingRate['unit'];
  minimum: string;
  maximum: string;
  trimTrailingZeros: boolean;
}) {
  const locale = useFormattingLocale();
  const content = useTranslations('cmsModel');
  const catalog = useTranslations('catalog');
  const options = { trimTrailingZeros };
  const formattedMinimum = formatMicroCredits(minimum, locale, options);
  const amount =
    minimum === maximum
      ? formattedMinimum
      : `${formattedMinimum} – ${formatMicroCredits(maximum, locale, options)}`;
  const template =
    unit === 'million_tokens'
      ? catalog('quoteUnit', { amount: amountPlaceholder })
      : content('pricePer', {
          amount: `${amountPlaceholder} ${content('unitCredit')}`,
          quantity: new Intl.NumberFormat(locale).format(1),
          unit: content(unit === 'image' ? 'unitImage' : 'unitVideoSecond', { count: 1 }),
        });
  const parts = template.split(amountPlaceholder);
  const [prefix, ...suffix] = parts;
  const leadingUnit = prefix.trim();

  if (unit === 'million_tokens' && leadingUnit && suffix.length > 0) {
    return {
      amount,
      display: `${amount}${suffix.join(amount).trimEnd()}/${leadingUnit}`,
      unitLabel: `${suffix.join('').trimEnd()}/${leadingUnit}`.trim(),
    };
  }
  return {
    amount,
    display: parts.join(amount).trim(),
    unitLabel: parts.join('').trim(),
  };
}

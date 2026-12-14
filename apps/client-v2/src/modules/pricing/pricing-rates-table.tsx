'use client';

import { useState } from 'react';
import { PriceUnitToggle, type PriceUnit } from '../../components/ui/price-unit-toggle';
import { walletCreditsPerUsd } from '../../lib/credits';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';
import { formatModalityBillingUnit } from './pricing-billing-unit';
import { canTryModel } from '../models';
import type { PricingEntry } from './pricing-contract';
import {
  formatEstimatorUsd,
  formatOutputPerDollar,
  parseEstimatorRate,
  type ParsedRate,
} from './pricing-estimator-rates';

type FormatCost = (amount: number) => string;
function OneAsterPriceCell({
  entry,
  rate,
  format,
}: {
  entry: PricingEntry;
  rate: ParsedRate | null;
  format: FormatCost;
}) {
  const t = useTranslations('pricingPage');
  if (!rate) {
    const unconfirmed = entry.priceUnavailable || entry.price?.pricingStatus === 'unavailable';
    return (
      <td className="px-5 py-4 whitespace-nowrap">
        <span className="text-xs font-normal text-outline">
          {unconfirmed ? t('quoteUnavailable') : t('noPrices')}
        </span>
      </td>
    );
  }
  return (
    <td
      title={rate.creditsHint}
      className="font-mono-tabular px-5 py-4 whitespace-nowrap font-bold text-brand-secondary"
    >
      <bdi dir="ltr">
        {format(rate.unitCost)}
        {rate.outputUnitCost !== null && (
          <>
            <span className="font-normal text-on-surface-variant"> / </span>
            {format(rate.outputUnitCost)}
          </>
        )}
      </bdi>
    </td>
  );
}

function ReferencePriceCell({ rate, format }: { rate: ParsedRate | null; format: FormatCost }) {
  if (!rate || rate.referenceUnitCost === null) {
    return (
      <td className="font-mono-tabular px-5 py-4 whitespace-nowrap text-outline">
        <span aria-hidden="true">—</span>
      </td>
    );
  }
  return (
    <td className="font-mono-tabular px-5 py-4 whitespace-nowrap text-outline">
      <del>
        <bdi dir="ltr">
          {format(rate.referenceUnitCost)}
          {rate.referenceOutputUnitCost !== null && ` / ${format(rate.referenceOutputUnitCost)}`}
        </bdi>
      </del>
    </td>
  );
}

function PricingRateRow({
  entry,
  rate,
  market,
  discount,
  format,
}: {
  entry: PricingEntry;
  rate: ParsedRate | null;
  market: boolean;
  discount: boolean;
  format: FormatCost;
}) {
  const t = useTranslations('pricingPage');
  const canTry = canTryModel(entry);
  return (
    <tr className="transition-colors hover:bg-surface-low/50">
      <th
        scope="row"
        className="px-6 py-4 text-start font-semibold whitespace-nowrap text-foreground"
      >
        <Link
          href={`/models/${entry.slug}`}
          className="transition-colors hover:text-brand-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {entry.name}
        </Link>
        {entry.developer ? (
          <span className="font-normal text-on-surface-variant"> ({entry.developer})</span>
        ) : null}
      </th>
      <td className="px-5 py-4 whitespace-nowrap text-on-surface-variant">
        {formatModalityBillingUnit(entry, rate, t)}
      </td>
      <OneAsterPriceCell format={format} entry={entry} rate={rate} />
      {market && <ReferencePriceCell format={format} rate={rate} />}
      {discount && (
        <td className="px-5 py-4 whitespace-nowrap">
          {rate?.discountRatio !== null && rate?.discountRatio !== undefined ? (
            <span className="font-mono-tabular inline-flex rounded-full bg-savings-surface px-2.5 py-1 text-xs font-semibold text-savings-foreground">
              <bdi dir="ltr">-{(rate.discountRatio * 100).toFixed(1)}%</bdi>
            </span>
          ) : (
            <span className="font-mono-tabular text-outline" aria-hidden="true">
              —
            </span>
          )}
        </td>
      )}
      <td className="font-mono-tabular px-5 py-4 whitespace-nowrap text-on-surface">
        {rate ? (
          <bdi dir="ltr">{formatOutputPerDollar(rate)}</bdi>
        ) : (
          <span className="text-outline" aria-hidden="true">
            —
          </span>
        )}
      </td>
      <td className="px-6 py-4 text-end whitespace-nowrap">
        <Link
          href={`/models/${entry.slug}`}
          aria-label={t(canTry ? 'tryModel' : 'viewModel', { model: entry.name })}
          className="font-semibold text-brand-secondary hover:underline"
        >
          {t(canTry ? 'tryAction' : 'viewAction')} <span aria-hidden="true">→</span>
        </Link>
      </td>
    </tr>
  );
}

export function PricingRatesTable({ entries }: { entries: readonly PricingEntry[] }) {
  const t = useTranslations('pricingPage');
  const catalog = useTranslations('catalog');
  const [unit, setUnit] = useState<PriceUnit>('USD');
  const locale = useFormattingLocale();
  const number = new Intl.NumberFormat(locale, { maximumSignificantDigits: 12 });
  const format: FormatCost = (amount) =>
    unit === 'USD' ? formatEstimatorUsd(amount) : number.format(amount * walletCreditsPerUsd);
  const rows = entries.map((entry) => ({ entry, rate: parseEstimatorRate(entry) }));
  const market = rows.some(({ rate }) => rate?.referenceUnitCost != null);
  const discount = rows.some(({ rate }) => rate?.discountRatio != null);
  return (
    <div className="overflow-hidden rounded-[28px] bg-surface-lowest shadow-[0_10px_36px_rgba(15,23,42,0.05)] dark:bg-card dark:shadow-[0_16px_44px_rgba(0,0,0,0.44)]">
      {rows.some(({ rate }) => rate) && (
        <div className="flex justify-end px-5 pt-3">
          <PriceUnitToggle value={unit} onChange={setUnit} />
        </div>
      )}
      <div className="overflow-x-auto" tabIndex={0}>
        <table className="w-full min-w-[880px] border-collapse text-start">
          <caption className="sr-only">{t('directoryTitle')}</caption>
          <thead>
            <tr className="border-b border-surface-low font-mono-tabular text-[11px] tracking-[0.08em] text-on-surface-variant uppercase dark:border-divider">
              <th scope="col" className="px-6 py-4 text-start font-semibold">
                {t('colModel')}
              </th>
              <th scope="col" className="px-5 py-4 text-start font-semibold">
                {t('colModality')}
              </th>
              <th scope="col" className="px-5 py-4 text-start font-semibold">
                {t('colPrice')}
              </th>
              {market && (
                <th scope="col" className="px-5 py-4 text-start font-semibold">
                  {t('colReference')}
                </th>
              )}
              {discount && (
                <th scope="col" className="px-5 py-4 text-start font-semibold">
                  {t('colSavings')}
                </th>
              )}
              <th scope="col" className="px-5 py-4 text-start font-semibold">
                {t('colOutputPerDollar')}
              </th>
              <th scope="col" className="px-6 py-4 text-end font-semibold">
                {t('colAction')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-surface-low text-sm dark:divide-divider">
            {rows.map(({ entry, rate }) => (
              <PricingRateRow
                format={format}
                rate={rate}
                market={market}
                discount={discount}
                key={entry.id}
                entry={entry}
              />
            ))}
          </tbody>
        </table>
      </div>
      <div className="bg-surface-low/60 px-6 py-4 text-xs text-on-surface-variant">
        {unit === 'USD' ? catalog('directory.priceNotice') : t('priceNote')}
      </div>
    </div>
  );
}

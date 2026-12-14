'use client';

import { useState } from 'react';
import { PriceUnitToggle, type PriceUnit } from '../../../components/ui/price-unit-toggle';
import { useLocale, useTranslations } from '../../../lib/i18n';
import type { DetailPriceGroup, DetailPriceRate } from '../detail-pricing-contract';
import { lowerPrice } from '../video-quote';
import {
  type ComparisonColumns,
  DetailPriceComparisonCells,
  DetailPriceTable,
  DetailPriceValue,
} from './detail-price-table';
import { detailChargeLabel, detailPriceLabels } from './detail-price-labels';
import { PriceCategory } from './price-rate-labels';
import { useVideoFeeUnit, videoQuoteLabel } from './use-video-fee-unit';

function comparisonColumns(rates: readonly DetailPriceRate[]): ComparisonColumns {
  let market = false;
  let discount = false;
  for (const { priceCredits, benchmark } of rates) {
    if (!benchmark) continue;
    if (lowerPrice(benchmark.priceCredits, priceCredits)) return { market: false, discount: false };
    market = true;
    if ((benchmark.discount ?? 0) > 0) discount = true;
  }
  return { market, discount };
}

export function ModelDetailRates({
  groups,
  modelName,
  missingPrice,
  formattingLocale: locale,
}: {
  groups: readonly DetailPriceGroup[];
  modelName: string;
  missingPrice: string;
  formattingLocale: string;
}) {
  const language = useLocale();
  const ux = useTranslations('modelUX');
  const [currency, setCurrency] = useState<PriceUnit>('credits');
  const [expanded, setExpanded] = useState(false);
  const rates = groups.flatMap((group) => group.rates);
  const collapsible = rates.length > 6;
  const [first] = groups;
  const visible =
    collapsible && !expanded && first ? [{ ...first, rates: first.rates.slice(0, 6) }] : groups;
  const columns = comparisonColumns(rates);
  const meteredCharges = new Set(
    rates.filter((rate) => !rate.category && !rate.cache).map((rate) => rate.key),
  );
  return (
    <>
      {rates.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
          <PriceUnitToggle value={currency} onChange={setCurrency} />
          {collapsible && (
            <button
              type="button"
              aria-expanded={expanded}
              className="min-h-9 rounded-full px-3 text-sm font-semibold text-brand-secondary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => setExpanded(!expanded)}
            >
              {ux(expanded ? 'collapse' : 'showAll')}
            </button>
          )}
        </div>
      )}
      <DetailPriceTable columns={columns} labels={detailPriceLabels(language)}>
        {groups.length === 0 ? (
          <tbody>
            <tr>
              <th scope="row" className="text-start">
                <bdi>{modelName}</bdi>
              </th>
              <td data-current-price className="text-muted-foreground">
                {missingPrice}
              </td>
            </tr>
          </tbody>
        ) : (
          visible.map((group) => (
            <tbody key={group.id}>
              {group.rates.map((rate) => (
                <DetailRateRow
                  key={rate.key}
                  columns={columns}
                  usd={currency === 'USD'}
                  group={group}
                  rate={rate}
                  locale={locale}
                  distinguishCharges={meteredCharges.size > 1}
                />
              ))}
            </tbody>
          ))
        )}
      </DetailPriceTable>
    </>
  );
}

function DetailRateRow({
  group,
  rate,
  locale,
  distinguishCharges,
  columns,
  usd,
}: {
  group: DetailPriceGroup;
  rate: DetailPriceRate;
  locale: string;
  distinguishCharges: boolean;
  columns: ComparisonColumns;
  usd: boolean;
}) {
  const language = useLocale();
  const catalog = useTranslations('catalog');
  const mediaUnit = useVideoFeeUnit(rate);
  const creditsUnit =
    rate.unit === 'token' && !rate.unitLabel ? catalog('directory.perMillion') : mediaUnit;
  const unit = usd ? creditsUnit.replace(/^[^/]+\//u, 'USD /') : creditsUnit;
  const charge = videoQuoteLabel(rate.label, language, detailChargeLabel(language, rate.key));
  return (
    <tr>
      <th scope="row" className="text-start">
        <PriceGroupSpec group={group} locale={locale} />
        {showRateName(group, rate, distinguishCharges) && (
          <span className="block text-xs text-muted-foreground">
            {rate.category ? <PriceCategory category={rate.category} /> : charge}
          </span>
        )}
      </th>
      <td data-current-price className="text-success">
        <DetailPriceValue usd={usd} amount={rate.priceCredits} locale={locale} unit={unit} />
      </td>
      <DetailPriceComparisonCells
        columns={columns}
        usd={usd}
        price={rate.benchmark?.priceCredits}
        discount={rate.benchmark?.discount}
        locale={locale}
        unit={unit}
      />
    </tr>
  );
}

function showRateName(group: DetailPriceGroup, rate: DetailPriceRate, distinguishCharges: boolean) {
  const hasSpec =
    group.contextRange !== undefined || group.conditions.length > 0 || group.durations.length > 0;
  return (
    rate.category === 'input' ||
    rate.category === 'output' ||
    rate.cache === true ||
    rate.key === 'input_duration' ||
    rate.key === 'input_image_count' ||
    distinguishCharges ||
    group.rates.length > 1 ||
    !hasSpec
  );
}

function PriceGroupSpec({ group, locale }: { group: DetailPriceGroup; locale: string }) {
  const content = useTranslations('cmsModel');
  const catalog = useTranslations('catalog');
  const language = useLocale();
  const format = new Intl.NumberFormat(locale);
  const range = group.contextRange;
  return (
    <span className="flex flex-wrap gap-x-2 gap-y-1 text-sm font-medium">
      {range && (
        <span>
          {catalog('context')}{' '}
          <bdi dir="ltr">
            {range.minExclusive > 0 && `> ${format.format(range.minExclusive)}`}
            {range.minExclusive > 0 && range.maxInclusive !== undefined && ' · '}
            {range.maxInclusive !== undefined && `≤ ${format.format(range.maxInclusive)}`}
          </bdi>{' '}
          {content('unitToken')}
        </span>
      )}
      {group.conditions.map(({ key, label, valueLabel, value }) => (
        <span key={key}>
          {key !== 'resolution' && (
            <span className="me-1">
              {videoQuoteLabel(
                label,
                language,
                key === 'generate_audio' ? catalog('publishedModalities.audio') : key,
              )}
            </span>
          )}
          <bdi>
            {videoQuoteLabel(
              valueLabel,
              language,
              typeof value === 'boolean' ? content(value ? 'booleanTrue' : 'booleanFalse') : value,
            )}
          </bdi>
        </span>
      ))}
      {group.durations.length > 0 && (
        <span>
          <bdi>{group.durations.map((value) => format.format(value)).join(' / ')}</bdi>{' '}
          {content('unitSecond')}
        </span>
      )}
    </span>
  );
}

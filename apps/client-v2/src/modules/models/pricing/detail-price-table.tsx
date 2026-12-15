import type { ReactNode } from 'react';
import { Table } from '../../../components/ui/table';
import { cn } from '../../../lib/cn';
import { formatQuoteCredits, formatQuoteUsd } from '../../../lib/credits';
import { useTranslations } from '../../../lib/i18n';

export interface ComparisonColumns {
  market: boolean;
  discount: boolean;
}

export function DetailPriceTable({
  labels,
  columns,
  children,
}: {
  columns: ComparisonColumns;
  labels: { price: string; market: string };
  children: ReactNode;
}) {
  const content = useTranslations('cmsModel');
  const catalog = useTranslations('catalog');
  return (
    <Table
      tabIndex={0}
      containerClassName="focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-ring"
      className={cn(
        'min-w-[22rem] whitespace-normal text-xs text-foreground [&_td]:border-divider [&_td]:px-2.5 [&_td]:py-2 [&_td]:text-center [&_th]:border-divider [&_th]:bg-transparent [&_th]:px-2.5 [&_th]:py-2.5 [&_tbody_th]:font-normal [&_tbody:last-of-type_tr:last-child>*]:border-b-0 [&_[data-current-price]]:bg-card/70',
        columns.market
          ? 'max-sm:min-w-[28rem] max-sm:[&_thead_th:nth-child(3)]:w-32 max-sm:[&_th:first-child]:sticky max-sm:[&_th:first-child]:start-0 max-sm:[&_th:first-child]:z-10 max-sm:[&_th:first-child]:w-32 max-sm:[&_th:first-child]:bg-surface-low! max-sm:[&_th:first-child]:wrap-anywhere'
          : 'max-sm:min-w-0',
      )}
    >
      <caption className="sr-only">{content('pricing')}</caption>
      <thead>
        <tr>
          <th scope="col" className="text-start">
            {content('specifications')}
          </th>
          <th scope="col" data-current-price className="text-center font-semibold">
            {labels.price}
          </th>
          {columns.market && (
            <th scope="col" className="text-center">
              {labels.market}
            </th>
          )}
          {columns.discount && (
            <th scope="col" className="text-center">
              {catalog('directory.discount')}
            </th>
          )}
        </tr>
      </thead>
      {children}
    </Table>
  );
}

export function DetailPriceValue({
  amount,
  locale,
  unit,
  usd,
}: {
  amount: string;
  locale: string;
  unit: string;
  usd: boolean;
}) {
  const formatted = usd ? formatQuoteUsd(amount, locale) : formatQuoteCredits(amount, locale);
  return (
    <span
      title={`${formatted} ${unit}`}
      className="inline-flex max-w-full flex-col items-center tabular-nums"
    >
      <span className="inline-flex max-w-full flex-wrap items-baseline justify-center gap-x-1.5">
        <bdi className="font-mono-tabular text-sm leading-5 font-bold break-all [del_&]:line-through">
          {formatted}
        </bdi>{' '}
        <span className="text-xs font-normal text-muted-foreground [del_&]:line-through">
          {unit}
        </span>
      </span>
    </span>
  );
}

export function DetailPriceComparisonCells({
  price,
  discount,
  columns,
  locale,
  unit,
  usd,
}: {
  price?: string;
  columns: ComparisonColumns;
  discount?: number | null;
  locale: string;
  unit: string;
  usd: boolean;
}) {
  const savings = discount ?? 0;
  return (
    <>
      {columns.market && (
        <td className="text-muted-foreground">
          {price === undefined ? (
            '—'
          ) : (
            <del>
              <DetailPriceValue usd={usd} amount={price} locale={locale} unit={unit} />
            </del>
          )}
        </td>
      )}
      {columns.discount && (
        <td>
          {price !== undefined && savings > 0 ? (
            <bdi
              dir="ltr"
              className="font-mono-tabular inline-flex items-center justify-center gap-1 rounded-full bg-savings-surface px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap text-savings-foreground"
            >
              <span aria-hidden="true">↓</span>{' '}
              <span>
                {new Intl.NumberFormat(locale, {
                  style: 'percent',
                  maximumFractionDigits: 1,
                }).format(savings)}
              </span>
            </bdi>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </td>
      )}
    </>
  );
}

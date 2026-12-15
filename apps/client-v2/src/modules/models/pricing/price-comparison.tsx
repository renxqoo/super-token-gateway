import { formatMicroCredits, formatQuoteCredits } from '../../../lib/credits';

export function PriceComparison({
  discount,
  discounted,
  standardPriceMicro,
  benchmarkCredits,
  locale,
  label,
}: {
  discount?: number | null;
  discounted?: boolean;
  standardPriceMicro?: string;
  benchmarkCredits?: string;
  locale: string;
  label: string;
}) {
  if (!discounted) return null;
  let amount;
  if (benchmarkCredits !== undefined) amount = formatQuoteCredits(benchmarkCredits, locale);
  else if (standardPriceMicro !== undefined)
    amount = formatMicroCredits(standardPriceMicro, locale, { trimTrailingZeros: true });
  if (amount === undefined) return null;
  return (
    <span className="my-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono-tabular text-xs">
      <del className="text-text-tertiary" title={label}>
        <span className="sr-only">{label}: </span>
        <bdi>{amount}</bdi>
      </del>
      {typeof discount === 'number' && discount > 0 && (
        <bdi className="rounded-full bg-savings-surface px-2 py-0.5 font-semibold text-savings-foreground">
          −
          {new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(
            discount,
          )}
        </bdi>
      )}
    </span>
  );
}

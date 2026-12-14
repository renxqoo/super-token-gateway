import type { CoreModelPricing } from '../models/home';
import { formatMicroCredits, formatQuoteCredits } from '../../lib/credits';

export interface CompactModelRate {
  amount: string;
  unit:
    | CoreModelPricing['summaries'][number]['unit']
    | NonNullable<Extract<CoreModelPricing['directoryPrice'], { kind: 'details' }>['minimum']>;
  standardAmount: string | null;
  discountPercent: number | null;
}

function computeDiscount(discount: number | null | undefined) {
  if (!discount || discount <= 0) return null;
  if (discount > 1) return null;
  const pct = discount * 100;
  return Math.round(pct * 10) / 10;
}

export function extractCompactRate(
  price: CoreModelPricing | null,
  locale: string,
): CompactModelRate | null {
  if (!price) return null;
  if (price.directoryPrice?.kind === 'details') {
    const { minimum, discount } = price.directoryPrice;
    if (!minimum) return null;
    const discountPercent = computeDiscount(discount);
    return {
      amount: formatQuoteCredits(minimum.priceCredits, locale),
      unit: minimum,
      standardAmount: null,
      discountPercent,
    };
  }
  const [primary] = price.summaries;
  if (!primary) return null;
  const discountPercent = computeDiscount(primary.discount ?? price.directoryPrice?.discount);
  const standardAmount =
    primary.discounted && primary.standardPriceMicro
      ? formatMicroCredits(primary.standardPriceMicro, locale, { trimTrailingZeros: true })
      : null;
  return {
    amount: formatMicroCredits(primary.minimum, locale, { trimTrailingZeros: true }),
    unit: primary.unit,
    standardAmount,
    discountPercent,
  };
}

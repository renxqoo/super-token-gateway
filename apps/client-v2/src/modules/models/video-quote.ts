export type VideoQuoteLabels = Readonly<Record<string, string>>;
export type VideoQuoteUnit = 'second' | 'count' | 'token' | 'credit' | 'task';

export interface VideoQuoteRate {
  unit: VideoQuoteUnit;
  unitLabel?: VideoQuoteLabels;
  unitQuantity: '1' | '1000000';
  priceCredits: string;
}

export interface VideoQuoteBenchmark {
  kind: 'standard' | 'official';
  priceCredits: string;
  discount: number | null;
  strike: boolean;
}

export interface VideoQuoteFee extends VideoQuoteRate {
  key: string;
  label?: VideoQuoteLabels;
  benchmark?: VideoQuoteBenchmark;
}

export interface VideoQuoteCondition {
  key: string;
  label?: VideoQuoteLabels;
  value: string | boolean;
  valueLabel?: VideoQuoteLabels;
}

export interface VideoQuoteMinimum {
  fee: VideoQuoteFee;
  conditions: readonly VideoQuoteCondition[];
}

export interface VideoQuote {
  minimums: readonly VideoQuoteMinimum[];
  rows: readonly {
    conditions: readonly VideoQuoteCondition[];
    fees: readonly VideoQuoteFee[];
  }[];
}

export function showsVideoFeeInDetail(fee: VideoQuoteFee) {
  return fee.unit !== 'second' || fee.key !== 'input_duration';
}

export function lowerPrice(left: string, right: string) {
  const [leftWhole, leftFraction = ''] = left.split('.');
  const [rightWhole, rightFraction = ''] = right.split('.');
  if (leftWhole !== rightWhole) return BigInt(leftWhole) < BigInt(rightWhole);
  const precision = Math.max(leftFraction.length, rightFraction.length);
  return leftFraction.padEnd(precision, '0') < rightFraction.padEnd(precision, '0');
}

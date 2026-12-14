export type TopupAmountError =
  | { kind: 'format' | 'precision' }
  | { kind: 'provider'; message?: string }
  | { kind: 'minimum' | 'maximum' | 'step'; cents: string };

export interface TopupAmountLimits {
  minimum: string | null;
  maximum: string | null;
  step?: string | null;
}

export function getTopupAmountError(
  cents: string | null,
  limits: TopupAmountLimits | null,
): TopupAmountError | null {
  if (cents === null || cents === '0') return { kind: 'format' };
  if (!limits) return null;
  const amount = BigInt(cents);
  if (limits.minimum && amount < BigInt(limits.minimum))
    return { kind: 'minimum', cents: limits.minimum };
  if (limits.maximum && amount > BigInt(limits.maximum))
    return { kind: 'maximum', cents: limits.maximum };
  if (limits.step && amount % BigInt(limits.step) !== 0n)
    return { kind: 'step', cents: limits.step };
  return null;
}

export function canonicalTopupAmount(cents: string | null): string {
  if (cents === null) return '';
  const value = BigInt(cents);
  return `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;
}
export const topupPresetAmounts = ['10', '20', '25', '50', '100', '500'];

export function isPresetTopupAmount(cents: string | null) {
  return topupPresetAmounts.some((preset) => `${preset}00` === cents);
}

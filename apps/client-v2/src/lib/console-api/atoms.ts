export const ATOMS_PER_UNIT = 1_000_000_000_000_000_000n;
const MICRO_PER_USD = 1_000_000n;
const MICRO_PER_CREDIT = 10_000n;
const ATOMS_PER_POINT_MICRO = 100_000_000_000_000n;
const ATOMS_PER_USD_MICRO = 1_000_000_000_000n;

export interface PointAnchorRate {
  points_numerator: string;
  points_denominator: string;
}

export function safeBigInt(value: unknown, fallback = 0n): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  return fallback;
}

export function asText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return String(value);
  }
  return fallback;
}

export function atomsToMicroCredits(
  atoms: string | bigint,
  currency: string,
  anchor?: PointAnchorRate | null,
): string {
  const value = safeBigInt(atoms);
  const unit = currency.toUpperCase();
  if (unit === 'POINTS') {
    return (value / ATOMS_PER_POINT_MICRO).toString();
  }
  if (unit === 'USD') {
    return (value / ATOMS_PER_USD_MICRO).toString();
  }
  if (anchor) {
    const num = safeBigInt(anchor.points_numerator, 100n);
    const den = safeBigInt(anchor.points_denominator, 1n);
    if (den > 0n) {
      return ((value * num) / (den * ATOMS_PER_POINT_MICRO)).toString();
    }
  }
  return (value / ATOMS_PER_USD_MICRO).toString();
}

export function microCreditsToAtoms(
  micro: string | bigint,
  currency: string,
  anchor?: PointAnchorRate | null,
): string {
  const value = safeBigInt(micro);
  const unit = currency.toUpperCase();
  if (unit === 'POINTS') {
    return (value * ATOMS_PER_POINT_MICRO).toString();
  }
  if (unit === 'USD') {
    return (value * ATOMS_PER_USD_MICRO).toString();
  }
  if (anchor) {
    const num = safeBigInt(anchor.points_numerator, 100n);
    const den = safeBigInt(anchor.points_denominator, 1n);
    if (num > 0n) {
      return ((value * den * ATOMS_PER_POINT_MICRO) / num).toString();
    }
  }
  return (value * ATOMS_PER_USD_MICRO).toString();
}

export function atomsToUsdCents(
  atoms: string | bigint,
  currency: string,
  anchor?: PointAnchorRate | null,
): number {
  const micro = safeBigInt(atomsToMicroCredits(atoms, currency, anchor));
  return Number((micro * 100n) / MICRO_PER_USD);
}

export function usdCentsToMicroCredits(cents: number): string {
  return (BigInt(Math.round(cents)) * MICRO_PER_CREDIT).toString();
}

export function decimalStringToAtoms(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d{1,18})?$/.test(trimmed)) return null;
  const [whole, frac = ''] = trimmed.split('.');
  return (BigInt(whole) * ATOMS_PER_UNIT + BigInt(frac.padEnd(18, '0'))).toString();
}

export function atomsToDecimalString(atoms: string | bigint, maxFractionDigits = 6): string {
  const value = safeBigInt(atoms);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / ATOMS_PER_UNIT;
  const frac = (abs % ATOMS_PER_UNIT)
    .toString()
    .padStart(18, '0')
    .slice(0, maxFractionDigits)
    .replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole.toString()}${frac ? `.${frac}` : ''}`;
}

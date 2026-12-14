import { isDecimalInteger } from '../../../lib/credits';

export function creditsToMicro(value: unknown, signed = false): string | null {
  if (
    typeof value !== 'string' ||
    value.length > 100 ||
    !(signed ? /^-?(0|[1-9]\d*)\.\d{4}$/ : /^(0|[1-9]\d*)\.\d{4}$/).test(value)
  )
    return null;
  const negative = value.startsWith('-');
  const [whole, fraction] = (negative ? value.slice(1) : value).split('.');
  const amount = BigInt(whole) * 10000n + BigInt(fraction);
  return ((negative ? -1n : 1n) * amount).toString();
}

export function microToCredits(value: string): string {
  if (!isDecimalInteger(value)) throw new Error('Invalid quota');
  const quota = BigInt(value);
  return `${quota / 10000n}.${(quota % 10000n).toString().padStart(4, '0')}`;
}

export function gatewayInteger(value: unknown): string | null {
  if (isDecimalInteger(value)) return value;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? String(value)
    : null;
}

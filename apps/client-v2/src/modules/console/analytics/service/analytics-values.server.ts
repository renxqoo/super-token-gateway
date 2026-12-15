import 'server-only';
import { creditsToMicro } from '../../service/server';

export function amount(value: Record<string, unknown>): string | null {
  const micro = creditsToMicro(value.quota_credits, true);
  return micro !== null && micro === value.quota && value.quota_per_usd === 1000000 ? micro : null;
}
export function integer(value: unknown): string | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? String(value)
    : null;
}
export function date(value: unknown): string | null {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 253402300799
  )
    return null;
  return new Date(value * 1000).toISOString();
}

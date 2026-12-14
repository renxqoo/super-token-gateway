import type { AuthResult } from '../../auth';
import { isRecord, hasControlCharacters } from '../../../lib/validation';
import type { AnalyticsQuery } from './core-analytics-contract';

export function isTimestamp(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    return false;
  return new Date(`${value.slice(0, 19)}Z`).toISOString().slice(0, 19) === value.slice(0, 19);
}
export function timestampNanoseconds(value: string): bigint {
  const fraction = value.match(/\.(\d+)(?:Z|[+-]\d\d:\d\d)$/)?.[1] ?? '';
  const seconds = value.replace(/\.\d{1,9}(?=Z|[+-])/, '');
  return BigInt(Date.parse(seconds)) * 1000000n + BigInt(fraction.padEnd(9, '0'));
}
export function defaultAnalyticsQuery(now = Date.now()): AnalyticsQuery {
  return {
    from: new Date(now - 7 * 86400000).toISOString(),
    to: new Date(now).toISOString(),
    page: 1,
    size: 20,
  };
}
function validRange(from: unknown, to: unknown): from is string {
  return (
    isTimestamp(from) &&
    isTimestamp(to) &&
    from.endsWith('Z') &&
    to.endsWith('Z') &&
    timestampNanoseconds(to) > timestampNanoseconds(from) &&
    timestampNanoseconds(to) - timestampNanoseconds(from) <= 2678400000000000n
  );
}
function validPage(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maximum;
}
function validModel(value: unknown): value is string | undefined {
  return (
    value === undefined ||
    (typeof value === 'string' &&
      value.length > 0 &&
      new TextEncoder().encode(value).length <= 200 &&
      !hasControlCharacters(value))
  );
}
export function canFilterDashboardModel(model: string) {
  return validModel(model) && model.trim() === model && !model.includes('%');
}
export function validateAnalyticsQuery(input: unknown): AuthResult<AnalyticsQuery> {
  const invalid: AuthResult<never> = { ok: false, error: { kind: 'validation' } };
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => !['from', 'to', 'page', 'size', 'model'].includes(key))
  )
    return invalid;
  if (
    !validRange(input.from, input.to) ||
    typeof input.to !== 'string' ||
    !validPage(input.page, 10000) ||
    !validPage(input.size, 100)
  )
    return invalid;
  if (!validModel(input.model)) return invalid;
  return {
    ok: true,
    data: {
      from: input.from,
      to: input.to,
      page: input.page,
      size: input.size,
      model: input.model,
    },
  };
}
export function analyticsParameters(query: AnalyticsQuery): Record<string, string> {
  const second = 1000000000n;
  const from = timestampNanoseconds(query.from);
  const to = timestampNanoseconds(query.to);
  return {
    start_timestamp: ((from + second - 1n) / second).toString(),
    end_timestamp: ((to + second - 1n) / second - 1n).toString(),
    ...(query.model ? { model_name: query.model } : {}),
    type: '2',
  };
}

export function parseAnalyticsParameters(parameters: URLSearchParams): AnalyticsQuery | null {
  const input: Record<string, unknown> = {};
  for (const [key, value] of parameters) {
    if (!['from', 'to', 'page', 'size', 'model'].includes(key) || key in input) return null;
    if (key === 'page' || key === 'size') {
      if (!/^[1-9][0-9]*$/.test(value)) return null;
      input[key] = Number(value);
    } else input[key] = value;
  }
  const result = validateAnalyticsQuery(input);
  return result.ok ? result.data : null;
}

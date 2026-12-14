export type ReconciliationDatePreset =
  | 'today'
  | 'yesterday'
  | '7d'
  | '30d'
  | 'this_month'
  | 'last_month'
  | 'custom';

export type ReconciliationTimeZone = 'utc' | 'local';

export interface DateRangeSelection {
  from: string;
  to: string;
}

export const MAX_RECONCILIATION_RANGE_MS = 31 * 86400000;
const MIN_GATEWAY_TIMESTAMP_MS = 1000;
const MAX_GATEWAY_TIMESTAMP_MS = 253402300799000;

function pad2(value: number) {
  return String(value).padStart(2, '0');
}

export function formatDateInputValue(iso: string, timeZone: ReconciliationTimeZone): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms);
  if (timeZone === 'utc') {
    return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function dayStartMs(
  parts: { year: number; monthIndex: number; day: number },
  timeZone: ReconciliationTimeZone,
) {
  return timeZone === 'utc'
    ? Date.UTC(parts.year, parts.monthIndex, parts.day, 0, 0, 0, 0)
    : new Date(parts.year, parts.monthIndex, parts.day, 0, 0, 0, 0).getTime();
}

function parseExactCalendarDate(
  raw: string,
): { year: number; monthIndex: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, monthIndex, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== monthIndex ||
    check.getUTCDate() !== day
  )
    return null;
  return { year, monthIndex, day };
}

function clampToMaxRange(fromMs: number, toMs: number): DateRangeSelection {
  const safeTo = Math.max(fromMs + 1000, toMs);
  const safeFrom =
    safeTo - fromMs > MAX_RECONCILIATION_RANGE_MS ? safeTo - MAX_RECONCILIATION_RANGE_MS : fromMs;
  return {
    from: new Date(safeFrom).toISOString(),
    to: new Date(safeTo).toISOString(),
  };
}

export function computePresetRange(
  preset: Exclude<ReconciliationDatePreset, 'custom'>,
  timeZone: ReconciliationTimeZone,
  nowMs = Date.now(),
): DateRangeSelection {
  const now = new Date(nowMs);
  const year = timeZone === 'utc' ? now.getUTCFullYear() : now.getFullYear();
  const monthIndex = timeZone === 'utc' ? now.getUTCMonth() : now.getMonth();
  const day = timeZone === 'utc' ? now.getUTCDate() : now.getDate();

  if (preset === 'today') {
    const start = dayStartMs({ year, monthIndex, day }, timeZone);
    return clampToMaxRange(start, Math.max(start + 1000, nowMs));
  }
  if (preset === 'yesterday') {
    const start = dayStartMs({ year, monthIndex, day: day - 1 }, timeZone);
    const end = dayStartMs({ year, monthIndex, day }, timeZone);
    return clampToMaxRange(start, end);
  }
  if (preset === '7d') return clampToMaxRange(nowMs - 7 * 86400000, nowMs);
  if (preset === '30d') return clampToMaxRange(nowMs - 30 * 86400000, nowMs);
  if (preset === 'this_month') {
    const start = dayStartMs({ year, monthIndex, day: 1 }, timeZone);
    return clampToMaxRange(start, Math.max(start + 1000, nowMs));
  }
  const start = dayStartMs({ year, monthIndex: monthIndex - 1, day: 1 }, timeZone);
  const end = dayStartMs({ year, monthIndex, day: 1 }, timeZone);
  return clampToMaxRange(start, end);
}

export function resolveCustomDateRange(
  startDate: string,
  endDate: string,
  timeZone: ReconciliationTimeZone,
): DateRangeSelection | null {
  const start = parseExactCalendarDate(startDate);
  const end = parseExactCalendarDate(endDate);
  if (!start || !end) return null;
  const fromMs = dayStartMs(start, timeZone);
  const toMs = dayStartMs({ ...end, day: end.day + 1 }, timeZone);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return null;
  if (fromMs < MIN_GATEWAY_TIMESTAMP_MS || toMs > MAX_GATEWAY_TIMESTAMP_MS) return null;
  if (toMs - fromMs > MAX_RECONCILIATION_RANGE_MS) return null;
  return {
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
  };
}

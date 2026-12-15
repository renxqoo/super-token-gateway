import { expect, test } from 'vitest';
import {
  computePresetRange,
  formatDateInputValue,
  MAX_RECONCILIATION_RANGE_MS,
  resolveCustomDateRange,
} from '../date-range';

const fixedNow = Date.parse('2026-11-23T13:45:00.000Z');

test('computes UTC preset reconciliation windows within the 31-day gateway limit', () => {
  expect(computePresetRange('today', 'utc', fixedNow)).toEqual({
    from: '2026-11-23T00:00:00.000Z',
    to: '2026-11-23T13:45:00.000Z',
  });
  expect(computePresetRange('yesterday', 'utc', fixedNow)).toEqual({
    from: '2026-11-22T00:00:00.000Z',
    to: '2026-11-23T00:00:00.000Z',
  });
  expect(computePresetRange('7d', 'utc', fixedNow)).toEqual({
    from: '2026-11-16T13:45:00.000Z',
    to: '2026-11-23T13:45:00.000Z',
  });
  expect(computePresetRange('this_month', 'utc', fixedNow)).toEqual({
    from: '2026-11-01T00:00:00.000Z',
    to: '2026-11-23T13:45:00.000Z',
  });
  expect(computePresetRange('last_month', 'utc', fixedNow)).toEqual({
    from: '2026-10-01T00:00:00.000Z',
    to: '2026-11-01T00:00:00.000Z',
  });
  const thirty = computePresetRange('30d', 'utc', fixedNow);
  expect(Date.parse(thirty.to) - Date.parse(thirty.from)).toBeLessThanOrEqual(
    MAX_RECONCILIATION_RANGE_MS,
  );
});

test('validates custom UTC date ranges and rejects inverted, oversized, or non-existent calendar dates', () => {
  expect(resolveCustomDateRange('2026-11-01', '2026-11-23', 'utc')).toEqual({
    from: '2026-11-01T00:00:00.000Z',
    to: '2026-11-24T00:00:00.000Z',
  });
  expect(resolveCustomDateRange('2026-02-30', '2026-03-01', 'utc')).toBeNull();
  expect(resolveCustomDateRange('2026-11-23', '2026-11-01', 'utc')).toBeNull();
  expect(resolveCustomDateRange('2026-10-01', '2026-11-05', 'utc')).toBeNull();
  expect(resolveCustomDateRange('bad', '2026-11-05', 'utc')).toBeNull();
});

test.each([
  ['1969-12-01', '1969-12-02'],
  ['9999-12-30', '9999-12-31'],
])('rejects %s to %s instead of querying a different or unsupported time window', (start, end) => {
  expect(resolveCustomDateRange(start, end, 'utc')).toBeNull();
});

test('formats ISO timestamps into date input values for UTC and local modes', () => {
  expect(formatDateInputValue('2026-11-23T05:00:00.000Z', 'utc')).toBe('2026-11-23');
  expect(formatDateInputValue('not-a-date', 'utc')).toBe('');
});

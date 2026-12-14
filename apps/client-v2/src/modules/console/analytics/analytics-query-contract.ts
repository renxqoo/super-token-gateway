import { isDecimalInteger } from '../../../lib/credits';
import { hasControlCharacters, isRecord } from '../../../lib/validation';
import { parseQueryFailure } from '../../../lib/query';
import type {
  AnalyticsQuery,
  CoreAnalyticsData,
  RequestRecord,
  UsageTrend,
} from './core-analytics-contract';
import { isTimestamp, validateAnalyticsQuery } from './core-analytics-query';

export function sameAnalyticsQuery(left: AnalyticsQuery, right: AnalyticsQuery) {
  return (
    left.from === right.from &&
    left.to === right.to &&
    left.page === right.page &&
    left.size === right.size &&
    left.model === right.model
  );
}

function nullableInteger(value: unknown, signed = false): value is string | null {
  return value === null || isDecimalInteger(value, signed);
}

function nullableDate(value: unknown): value is string | null {
  return value === null || isTimestamp(value);
}

function requestId(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 64 &&
      value.trim() === value &&
      !hasControlCharacters(value))
  );
}

function duration(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

function trendRange(value: unknown): UsageTrend['range'] {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    !isTimestamp(value.from) ||
    !isTimestamp(value.to) ||
    Date.parse(value.from) >= Date.parse(value.to)
  )
    throw new Error('Invalid trend range');
  return { from: value.from, to: value.to };
}

function isRecordId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    value !== '0' &&
    value.trim() === value &&
    !hasControlCharacters(value)
  );
}

function parseRequest(value: unknown): RequestRecord {
  if (
    !isRecord(value) ||
    !isRecordId(value.id) ||
    !requestId(value.requestId) ||
    !(value.model === null || typeof value.model === 'string') ||
    !nullableInteger(value.chargeMicro, true) ||
    !nullableInteger(value.inputTokens) ||
    !nullableInteger(value.outputTokens) ||
    !nullableDate(value.createdAt) ||
    !duration(value.durationMs)
  )
    throw new Error('Invalid request');
  return {
    id: value.id,
    requestId: value.requestId,
    model: value.model,
    chargeMicro: value.chargeMicro,
    inputTokens: value.inputTokens,
    outputTokens: value.outputTokens,
    durationMs: value.durationMs,
    createdAt: value.createdAt,
  };
}

function parseTrendModels(value: unknown): UsageTrend['models'] {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 1000) throw new Error('Invalid trend models');
  const seen = new Set<string>();
  return value.map((entry: unknown) => {
    if (
      !isRecord(entry) ||
      typeof entry.model !== 'string' ||
      entry.model.length === 0 ||
      seen.has(entry.model) ||
      !isDecimalInteger(entry.requests) ||
      !isDecimalInteger(entry.tokens) ||
      !isDecimalInteger(entry.chargeMicro, true)
    )
      throw new Error('Invalid trend model');
    seen.add(entry.model);
    return {
      model: entry.model,
      requests: entry.requests,
      tokens: entry.tokens,
      chargeMicro: entry.chargeMicro,
    };
  });
}

function parseTrendSeries(rows: unknown[]) {
  const series: UsageTrend['series'] = rows.map((bucket: unknown) => {
    if (
      !isRecord(bucket) ||
      !isTimestamp(bucket.start) ||
      !isDecimalInteger(bucket.tokens) ||
      (bucket.requests !== undefined && !isDecimalInteger(bucket.requests)) ||
      (bucket.chargeMicro !== undefined && !isDecimalInteger(bucket.chargeMicro, true))
    )
      throw new Error('Invalid bucket');
    return {
      start: bucket.start,
      tokens: bucket.tokens,
      ...(bucket.requests !== undefined ? { requests: bucket.requests } : {}),
      ...(bucket.chargeMicro !== undefined ? { chargeMicro: bucket.chargeMicro } : {}),
    };
  });
  if (
    series.some(
      (bucket, index) =>
        index > 0 && Date.parse(bucket.start) <= Date.parse(series[index - 1].start),
    )
  )
    throw new Error('Invalid bucket order');
  return series;
}

function parseTrendTotals(totals: unknown): UsageTrend['totals'] {
  if (totals === null || totals === undefined) return totals;
  if (
    !isRecord(totals) ||
    !isDecimalInteger(totals.requests) ||
    !isDecimalInteger(totals.chargeMicro, true)
  )
    throw new Error('Invalid trend totals');
  return { requests: totals.requests, chargeMicro: totals.chargeMicro };
}

function parseTrend(value: unknown): CoreAnalyticsData['trend'] {
  if (!isRecord(value)) throw new Error('Invalid trend');
  if (value.ok === false) {
    const error = parseQueryFailure(value.error);
    if (!error) throw new Error('Invalid trend failure');
    return { ok: false, error };
  }
  if (value.ok !== true || !isRecord(value.data)) throw new Error('Invalid trend');
  const { data } = value;
  const range = trendRange(data.range);
  if (!nullableInteger(data.tokens) || !Array.isArray(data.series) || data.series.length > 32)
    throw new Error('Invalid trend data');
  const series = parseTrendSeries(data.series);
  const models = parseTrendModels(data.models);
  const totals = parseTrendTotals(data.totals);
  return {
    ok: true,
    data: {
      range,
      tokens: data.tokens,
      series,
      ...(totals !== undefined ? { totals } : {}),
      ...(models !== undefined ? { models } : {}),
    },
  };
}

export function parseAnalyticsPage(value: unknown, size: number) {
  if (
    !isRecord(value) ||
    !isDecimalInteger(value.total) ||
    !Array.isArray(value.items) ||
    value.items.length > size ||
    BigInt(value.total) < BigInt(value.items.length)
  )
    throw new Error('Invalid analytics page');
  const items = value.items.map(parseRequest);
  if (new Set(items.map((item) => item.id)).size !== items.length)
    throw new Error('Duplicate request');
  return { items, total: value.total };
}

export function parseAnalyticsData(value: unknown, input: AnalyticsQuery): CoreAnalyticsData {
  if (!isRecord(value)) throw new Error('Invalid analytics');
  const query = validateAnalyticsQuery(value.query);
  const page = parseAnalyticsPage(value, input.size);
  if (!query.ok || !sameAnalyticsQuery(query.data, input))
    throw new Error('Invalid analytics query');
  const trend = parseTrend(value.trend);
  if (value.totals === null) {
    const recordsError = parseQueryFailure(value.recordsError);
    if (!recordsError || !trend.ok || page.total !== '0')
      throw new Error('Invalid analytics records error');
    return { query: query.data, ...page, totals: null, trend, recordsError };
  }
  if (
    !isRecord(value.totals) ||
    value.totals.requests !== page.total ||
    !isDecimalInteger(value.totals.chargeMicro, true)
  )
    throw new Error('Invalid analytics data');
  return {
    query: query.data,
    totals: { requests: value.totals.requests, chargeMicro: value.totals.chargeMicro },
    trend,
    ...page,
  };
}

import type { UsageBucket, UsageTrend } from './core-analytics-contract';

export interface ChartPoint {
  date: string;
  end: string | null;
  tokens: number;
  spend: number | null;
  original?: UsageBucket;
}

export function buildTrendData(series: UsageBucket[], range: UsageTrend['range']) {
  const day = 86400000;
  const rangeStart = range ? Date.parse(range.from) : -Infinity;
  const rangeEnd = range ? Date.parse(range.to) : Infinity;
  const data: ChartPoint[] = [];
  let nextDay = Math.floor(rangeStart / day) * day;

  function appendEmptyDays(until: number) {
    if (until - nextDay > 31 * day) return;
    for (; nextDay < until; nextDay += day) {
      data.push({
        date: new Date(Math.max(nextDay, rangeStart)).toISOString(),
        end: new Date(Math.min(nextDay + day, rangeEnd)).toISOString(),
        tokens: 0,
        spend: 0,
      });
    }
  }

  for (const point of series) {
    const start = Date.parse(point.start);
    appendEmptyDays(start);
    data.push({
      date: range && start < rangeStart ? range.from : point.start,
      end: Number.isFinite(start) ? new Date(Math.min(start + day, rangeEnd)).toISOString() : null,
      tokens: Number(point.tokens),
      spend: point.chargeMicro === undefined ? null : Number(BigInt(point.chargeMicro)) / 10000,
      original: point,
    });
    nextDay = start + day;
  }
  appendEmptyDays(rangeEnd);
  return data;
}

export function isDateLabel(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

import 'server-only';
import { asText, atomsToMicroCredits, safeBigInt } from '../../../../lib/console-api/atoms';
import { readConsoleAccountContext, type ConsoleRequest } from '../../service/server';
import type { AuthResult } from '../../../auth';
import { isRecord } from '../../../../lib/validation';
import type { AnalyticsQuery, UsageModelSummary, UsageTrend } from '../core-analytics-contract';

function sumTokens(row: Record<string, unknown>): bigint {
  return (
    safeBigInt(row.input_tokens) +
    safeBigInt(row.output_tokens) +
    safeBigInt(row.cached_input_tokens) +
    safeBigInt(row.cache_write_tokens) +
    safeBigInt(row.reasoning_tokens)
  );
}

function readBucketTime(row: Record<string, unknown>): string | null {
  const raw = row.bucket ?? row.bucket_day ?? row.bucket_hour ?? row.bucket_start;
  if (typeof raw !== 'string' || !raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function extractItems(raw: unknown): unknown[] {
  return isRecord(raw) && Array.isArray(raw.items) ? raw.items : [];
}

function mapSeriesRows(rows: unknown[], currency: string): UsageTrend['series'] {
  const series: UsageTrend['series'] = [];
  for (const raw of rows) {
    if (!isRecord(raw)) continue;
    const start = readBucketTime(raw);
    if (!start) continue;
    series.push({
      start,
      requests: safeBigInt(raw.request_count).toString(),
      tokens: sumTokens(raw).toString(),
      chargeMicro: atomsToMicroCredits(asText(raw.customer_atoms, '0'), currency),
    });
  }
  return series;
}

function compareChargeDesc(a: UsageModelSummary, b: UsageModelSummary): number {
  const diff = BigInt(b.chargeMicro) - BigInt(a.chargeMicro);
  if (diff > 0n) return 1;
  return diff < 0n ? -1 : 0;
}

function mapModelRows(
  rows: unknown[],
  currency: string,
  modelFilter?: string,
): UsageModelSummary[] {
  const models: UsageModelSummary[] = [];
  for (const raw of rows) {
    if (!isRecord(raw) || typeof raw.model !== 'string' || !raw.model) continue;
    if (modelFilter && raw.model !== modelFilter) continue;
    models.push({
      model: raw.model,
      requests: safeBigInt(raw.request_count).toString(),
      tokens: sumTokens(raw).toString(),
      chargeMicro: atomsToMicroCredits(asText(raw.customer_atoms, '0'), currency),
    });
  }
  return models.toSorted(compareChargeDesc);
}

export async function loadUsageTrend(
  request: ConsoleRequest,
  query: AnalyticsQuery,
): Promise<AuthResult<UsageTrend>> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const { personalBillingAccountId: baId, currency } = ctx.data;
  const rangeParams: Record<string, string> = {
    from: query.from,
    to: query.to,
    ...(query.model ? { model: query.model } : {}),
  };
  const [summaryRes, seriesRes, byModelRes] = await Promise.all([
    request({ path: `/api/v1/billing-accounts/${baId}/usage/summary`, query: rangeParams }),
    request({
      path: `/api/v1/billing-accounts/${baId}/usage/timeseries`,
      query: { ...rangeParams, granularity: 'day' },
    }),
    request({ path: `/api/v1/billing-accounts/${baId}/usage/by-model`, query: rangeParams }),
  ]);
  if (!summaryRes.ok) return summaryRes;
  if (!seriesRes.ok) return seriesRes;
  if (!byModelRes.ok) return byModelRes;
  const series = mapSeriesRows(extractItems(seriesRes.data), currency);
  const models = mapModelRows(extractItems(byModelRes.data), currency, query.model);
  const summaryObj = isRecord(summaryRes.data) ? summaryRes.data : {};
  const totalRequests = safeBigInt(summaryObj.request_count);
  const totalTokens = sumTokens(summaryObj);
  const totalChargeMicro = atomsToMicroCredits(asText(summaryObj.customer_atoms, '0'), currency);
  const hasUsage = totalRequests > 0n || series.length > 0;
  return {
    ok: true,
    data: {
      range: { from: query.from, to: query.to },
      totals: hasUsage
        ? { requests: totalRequests.toString(), chargeMicro: totalChargeMicro }
        : null,
      tokens: hasUsage ? totalTokens.toString() : null,
      series,
      models,
    },
  };
}

import 'server-only';
import { asText, atomsToMicroCredits, safeBigInt } from '../../../../lib/console-api/atoms';
import type { AuthResult } from '../../../auth';
import {
  readConsoleAccountContext,
  selectConsoleReadRejection,
  type ConsoleRequest,
} from '../../service/server';
import { isRecord } from '../../../../lib/validation';
import type { CoreAnalyticsData, RequestRecord, AnalyticsQuery } from '../core-analytics-contract';
import { loadUsageTrend } from './read-usage-trend.server';
import { validateAnalyticsQuery } from '../core-analytics-query';

function readRecordId(value: Record<string, unknown>): string | null {
  if (typeof value.id === 'string' && value.id) return value.id;
  return typeof value.request_id === 'string' && value.request_id ? value.request_id : null;
}

function readIsoDate(raw: unknown): string | null {
  return typeof raw === 'string' && Number.isFinite(Date.parse(raw))
    ? new Date(raw).toISOString()
    : null;
}

function readDurationMs(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
}

function readChargeAtoms(value: Record<string, unknown>): string {
  const direct = value.customer_atoms ?? value.net_customer_atoms;
  if (direct != null) return asText(direct, '0');
  if (isRecord(value.billing_explanation)) {
    const nested = value.billing_explanation.net_atoms ?? value.billing_explanation.charged_atoms;
    if (nested != null) return asText(nested, '0');
  }
  return '0';
}

function readRequestRecord(value: unknown, currency: string): RequestRecord | null {
  if (!isRecord(value)) return null;
  const id = readRecordId(value);
  const createdAt = readIsoDate(value.started_at ?? value.created_at ?? value.createdAt);
  if (!id || !createdAt) return null;
  const chargeAtoms = readChargeAtoms(value);
  return {
    id,
    model: typeof value.model === 'string' ? value.model : null,
    requestId: typeof value.request_id === 'string' && value.request_id ? value.request_id : id,
    chargeMicro: atomsToMicroCredits(chargeAtoms, currency),
    inputTokens: value.input_tokens != null ? safeBigInt(value.input_tokens).toString() : null,
    outputTokens: value.output_tokens != null ? safeBigInt(value.output_tokens).toString() : null,
    durationMs: readDurationMs(value.latency_ms ?? value.duration_ms),
    createdAt,
  };
}

function extractRawItems(data: Record<string, unknown>): unknown[] {
  if (Array.isArray(data.items)) return data.items;
  return Array.isArray(data.data) ? data.data : [];
}

async function loadPage(
  request: ConsoleRequest,
  query: AnalyticsQuery,
): Promise<AuthResult<Pick<CoreAnalyticsData, 'total' | 'items'>>> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const offset = (query.page - 1) * query.size;
  const params: Record<string, string> = {
    from: query.from,
    to: query.to,
    limit: String(query.size),
    offset: String(offset),
    ...(query.model ? { model: query.model } : {}),
  };
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/request-logs`,
    query: params,
  });
  if (!res.ok) return res;
  if (!isRecord(res.data)) return { ok: false, error: { kind: 'invalid-response' } };
  const items = extractRawItems(res.data)
    .map((row) => readRequestRecord(row, ctx.data.currency))
    .filter((row): row is RequestRecord => row !== null);
  const total =
    res.data.total != null ? safeBigInt(res.data.total).toString() : String(items.length);
  return { ok: true, data: { total, items } };
}

function buildAnalyticsTotals(
  trend: AuthResult<
    Awaited<ReturnType<typeof loadUsageTrend>> extends AuthResult<infer T> ? T : never
  >,
  logs: Pick<CoreAnalyticsData, 'total' | 'items'>,
) {
  const trendTotals = trend.ok ? trend.data.totals : null;
  const fallbackCharge = logs.items.reduce((sum, item) => sum + safeBigInt(item.chargeMicro), 0n);
  const total =
    trendTotals && BigInt(trendTotals.requests) >= BigInt(logs.total)
      ? trendTotals.requests
      : logs.total;
  const chargeMicro = trendTotals ? trendTotals.chargeMicro : fallbackCharge.toString();
  return { total, totals: { requests: total, chargeMicro } };
}

export function createAnalyticsService(request: ConsoleRequest) {
  return {
    loadPage: (query: AnalyticsQuery) => loadPage(request, query),
    async load(input: unknown): Promise<AuthResult<CoreAnalyticsData>> {
      const validated = validateAnalyticsQuery(input);
      if (!validated.ok) return validated;
      const query = validated.data;
      const [trend, logs] = await Promise.all([
        loadUsageTrend(request, query),
        loadPage(request, query),
      ]);
      const rejection = selectConsoleReadRejection([logs], [trend]);
      if (rejection) return rejection;
      if (!logs.ok) {
        if (!trend.ok || logs.error.kind === 'forbidden') return logs;
        return {
          ok: true,
          data: { query, trend, recordsError: logs.error, totals: null, items: [], total: '0' },
        };
      }
      if (
        !trend.ok &&
        ['unauthenticated', 'session-changed', 'forbidden'].includes(trend.error.kind)
      ) {
        return trend;
      }
      const { total, totals } = buildAnalyticsTotals(trend, logs.data);
      return { ok: true, data: { query, totals, trend, items: logs.data.items, total } };
    },
  };
}

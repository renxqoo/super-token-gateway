import 'server-only';
import { asText, atomsToMicroCredits, safeBigInt } from '../../../lib/console-api/atoms';
import type { ConsoleOrgSummary, ConsoleRequest } from '../service/server';
import type { AuthResult } from '../../auth';
import { isRecord } from '../../../lib/validation';
import { teamMemberRequestsPageSize, type TeamData, type TeamReadInput } from './team-contract';
import { mapTeamStatus, readTeamRows, toTeamIso } from './team-reads-mappers.server';

export interface EnterpriseAnalyticsContext {
  input: TeamReadInput;
  teamId: string;
  billingAccountId: string;
  currency: string;
  org: ConsoleOrgSummary;
  userId: string;
}

function rangeBounds(input: TeamReadInput) {
  const startSec = input.start ?? String(Math.floor(Date.now() / 1000) - 86400 * 7);
  const endSec = input.end ?? String(Math.floor(Date.now() / 1000));
  return {
    startSec,
    endSec,
    fromIso: new Date(Number(startSec) * 1000).toISOString(),
    toIsoStr: new Date(Number(endSec) * 1000).toISOString(),
  };
}

export async function readEnterpriseMemberRequests(
  request: ConsoleRequest,
  ctx: EnterpriseAnalyticsContext,
): Promise<AuthResult<TeamData<'memberRequests'>>> {
  const { startSec, endSec, fromIso, toIsoStr } = rangeBounds(ctx.input);
  const page = ctx.input.page ?? 1;
  const pageSize = ctx.input.size ?? teamMemberRequestsPageSize;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.billingAccountId}/request-logs`,
    query: {
      from: fromIso,
      to: toIsoStr,
      limit: String(pageSize),
      offset: String((page - 1) * pageSize),
    },
  });
  if (!res.ok) return res;
  const rows = readTeamRows(res.data);
  const memberId = ctx.org.member_id ?? ctx.userId;
  return {
    ok: true,
    data: {
      team_id: ctx.teamId,
      member_id: memberId,
      quota_per_usd: '1000000',
      page,
      page_size: pageSize,
      has_more: rows.length === pageSize,
      start_timestamp: startSec,
      end_timestamp: endSec,
      timestamp_basis: 'request_created_at',
      items: rows.map((r) => ({
        request_id: asText(r.request_id ?? r.id),
        team_id: ctx.teamId,
        member_id: asText(r.member_id, memberId),
        key_id: typeof r.api_key_id === 'string' ? r.api_key_id : null,
        model: typeof r.model === 'string' ? r.model : null,
        state: r.outcome === 'FAILED' ? 'rejected' : 'settled',
        reserved_quota: '0',
        charged_quota: atomsToMicroCredits(asText(r.customer_atoms, '0'), ctx.currency),
        input_tokens: r.input_tokens != null ? safeBigInt(r.input_tokens).toString() : null,
        output_tokens: r.output_tokens != null ? safeBigInt(r.output_tokens).toString() : null,
        created_at: toTeamIso(r.created_at),
        dispatched_at: null,
        finalized_at: toTeamIso(r.created_at),
        quota_per_usd: '1000000',
      })),
    },
  };
}

function mapTrendSeries(
  rows: Array<Record<string, unknown>>,
  opts: { startSec: string; step: number; currency: string },
) {
  return rows.map((row) => {
    const ts = Date.parse(asText(row.bucket ?? row.bucket_day ?? row.bucket_hour));
    const bucketSec = Number.isFinite(ts) ? Math.floor(ts / 1000) : Number(opts.startSec);
    return {
      start_timestamp: String(bucketSec),
      end_timestamp: String(bucketSec + opts.step),
      record_count: safeBigInt(row.request_count).toString(),
      charged_quota: atomsToMicroCredits(asText(row.customer_atoms, '0'), opts.currency),
      input_tokens: safeBigInt(row.input_tokens).toString(),
      output_tokens: safeBigInt(row.output_tokens).toString(),
    };
  });
}

function mapUsageTotals(sumObj: Record<string, unknown>, currency: string) {
  return {
    record_count: safeBigInt(sumObj.request_count).toString(),
    charged_quota: atomsToMicroCredits(asText(sumObj.customer_atoms, '0'), currency),
    input_tokens: safeBigInt(sumObj.input_tokens).toString(),
    output_tokens: safeBigInt(sumObj.output_tokens).toString(),
  };
}

export async function readEnterpriseUsageTrend(
  request: ConsoleRequest,
  ctx: EnterpriseAnalyticsContext,
): Promise<AuthResult<TeamData<'usageTrend'>>> {
  const { startSec, endSec, fromIso, toIsoStr } = rangeBounds(ctx.input);
  const rangeParams: Record<string, string> = {
    from: fromIso,
    to: toIsoStr,
    ...(ctx.input.model ? { model: ctx.input.model } : {}),
  };
  const granularity =
    Math.max(1, (Number(endSec) - Number(startSec)) / 3600) <= 48 ? 'hour' : 'day';
  const [sumRes, tsRes] = await Promise.all([
    request({
      path: `/api/v1/billing-accounts/${ctx.billingAccountId}/usage/summary`,
      query: rangeParams,
    }),
    request({
      path: `/api/v1/billing-accounts/${ctx.billingAccountId}/usage/timeseries`,
      query: { ...rangeParams, granularity },
    }),
  ]);
  if (!sumRes.ok) return sumRes;
  if (!tsRes.ok) return tsRes;
  const sumObj = isRecord(sumRes.data) ? sumRes.data : {};
  const step = granularity === 'hour' ? 3600 : 86400;
  return {
    ok: true,
    data: {
      team_id: ctx.teamId,
      start_timestamp: startSec,
      end_timestamp: endSec,
      granularity,
      summary: mapUsageTotals(sumObj, ctx.currency),
      series: mapTrendSeries(readTeamRows(tsRes.data), { startSec, step, currency: ctx.currency }),
    },
  };
}

function mapUsageRows(rows: Array<Record<string, unknown>>, currency: string) {
  return rows
    .filter((r) => typeof r.model === 'string' && r.model)
    .map((r) => ({
      model: asText(r.model),
      record_count: safeBigInt(r.request_count).toString(),
      charged_quota: atomsToMicroCredits(asText(r.customer_atoms, '0'), currency),
      input_tokens: safeBigInt(r.input_tokens).toString(),
      output_tokens: safeBigInt(r.output_tokens).toString(),
    }));
}

function mapMemberUsageRows(rows: Array<Record<string, unknown>>, currency: string) {
  return rows
    .filter((r) => typeof r.member_id === 'string' && r.member_id)
    .map((r) => ({
      member_id: asText(r.member_id),
      display_name: typeof r.display_name === 'string' ? r.display_name : null,
      record_count: safeBigInt(r.request_count).toString(),
      charged_quota: atomsToMicroCredits(asText(r.customer_atoms, '0'), currency),
      input_tokens: safeBigInt(r.input_tokens).toString(),
      output_tokens: safeBigInt(r.output_tokens).toString(),
    }));
}

export async function readEnterpriseUsageSummary(
  request: ConsoleRequest,
  ctx: EnterpriseAnalyticsContext,
): Promise<AuthResult<TeamData<'usage'>>> {
  const { startSec, endSec, fromIso, toIsoStr } = rangeBounds(ctx.input);
  const rangeParams: Record<string, string> = {
    from: fromIso,
    to: toIsoStr,
    ...(ctx.input.model ? { model: ctx.input.model } : {}),
  };
  const ba: `/api/v1/${string}` = `/api/v1/billing-accounts/${ctx.billingAccountId}/usage`;
  const [sumRes, byModelRes, byMemberRes] = await Promise.all([
    request({ path: `${ba}/summary`, query: rangeParams }),
    request({ path: `${ba}/by-model`, query: rangeParams }),
    request({ path: `${ba}/by-member`, query: rangeParams }).catch(() => ({
      ok: true as const,
      data: { items: [] },
    })),
  ]);
  if (!sumRes.ok) return sumRes;
  if (!byModelRes.ok) return byModelRes;
  const sumObj = isRecord(sumRes.data) ? sumRes.data : {};
  const byModel = mapUsageRows(readTeamRows(byModelRes.data), ctx.currency);
  const byMember = mapMemberUsageRows(
    byMemberRes.ok ? readTeamRows(byMemberRes.data) : [],
    ctx.currency,
  );
  return {
    ok: true,
    data: {
      team_id: ctx.teamId,
      team_status: mapTeamStatus(ctx.org.status),
      team_version: '1',
      start_timestamp: startSec,
      end_timestamp: endSec,
      quota_per_usd: '1000000',
      source: {
        name: 'enterprise_settlement_receipts',
        ledger: true,
        refunds_included: false,
        completeness: 'successful_dispatch_results_only',
      },
      has_records: safeBigInt(sumObj.request_count) > 0n || byModel.length > 0,
      time_series: true,
      summary: mapUsageTotals(sumObj, ctx.currency),
      by_model: byModel,
      by_member: byMember,
    },
  };
}

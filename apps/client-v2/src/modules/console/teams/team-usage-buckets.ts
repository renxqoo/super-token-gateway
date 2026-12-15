import { isRecord } from '../../../lib/validation';
import type { TeamData } from './team-contract';

export type TeamUsageMetrics = TeamData<'usage'>['summary'];
export type TeamUsageWithRecording = TeamUsageMetrics & {
  recording?: { charge: boolean; input: boolean; output: boolean };
};
export type TeamUsageMetric = 'spend' | 'tokens' | 'records';
export interface TeamQuotaSegment {
  key: string;
  micro: string;
  basisPoints: number;
}

const DAY_SECONDS = 86400;
export function localDayStart(unixSeconds: number, offset = 0) {
  const date = new Date(unixSeconds * 1000);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime() / 1000;
}

export function isTeamUsageMetrics(value: unknown): value is TeamUsageMetrics {
  return (
    isRecord(value) &&
    typeof value.record_count === 'string' &&
    typeof value.charged_quota === 'string' &&
    typeof value.input_tokens === 'string' &&
    typeof value.output_tokens === 'string'
  );
}

export function totalTokensOf(row: TeamUsageMetrics) {
  return BigInt(row.input_tokens) + BigInt(row.output_tokens);
}

export function formatRecordedTokenUsage(row: TeamUsageWithRecording, count: Intl.NumberFormat) {
  const { recording } = row;
  return {
    total:
      !recording || (recording.input && recording.output) ? count.format(totalTokensOf(row)) : '-',
    input: recording?.input === false ? '-' : count.format(BigInt(row.input_tokens)),
    output: recording?.output === false ? '-' : count.format(BigInt(row.output_tokens)),
  };
}

export function compareUsageRows(a: TeamUsageMetrics, b: TeamUsageMetrics) {
  const diff = BigInt(b.charged_quota) - BigInt(a.charged_quota);
  if (diff !== 0n) return diff > 0n ? 1 : -1;
  const totalDiff = totalTokensOf(b) - totalTokensOf(a);
  if (totalDiff !== 0n) return totalDiff > 0n ? 1 : -1;
  return 0;
}

export function usageMetricOf(row: TeamUsageMetrics, metric: TeamUsageMetric) {
  if (metric === 'records') return BigInt(row.record_count);
  return metric === 'tokens' ? totalTokensOf(row) : BigInt(row.charged_quota);
}

export function shareBasisPoints(
  part: TeamUsageMetrics,
  total: TeamUsageMetrics,
  metric: TeamUsageMetric = 'spend',
) {
  const denominator = usageMetricOf(total, metric);
  return denominator > 0n ? Number((usageMetricOf(part, metric) * 10000n) / denominator) : 0;
}

export function tokenShareBasisPoints(part: string, total: bigint) {
  if (total <= 0n) return 0;
  return Number((BigInt(part) * 10000n) / total);
}

export function rangeToUsageTimestamps(range: { from: string; to: string }) {
  const parsedStart = Math.floor(Date.parse(range.from) / 1000);
  const parsedEnd = Math.floor(Date.parse(range.to) / 1000);
  const endNum =
    Number.isFinite(parsedEnd) && parsedEnd > 1 ? parsedEnd : Math.floor(Date.now() / 1000);
  const maxStart = Math.max(1, endNum - 31 * DAY_SECONDS);
  const startNum = Number.isFinite(parsedStart)
    ? Math.max(maxStart, Math.min(endNum - 1, parsedStart))
    : Math.max(1, endNum - 7 * DAY_SECONDS);
  return { start: String(startNum), end: String(endNum) };
}

export function quotaDistribution(parts: readonly { key: string; micro: string | null }[]): {
  total: bigint;
  segments: TeamQuotaSegment[];
} {
  const normalized = parts.map((item) => ({
    key: item.key,
    micro: item.micro ?? '0',
    value: BigInt(item.micro ?? '0'),
  }));
  const total = normalized.reduce((sum, item) => sum + item.value, 0n);
  return {
    total,
    segments: normalized.map((item) => ({
      key: item.key,
      micro: item.micro,
      basisPoints: total > 0n ? Number((item.value * 10000n) / total) : 0,
    })),
  };
}

export function shortMemberLabel(memberId: string) {
  return memberId.length > 10 ? `${memberId.slice(0, 8)}…` : memberId;
}

import type { AuthError, AuthResult } from '../../auth';

export interface AnalyticsQuery {
  from: string;
  to: string;
  page: number;
  size: number;
  model?: string;
}
export interface RequestRecord {
  id: string;
  requestId: string | null;
  model: string | null;
  chargeMicro: string | null;
  inputTokens: string | null;
  outputTokens: string | null;
  durationMs: number | null;
  createdAt: string | null;
}
export interface UsageTotals {
  requests: string;
  chargeMicro: string;
}
export interface UsageBucket {
  start: string;
  tokens: string;
  requests?: string;
  chargeMicro?: string;
}
export interface UsageModelSummary {
  model: string;
  requests: string;
  tokens: string;
  chargeMicro: string;
}
export interface UsageTrend {
  range: { from: string; to: string } | null;
  totals?: UsageTotals | null;
  tokens: string | null;
  series: UsageBucket[];
  models?: UsageModelSummary[];
}
export interface CoreAnalyticsData {
  query: AnalyticsQuery;
  totals: UsageTotals | null;
  recordsError?: AuthError;
  trend: AuthResult<UsageTrend>;
  items: RequestRecord[];
  total: string;
}

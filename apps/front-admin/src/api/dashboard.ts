import { http } from './client'
import {
  type CurrencyRollupSummary,
  type DashboardOverview,
  type ReportingSummary,
} from './ops-org-types'
import { type JsonObject } from './shared'

export type { CurrencyRollupSummary, DashboardOverview, ReportingSummary }

export type ActionItemUnhealthyChannel = {
  channel_id: string
  channel_name: string
  provider_preset: string
  enabled: boolean
  auto_disabled_reason: string | null
  forced_status: string | null
  enabled_keys: number
  healthy_keys: number
  cooled_keys: number
  issue: string
}

export type ActionItemManualReviewTask = {
  id: string
  public_id: string
  organization_id: string
  organization_name: string | null
  model_public_id: string
  operation: string
  status: string
  failure_category: string | null
  charge_id: string | null
  created_at: string
}

export type ActionItemOpenFinding = {
  id: string
  organization_id: string
  organization_name: string | null
  api_key_id: string | null
  rule_code: string
  severity: string
  status: string
  metrics: JsonObject
  created_at: string
}

export type ActionItemFrozenDebtOrg = {
  organization_id: string
  organization_name: string
  slug: string
  currency: string
  cash_atoms: string
  debt_atoms: string
  updated_at: string
}

export type ActionItemPendingEnterpriseApp = {
  id: string
  company_name: string
  settlement_currency: string
  applicant_user_id: string
  applicant_email: string
  applicant_name: string
  created_at: string
}

export type OverviewActionItemsResponse = {
  total_count: number
  counts: {
    unhealthy_channels: number
    manual_review_async_tasks: number
    open_usage_monitor_findings: number
    frozen_debt_organizations: number
    pending_enterprise_applications?: number
  }
  unhealthy_channels: ActionItemUnhealthyChannel[]
  manual_review_async_tasks: ActionItemManualReviewTask[]
  open_usage_monitor_findings: ActionItemOpenFinding[]
  frozen_debt_organizations: ActionItemFrozenDebtOrg[]
  pending_enterprise_applications?: ActionItemPendingEnterpriseApp[]
}

export type AnalyticsGroupBy = 'day' | 'model' | 'channel' | 'org' | 'currency'

export type AnalyticsTimeseriesPoint = {
  day: string
  request_count: string
  error_count: string
  gateway_rejected_count?: string
  total_error_count?: string
  input_tokens: string
  output_tokens: string
  cache_read_tokens: string
  reasoning_tokens: string
  supplier_cost_usd_atoms: string
  net_revenue_reporting_atoms: string
  supplier_cost_reporting_atoms: string
  gross_margin_reporting_atoms: string
  subsidy_reporting_atoms: string
  revenue_by_currency: Record<string, string>
}

export type AnalyticsBreakdownRow = {
  key: string
  label: string
  secondary_label: string | null
  currency: string | null
  request_count: string
  error_count: string
  input_tokens: string
  output_tokens: string
  cache_read_tokens: string
  reasoning_tokens: string
  customer_cost_atoms: string
  refunded_atoms: string
  net_revenue_atoms: string
  supplier_cost_usd_atoms: string
  subsidy_atoms: string
  net_revenue_reporting_atoms: string
  supplier_cost_reporting_atoms: string
  gross_margin_reporting_atoms: string
  subsidy_reporting_atoms: string
}

export type AnalyticsTimeseriesResponse = {
  from: string
  to: string
  group_by: AnalyticsGroupBy
  reporting_base_currency: string
  timeseries: AnalyticsTimeseriesPoint[]
  breakdown: AnalyticsBreakdownRow[]
  totals: {
    request_count: string
    error_count: string
    gateway_rejected_count?: string
    total_error_count?: string
    input_tokens: string
    output_tokens: string
    supplier_cost_usd_atoms: string
    net_revenue_reporting_atoms: string
    supplier_cost_reporting_atoms: string
    gross_margin_reporting_atoms: string
    subsidy_reporting_atoms: string
  }
}

export const dashboardApi = {
  getOverview: (query?: {
    from?: string
    to?: string
    include_internal?: 'true' | 'false'
  }) => http.get<DashboardOverview>('/dashboard/overview', query),
  getActionItems: () =>
    http.get<OverviewActionItemsResponse>('/overview/action-items'),
  getAnalyticsTimeseries: (query?: {
    from?: string
    to?: string
    group_by?: AnalyticsGroupBy
    include_internal?: 'true' | 'false'
  }) => http.get<AnalyticsTimeseriesResponse>('/analytics/timeseries', query),
}

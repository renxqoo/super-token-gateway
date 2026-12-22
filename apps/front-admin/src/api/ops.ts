import { type PlaygroundRequest } from '@gateway/ai/playground'
import { type SettlementCurrency } from '@gateway/kernel'
import { type AdminUser } from '@/stores/auth-store'
import { http } from './client'
import { segment, type JsonObject, type KeysetCursor } from './shared'

export type CurrencyRollupSummary = {
  request_count: string
  error_count: string
  customer_revenue_atoms: string
  refunded_atoms: string
  net_revenue_atoms: string
  supplier_cost_usd_atoms: string
  subsidy_atoms?: string
}

export type ReportingSummary = {
  currency: string
  net_customer_revenue_atoms: string
  supplier_cost_atoms: string
  gross_margin_atoms: string
  subsidy_atoms: string
  unconverted_currencies: string[]
}

export type DashboardOverview = {
  from: string
  to: string
  reporting_base_currency?: string
  revenue_by_currency: Record<string, CurrencyRollupSummary>
  reporting_summary?: ReportingSummary
  usd_summary: {
    points_per_usd: string
    net_customer_revenue_usd_atoms: string
    supplier_cost_usd_atoms: string
    gross_margin_usd_atoms: string
    subsidy_usd_atoms?: string
  }
  organizations: {
    total: number
    active: number
    disabled: number
    frozen_debt: number
  }
  channel_health: {
    channels_total: number
    channels_enabled: number
    channels_auto_disabled: number
    keys_total: number
    keys_healthy: number
    keys_cooling_down: number
    keys_disabled: number
  }
}

export type AdminOrg = {
  id: string
  name: string
  slug: string
  kind: 'PERSONAL' | 'TEAM'
  settlement_currency: SettlementCurrency
  referral_code: string
  referred_by_org_id: string | null
  min_balance_atoms: string
  max_concurrency: number
  disabled: boolean
  created_at: string
  cash_atoms: string
  balance_version: string
  frozen_debt: boolean
}

export type UpdateOrgInput = {
  name?: string
  settlement_currency?: SettlementCurrency
  min_balance_atoms?: string
  max_concurrency?: number
  disabled?: boolean
}

export type UpdateUserInput = {
  name?: string
  role?: 'USER' | 'SUPER_ADMIN'
  disabled?: boolean
}

export type PlatformSettingsMap = {
  default_settlement_currency?: SettlementCurrency
  reporting_base_currency?: string
  points_per_usd?: number
  cny_per_usd_bps?: number
  signup_bonus_usd_atoms?: string
  signup_bonus_cny_atoms?: string
  signup_bonus_points_atoms?: string
  signup_bonus_by_currency?: Record<string, string>
  referral_rate_bps?: number
  global_min_balance_usd_atoms?: string
  global_min_balance_cny_atoms?: string
  global_min_balance_points_atoms?: string
  default_min_balance_atoms?: string
  reservation_output_cap_tokens?: number
  smtp_enabled?: boolean
  smtp_host?: string | null
  smtp_port?: number | null
  smtp_user?: string | null
  smtp_pass_configured?: boolean
  smtp_from?: string | null
  smtp_secure?: boolean
  usage_monitor_error_burst_threshold?: number
  usage_monitor_spend_spike_multiplier?: number
  usage_monitor_high_reject_rate_bps?: number
  usage_monitor_high_reject_min_requests?: number
  [key: string]: unknown
}

export type UpdatePlatformSettingsInput = {
  default_settlement_currency?: SettlementCurrency
  reporting_base_currency?: string
  points_per_usd?: number
  cny_per_usd_bps?: number
  signup_bonus_usd_atoms?: string
  signup_bonus_cny_atoms?: string
  signup_bonus_points_atoms?: string
  signup_bonus_by_currency?: Record<string, string>
  referral_rate_bps?: number
  global_min_balance_usd_atoms?: string
  global_min_balance_cny_atoms?: string
  global_min_balance_points_atoms?: string
  default_min_balance_atoms?: string
  reservation_output_cap_tokens?: number
  smtp_enabled?: boolean
  smtp_host?: string | null
  smtp_port?: number | null
  smtp_user?: string | null
  smtp_pass?: string | null
  smtp_from?: string | null
  smtp_secure?: boolean
  usage_monitor_error_burst_threshold?: number
  usage_monitor_spend_spike_multiplier?: number
  usage_monitor_high_reject_rate_bps?: number
  usage_monitor_high_reject_min_requests?: number
}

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

export type OverviewActionItemsResponse = {
  total_count: number
  counts: {
    unhealthy_channels: number
    manual_review_async_tasks: number
    open_usage_monitor_findings: number
    frozen_debt_organizations: number
  }
  unhealthy_channels: ActionItemUnhealthyChannel[]
  manual_review_async_tasks: ActionItemManualReviewTask[]
  open_usage_monitor_findings: ActionItemOpenFinding[]
  frozen_debt_organizations: ActionItemFrozenDebtOrg[]
}

export type AnalyticsGroupBy = 'day' | 'model' | 'channel' | 'org' | 'currency'

export type AnalyticsTimeseriesPoint = {
  day: string
  request_count: string
  error_count: string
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
    input_tokens: string
    output_tokens: string
    supplier_cost_usd_atoms: string
    net_revenue_reporting_atoms: string
    supplier_cost_reporting_atoms: string
    gross_margin_reporting_atoms: string
    subsidy_reporting_atoms: string
  }
}

export type AdminMemberAllocation = {
  id: string
  organization_id: string
  user_id: string
  user_email?: string | null
  user_name?: string | null
  currency: string
  allocated_atoms: string
  spent_atoms: string
  remaining_atoms: string
  expires_at: string | null
  revoked_at: string | null
  revoked_by_user_id: string | null
  reason: string | null
  allocation_version: string
  created_at: string
}

export type UpsertMemberAllocationInput = {
  user_id: string
  allocated_atoms: string
  expires_at?: string | null
  reason?: string | null
}

export type UpdateMemberAllocationInput = {
  allocated_atoms?: string
  expires_at?: string | null
  reason?: string | null
}

export type AdminAuditLog = {
  id: string
  actor_user_id: string | null
  action: string
  target_type: string
  target_id: string
  payload: JsonObject
  ip: string | null
  created_at: string
}

export const opsApi = {
  getOverview: (query?: { from?: string; to?: string }) =>
    http.get<DashboardOverview>('/dashboard/overview', query),
  getActionItems: () =>
    http.get<OverviewActionItemsResponse>('/overview/action-items'),
  getAnalyticsTimeseries: (query?: {
    from?: string
    to?: string
    group_by?: AnalyticsGroupBy
  }) => http.get<AnalyticsTimeseriesResponse>('/analytics/timeseries', query),
  listUsers: (query?: { email?: string; limit?: number }) =>
    http.get<{ items: AdminUser[] }>('/users', query),
  updateUser: (userId: string, body: UpdateUserInput) =>
    http.patch<{ user: AdminUser }>(`/users/${segment(userId)}`, body),
  listOrgs: (query?: { limit?: number }) =>
    http.get<{ items: AdminOrg[] }>('/orgs', query),
  updateOrg: (orgId: string, body: UpdateOrgInput) =>
    http.patch<{
      organization: Omit<
        AdminOrg,
        'cash_atoms' | 'balance_version' | 'frozen_debt'
      >
    }>(`/orgs/${segment(orgId)}`, body),
  listOrgAllocations: (
    orgId: string,
    query?: { include_revoked?: 'true' | 'false' }
  ) =>
    http.get<{ items: AdminMemberAllocation[] }>(
      `/orgs/${segment(orgId)}/allocations`,
      query
    ),
  upsertOrgAllocation: (orgId: string, body: UpsertMemberAllocationInput) =>
    http.post<{ allocation: AdminMemberAllocation }>(
      `/orgs/${segment(orgId)}/allocations`,
      body
    ),
  batchUpsertOrgAllocations: (
    orgId: string,
    body: { items: UpsertMemberAllocationInput[] }
  ) =>
    http.post<{ items: AdminMemberAllocation[] }>(
      `/orgs/${segment(orgId)}/allocations/batch`,
      body
    ),
  updateOrgAllocation: (
    orgId: string,
    allocationId: string,
    body: UpdateMemberAllocationInput
  ) =>
    http.patch<{ allocation: AdminMemberAllocation }>(
      `/orgs/${segment(orgId)}/allocations/${segment(allocationId)}`,
      body
    ),
  revokeOrgAllocation: (orgId: string, allocationId: string) =>
    http.delete<{ revoked: boolean; allocation: AdminMemberAllocation }>(
      `/orgs/${segment(orgId)}/allocations/${segment(allocationId)}`
    ),
  getSettings: () => http.get<{ settings: PlatformSettingsMap }>('/settings'),
  updateSettings: (body: UpdatePlatformSettingsInput) =>
    http.patch<{ settings: PlatformSettingsMap }>('/settings', body),
  listAuditLogs: (query?: {
    limit?: number
    action?: string
    target_type?: string
    actor_user_id?: string
    before_created_at?: string
    before_id?: string
  }) =>
    http.get<{ items: AdminAuditLog[]; next_cursor: KeysetCursor | null }>(
      '/audit-logs',
      query
    ),
  runPlayground: (body: PlaygroundRequest, signal: AbortSignal) => {
    const apiKey = body.api_key?.trim()
    if (!apiKey) {
      return Promise.reject(new Error('请填写用于测试的推理 API Key'))
    }
    return http.postPlayground(
      '/playground/completions',
      { ...body, api_key: apiKey },
      signal
    )
  },
}

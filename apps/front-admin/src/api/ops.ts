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

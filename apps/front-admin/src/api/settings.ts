import { type SettlementCurrency } from '@gateway/kernel'
import { http } from './client'

export type ArchivedUsageMonth = {
  month_start: string
  month_end: string
  currency: string
  charge_rows: string
  total_customer_cost_atoms: string
  total_sub_deducted_atoms: string
  total_grant_deducted_atoms: string
  total_cash_deducted_atoms: string
  total_refunded_atoms: string
  total_supplier_cost_usd_atoms: string
  manifest_sha256: string
  dropped_at: string
}

export type EffectiveFxRateInfo = {
  rate_numerator: string
  rate_denominator: string
  source: 'fx_rate_versions' | 'fallback' | 'none'
  effective_from: string | null
}

export type EffectiveFxSummary = {
  usd_to_points: EffectiveFxRateInfo
  usd_to_cny: EffectiveFxRateInfo | null
}

export type PlatformSettingsMap = {
  default_settlement_currency?: SettlementCurrency
  reporting_base_currency?: string
  points_per_usd?: number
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
  usage_monitor_spend_spike_min_atoms?: string
  usage_monitor_high_reject_rate_bps?: number
  usage_monitor_high_reject_min_requests?: number
  usage_monitor_ip_block_burst_threshold?: number
  default_org_rpm?: number | null
  default_org_tpm?: number | null
  gateway_ip_auth_fail_limit?: number
  gateway_ip_auth_block_sec?: number
  gateway_ip_rpm_limit?: number
  enterprise_onboarding_mode?: 'APPROVAL' | 'AUTO' | 'ADMIN_ONLY'
  [key: string]: unknown
}

export type UpdatePlatformSettingsInput = {
  default_settlement_currency?: SettlementCurrency
  reporting_base_currency?: string
  points_per_usd?: number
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
  usage_monitor_spend_spike_min_atoms?: string
  usage_monitor_high_reject_rate_bps?: number
  usage_monitor_high_reject_min_requests?: number
  usage_monitor_ip_block_burst_threshold?: number
  default_org_rpm?: number | null
  default_org_tpm?: number | null
  gateway_ip_auth_fail_limit?: number
  gateway_ip_auth_block_sec?: number
  gateway_ip_rpm_limit?: number
  enterprise_onboarding_mode?: 'APPROVAL' | 'AUTO' | 'ADMIN_ONLY'
}

export const settingsApi = {
  getSettings: () =>
    http.get<{
      settings: PlatformSettingsMap
      effective_fx?: EffectiveFxSummary
    }>('/settings'),
  updateSettings: (body: UpdatePlatformSettingsInput) =>
    http.patch<{
      settings: PlatformSettingsMap
      effective_fx?: EffectiveFxSummary
    }>('/settings', body),
  listArchivedUsageCharges: () =>
    http.get<{ items: ArchivedUsageMonth[] }>('/archives/usage-charges'),
}

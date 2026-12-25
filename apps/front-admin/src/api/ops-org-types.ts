import { type SettlementCurrency } from '@gateway/kernel'

export type CurrencyRollupSummary = {
  request_count: string
  error_count: string
  customer_revenue_atoms: string
  refunded_atoms: string
  net_revenue_atoms: string
  net_revenue_reporting_atoms?: string | null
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

type DashboardRequestSummary = {
  settled_requests: string
  charge_errors: string
  gateway_rejected: string
  total_errors: string
}

export type DashboardOverview = {
  from: string
  to: string
  reporting_base_currency?: string
  gateway_rejected_count?: string
  request_summary?: DashboardRequestSummary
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
    personal_total?: number
    team_total?: number
    internal_total?: number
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
  customer_group_id?: string | null
  referral_code: string
  referred_by_org_id: string | null
  referred_by_org_name?: string | null
  referred_by_org_slug?: string | null
  min_balance_atoms: string
  max_concurrency: number
  allowed_ip_cidrs?: string[]
  enforce_ip_allowlist_on_console?: boolean
  allow_member_key_creation?: boolean
  rpm_limit?: number | null
  tpm_limit?: number | null
  effective_rpm_limit?: number | null
  effective_tpm_limit?: number | null
  is_internal?: boolean
  owner_user_id?: string | null
  owner_email?: string | null
  owner_name?: string | null
  disabled: boolean
  created_at: string
  cash_atoms: string
  grant_atoms?: string
  subscription_atoms?: string
  available_atoms?: string
  balance_version: string
  frozen_debt: boolean
  member_count?: number
  active_allocation_count?: number
  total_allocated_atoms?: string
}

export type AdminCreateOrgInput = {
  name: string
  slug?: string
  kind?: 'PERSONAL' | 'TEAM'
  settlement_currency: SettlementCurrency
  owner_user_id?: string
  owner_email?: string
  owner_name?: string
  owner_password?: string
  send_activation_email?: boolean
  customer_group_id?: string | null
  min_balance_atoms?: string
  max_concurrency?: number
  allowed_ip_cidrs?: string[]
  enforce_ip_allowlist_on_console?: boolean
  allow_member_key_creation?: boolean
  rpm_limit?: number | null
  tpm_limit?: number | null
}

export type AdminCreateOrgActivation = {
  mail_job_id: string
  expires_at: string
  activation_url: string
}

export type AdminCreateOrgResponse = {
  organization: Omit<AdminOrg, 'cash_atoms' | 'balance_version' | 'frozen_debt'>
  owner_created?: boolean
  owner_user?: {
    id: string
    email: string
    name: string
    role: string
  }
  activation?: AdminCreateOrgActivation
}

export type UpdateOrgInput = {
  name?: string
  settlement_currency?: SettlementCurrency
  customer_group_id?: string | null
  min_balance_atoms?: string
  max_concurrency?: number
  allowed_ip_cidrs?: string[]
  enforce_ip_allowlist_on_console?: boolean
  allow_member_key_creation?: boolean
  rpm_limit?: number | null
  tpm_limit?: number | null
  disabled?: boolean
}

export type AdminOrgBudgetSummary = {
  currency: SettlementCurrency
  wallet_available_atoms: string
  cash_atoms: string
  grant_atoms?: string
  subscription_atoms?: string
  frozen_debt: boolean
  active_allocation_count: number
  total_allocated_atoms: string
  total_allocation_spent_atoms: string
  total_allocation_remaining_atoms: string
  total_allocation_overspent_atoms?: string
  has_overspent_member?: boolean
  overallocated: boolean
}

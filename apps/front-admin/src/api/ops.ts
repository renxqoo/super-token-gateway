import { type PlaygroundRequest } from '@gateway/ai/playground'
import { type SettlementCurrency } from '@gateway/kernel'
import { type AdminUser } from '@/stores/auth-store'
import { http } from './client'
import {
  type AdminCreateOrgActivation,
  type AdminCreateOrgInput,
  type AdminCreateOrgResponse,
  type AdminOrg,
  type AdminOrgBudgetSummary,
  type CurrencyRollupSummary,
  type DashboardOverview,
  type ReportingSummary,
  type UpdateOrgInput,
} from './ops-org-types'
import { segment, type JsonObject, type KeysetCursor } from './shared'

export type {
  AdminCreateOrgActivation,
  AdminCreateOrgInput,
  AdminCreateOrgResponse,
  AdminOrg,
  AdminOrgBudgetSummary,
  CurrencyRollupSummary,
  DashboardOverview,
  ReportingSummary,
  UpdateOrgInput,
}

export type AdminOrgMember = {
  organization_id: string
  user_id: string
  role: 'OWNER' | 'ADMIN' | 'MEMBER'
  suspended: boolean
  email?: string
  name?: string
  created_at: string
  api_key_count: number
  allocation_id: string | null
  allocated_atoms: string | null
  spent_atoms: string | null
  remaining_atoms: string | null
  overspent_atoms?: string | null
  allocation_expires_at: string | null
}

export type AdminOrgUsage30dSummary = {
  from: string
  to: string
  request_count: string
  error_count: string
  input_tokens: string
  output_tokens: string
  customer_cost_atoms: string
  refunded_atoms: string
  net_cost_atoms: string
}

export type AdminOrgDetailResponse = {
  organization: Omit<AdminOrg, 'cash_atoms' | 'balance_version' | 'frozen_debt'>
  budget_summary: AdminOrgBudgetSummary
  billing_profile: {
    organization_id: string
    legal_name: string
    tax_id: string | null
    billing_email: string | null
    address_line1: string | null
    city: string | null
    country: string | null
    updated_at: string
  } | null
  routing_preferences: {
    organization_id: string
    default_provider_sort: string
    allowed_providers: string[]
    ignored_providers: string[]
    fallback_models: string[]
    zdr_only: boolean
    updated_at: string
  } | null
  member_counts: {
    total: number
    suspended: number
  }
  active_api_key_count?: number
  org_level_api_key_count?: number
  usage_30d?: AdminOrgUsage30dSummary
}

export type AdminOrgMemberUsageReport = {
  from: string
  to: string
  currency: SettlementCurrency
  budget_summary: AdminOrgBudgetSummary
  totals: {
    request_count: string
    error_count: string
    gateway_rejected_count?: string
    input_tokens: string
    output_tokens: string
    customer_cost_atoms: string
    refunded_atoms: string
    net_cost_atoms: string
  }
  items: {
    user_id: string
    user_email: string
    user_name: string
    role: 'OWNER' | 'ADMIN' | 'MEMBER'
    suspended: boolean
    api_key_count: number
    request_count: string
    error_count: string
    gateway_rejected_count?: string
    input_tokens: string
    output_tokens: string
    net_cost_atoms: string
    allocated_atoms: string | null
    allocation_spent_atoms?: string | null
    allocation_remaining_atoms: string | null
    allocation_overspent_atoms?: string | null
  }[]
}

export type AdminInvoiceRecord = {
  id: string
  organization_id: string
  organization_name: string
  organization_slug: string
  payment_order_id: string
  invoice_number: string
  currency: string
  amount_cents: number
  status: 'ISSUED' | 'VOID'
  billing_profile: JsonObject
  external_pdf_url: string | null
  issued_at: string
}

export type AdminPaymentRefundRecord = {
  id: string
  payment_order_id: string
  provider: string
  external_refund_id: string | null
  kind: 'REFUND' | 'CHARGEBACK'
  fiat_cents: number
  credit_atoms: string
  bonus_clawback_atoms: string
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED'
  created_at: string
}

export type MailJobTemplate =
  | 'ORG_INVITE'
  | 'ALERT'
  | 'PASSWORD_RESET'
  | 'EMAIL_VERIFY'
  | 'ACCOUNT_ACTIVATION'

export type AdminMailJobRecord = {
  id: string
  recipient_email: string
  template: MailJobTemplate
  subject: string
  payload: JsonObject
  status: 'PENDING' | 'SENT' | 'FAILED'
  attempts: number
  next_attempt_at: string
  last_error: string | null
  created_at: string
  sent_at: string | null
}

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

export type AdminOrgInvitation = {
  id: string
  organization_id: string
  invited_by_user_id: string
  inviter_email: string | null
  inviter_name: string | null
  email: string
  role: 'OWNER' | 'ADMIN' | 'MEMBER'
  expires_at: string
  accepted_at: string | null
  created_at: string
}

export type AdminAlertRule = {
  id: string
  organization_id: string
  kind: 'LOW_BALANCE' | 'DAILY_SPEND' | 'ERROR_RATE'
  threshold_atoms: string
  webhook_url: string | null
  notify_email: string | null
  cooldown_seconds: number
  enabled: boolean
  last_triggered_at: string | null
  created_at: string
  updated_at: string
}

export type AdminAlertDelivery = {
  id: string
  rule_id: string
  organization_id: string
  channel: 'WEBHOOK' | 'EMAIL'
  status: 'PENDING' | 'DELIVERED' | 'FAILED'
  payload: JsonObject
  attempts: number
  next_attempt_at: string
  last_http_status: number | null
  last_error: string | null
  created_at: string
  delivered_at: string | null
}

export type AdminOrgAlertsResponse = {
  rules: AdminAlertRule[]
  deliveries: AdminAlertDelivery[]
}

export type UpdateUserInput = {
  name?: string
  role?: 'USER' | 'SUPER_ADMIN'
  disabled?: boolean
}

export type AdminUserDetailResponse = {
  user: AdminUser
  has_password: boolean
  memberships: {
    organization_id: string
    organization_name: string
    organization_slug: string
    organization_kind: 'PERSONAL' | 'TEAM'
    settlement_currency: SettlementCurrency
    role: 'OWNER' | 'ADMIN' | 'MEMBER'
    suspended: boolean
    joined_at: string
  }[]
  oauth_accounts: {
    id: string
    provider: 'github' | 'google'
    email: string
    created_at: string
  }[]
  active_sessions_count: number
  active_sessions: {
    id: string
    audience: 'client' | 'admin'
    ip: string | null
    user_agent: string | null
    expires_at: string
    created_at: string
  }[]
}

export type AdminUserPasswordResetResult = {
  mail_job_id: string
  user_id: string
  email: string
  expires_at: string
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
  overspent_atoms?: string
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
  actor_email?: string | null
  actor_name?: string | null
  actor_role?: 'USER' | 'SUPER_ADMIN' | null
  organization_id?: string | null
  organization_name?: string | null
  organization_slug?: string | null
  action: string
  target_type: string
  target_id: string
  payload: JsonObject
  ip: string | null
  created_at: string
}

export const opsApi = {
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
  listUsers: (query?: {
    email?: string
    role?: 'USER' | 'SUPER_ADMIN'
    limit?: number
    before_created_at?: string
    before_id?: string
  }) =>
    http.get<{
      items: AdminUser[]
      next_cursor?: KeysetCursor | null
      total?: number
    }>('/users', query),
  getUserDetail: (userId: string) =>
    http.get<AdminUserDetailResponse>(`/users/${segment(userId)}/detail`),
  triggerUserPasswordReset: (userId: string) =>
    http.post<AdminUserPasswordResetResult>(
      `/users/${segment(userId)}/password-reset`,
      {}
    ),
  updateUser: (userId: string, body: UpdateUserInput) =>
    http.patch<{ user: AdminUser }>(`/users/${segment(userId)}`, body),
  listOrgs: (query?: {
    q?: string
    kind?: 'PERSONAL' | 'TEAM'
    include_internal?: 'true' | 'false'
    limit?: number
    before_created_at?: string
    before_id?: string
  }) =>
    http.get<{
      items: AdminOrg[]
      next_cursor?: KeysetCursor | null
      total?: number
    }>('/orgs', query),
  createOrg: (body: AdminCreateOrgInput) =>
    http.post<AdminCreateOrgResponse>('/orgs', body),
  getOrgDetail: (orgId: string) =>
    http.get<AdminOrgDetailResponse>(`/orgs/${segment(orgId)}/detail`),
  listOrgMembers: (orgId: string) =>
    http.get<{ items: AdminOrgMember[]; org_level_api_key_count?: number }>(
      `/orgs/${segment(orgId)}/members`
    ),
  updateOrgMember: (
    orgId: string,
    userId: string,
    body: { role?: 'OWNER' | 'ADMIN' | 'MEMBER'; suspended?: boolean }
  ) =>
    http.patch<{ member: AdminOrgMember }>(
      `/orgs/${segment(orgId)}/members/${segment(userId)}`,
      body
    ),
  removeOrgMember: (orgId: string, userId: string) =>
    http.delete<{ removed: boolean }>(
      `/orgs/${segment(orgId)}/members/${segment(userId)}`
    ),
  getOrgMemberUsage: (orgId: string, query?: { from?: string; to?: string }) =>
    http.get<AdminOrgMemberUsageReport>(
      `/orgs/${segment(orgId)}/usage/by-member`,
      query
    ),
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
    http.get<{
      items: AdminMemberAllocation[]
      budget_summary?: AdminOrgBudgetSummary
    }>(`/orgs/${segment(orgId)}/allocations`, query),
  listInvoices: (query?: {
    organization_id?: string
    status?: 'ISSUED' | 'VOID'
    limit?: number
  }) => http.get<{ items: AdminInvoiceRecord[] }>('/invoices', query),
  voidInvoice: (invoiceId: string, body: { reason: string }) =>
    http.post<{ invoice: AdminInvoiceRecord }>(
      `/invoices/${segment(invoiceId)}/void`,
      body
    ),
  exportInvoicesCsv: (query?: {
    organization_id?: string
    status?: 'ISSUED' | 'VOID'
    from?: string
    to?: string
  }) => http.getText('/invoices/export.csv', query),
  listOrderRefunds: (orderId: string) =>
    http.get<{ items: AdminPaymentRefundRecord[] }>(
      `/orders/${segment(orderId)}/refunds`
    ),
  listMailJobs: (query?: {
    status?: 'PENDING' | 'SENT' | 'FAILED'
    template?: MailJobTemplate
    limit?: number
  }) => http.get<{ items: AdminMailJobRecord[] }>('/mail-jobs', query),
  retryMailJob: (jobId: string) =>
    http.post<{ mail_job: AdminMailJobRecord }>(
      `/mail-jobs/${segment(jobId)}/retry`,
      {}
    ),
  listArchivedUsageCharges: () =>
    http.get<{ items: ArchivedUsageMonth[] }>('/archives/usage-charges'),
  listOrgInvitations: (orgId: string) =>
    http.get<{ items: AdminOrgInvitation[] }>(
      `/orgs/${segment(orgId)}/invitations`
    ),
  revokeOrgInvitation: (orgId: string, invitationId: string) =>
    http.delete<{ revoked: boolean; id: string }>(
      `/orgs/${segment(orgId)}/invitations/${segment(invitationId)}`
    ),
  getOrgAlerts: (orgId: string) =>
    http.get<AdminOrgAlertsResponse>(`/orgs/${segment(orgId)}/alerts`),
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

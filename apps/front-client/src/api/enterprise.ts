import { type SettlementCurrency } from '@gateway/kernel'
import { type CreatedCursor } from './billing'
import { http } from './client'
import { safeQuery, segment } from './shared'

export type OrgBudgetSummary = {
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

export type OrgMemberUsageItem = {
  user_id: string
  user_email: string
  user_name: string
  role: 'OWNER' | 'ADMIN' | 'MEMBER'
  suspended: boolean
  joined_at: string
  api_key_count: number
  request_count: string
  error_count: string
  gateway_rejected_count?: string
  input_tokens: string
  output_tokens: string
  customer_cost_atoms: string
  refunded_atoms: string
  net_cost_atoms: string
  allocation_id: string | null
  allocated_atoms: string | null
  allocation_spent_atoms: string | null
  allocation_remaining_atoms: string | null
  allocation_overspent_atoms?: string | null
  allocation_expires_at: string | null
}

export type OrgMemberUsageReport = {
  from: string
  to: string
  currency: SettlementCurrency
  budget_summary?: OrgBudgetSummary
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
  items: OrgMemberUsageItem[]
}

export type MemberAllocation = {
  id: string
  organization_id: string
  user_id: string
  user_email?: string | null
  user_name?: string | null
  currency: SettlementCurrency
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

export type CreateMemberAllocationInput = {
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

export type OrgProviderSort = 'default' | 'price' | 'latency' | 'throughput'

export type OrgRoutingPreferences = {
  organization_id: string
  default_provider_sort: OrgProviderSort
  allowed_providers: string[]
  ignored_providers: string[]
  fallback_models: string[]
  zdr_only: boolean
  playground_presets: Record<string, unknown>
  updated_at: string
}

export type UpsertOrgRoutingPreferencesInput = {
  default_provider_sort?: OrgProviderSort
  allowed_providers?: string[]
  ignored_providers?: string[]
  fallback_models?: string[]
  zdr_only?: boolean
  playground_presets?: Record<string, unknown>
}

export type OrgBillingProfile = {
  organization_id: string
  legal_name: string
  tax_id: string | null
  billing_email: string | null
  address_line1: string | null
  city: string | null
  country: string | null
  updated_at: string
}

export type UpsertOrgBillingProfileInput = {
  legal_name: string
  tax_id?: string | null
  billing_email?: string | null
  address_line1?: string | null
  city?: string | null
  country?: string | null
}

export type OrgAuditLog = {
  id: string
  actor_user_id: string | null
  actor_email: string | null
  actor_name: string | null
  organization_id: string | null
  action: string
  target_type: string
  target_id: string
  payload: Record<string, unknown>
  ip: string | null
  created_at: string
}

export type OrgAuditLogsQuery = {
  limit?: number
  action?: string
  target_type?: string
  before_created_at?: string
  before_id?: string
}

const orgBase = (orgId: string) => `/orgs/${segment(orgId)}`

export const enterpriseApi = {
  listAllocations: (
    orgId: string,
    query?: { include_revoked?: 'true' | 'false' }
  ) =>
    http.get<{
      items: MemberAllocation[]
      budget_summary?: OrgBudgetSummary
    }>(`${orgBase(orgId)}/allocations`, safeQuery(query)),
  getMemberUsage: (orgId: string, query?: { from?: string; to?: string }) =>
    http.get<OrgMemberUsageReport>(
      `${orgBase(orgId)}/usage/by-member`,
      safeQuery(query)
    ),
  createAllocation: (orgId: string, body: CreateMemberAllocationInput) =>
    http.post<{ allocation: MemberAllocation }>(
      `${orgBase(orgId)}/allocations`,
      body
    ),
  batchAllocations: (
    orgId: string,
    body: { items: CreateMemberAllocationInput[] }
  ) =>
    http.post<{ items: MemberAllocation[] }>(
      `${orgBase(orgId)}/allocations/batch`,
      body
    ),
  updateAllocation: (
    orgId: string,
    allocationId: string,
    body: UpdateMemberAllocationInput
  ) =>
    http.patch<{ allocation: MemberAllocation }>(
      `${orgBase(orgId)}/allocations/${segment(allocationId)}`,
      body
    ),
  revokeAllocation: (orgId: string, allocationId: string) =>
    http.delete<{ revoked: boolean; allocation: MemberAllocation }>(
      `${orgBase(orgId)}/allocations/${segment(allocationId)}`
    ),
  getPreferences: (orgId: string) =>
    http.get<{ preferences: OrgRoutingPreferences }>(
      `${orgBase(orgId)}/preferences`
    ),
  updatePreferences: (orgId: string, body: UpsertOrgRoutingPreferencesInput) =>
    http.put<{ preferences: OrgRoutingPreferences }>(
      `${orgBase(orgId)}/preferences`,
      body
    ),
  getBillingProfile: (orgId: string) =>
    http.get<{ billing_profile: OrgBillingProfile | null }>(
      `${orgBase(orgId)}/billing-profile`
    ),
  updateBillingProfile: (orgId: string, body: UpsertOrgBillingProfileInput) =>
    http.put<{ billing_profile: OrgBillingProfile }>(
      `${orgBase(orgId)}/billing-profile`,
      body
    ),
  listAuditLogs: (orgId: string, query?: OrgAuditLogsQuery) =>
    http.get<{ items: OrgAuditLog[]; next_cursor: CreatedCursor | null }>(
      `${orgBase(orgId)}/audit-logs`,
      safeQuery(query)
    ),
}

import { type SettlementCurrency } from '@gateway/kernel'
import { http } from './client'
import {
  type AdminCreateOrgActivation,
  type AdminCreateOrgInput,
  type AdminCreateOrgResponse,
  type AdminOrg,
  type AdminOrgBudgetSummary,
  type UpdateOrgInput,
} from './ops-org-types'
import { segment, type JsonObject, type KeysetCursor } from './shared'

export type {
  AdminCreateOrgActivation,
  AdminCreateOrgInput,
  AdminCreateOrgResponse,
  AdminOrg,
  AdminOrgBudgetSummary,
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

export const orgsApi = {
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
}

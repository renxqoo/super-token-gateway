import { type SettlementCurrency } from '@gateway/kernel'
import { http } from './client'
import { segment } from './shared'

export type OrgKind = 'PERSONAL' | 'TEAM'
export type OrgMemberRole = 'OWNER' | 'ADMIN' | 'MEMBER'
export type EnterpriseOnboardingMode = 'APPROVAL' | 'AUTO' | 'ADMIN_ONLY'

export type MemberAllocationSummary = {
  id: string
  currency: SettlementCurrency
  allocated_atoms: string
  spent_atoms: string
  remaining_atoms: string
  overspent_atoms?: string
  expires_at: string | null
}

export type Organization = {
  id: string
  name: string
  slug: string
  kind: OrgKind
  settlement_currency: SettlementCurrency
  customer_group_id?: string | null
  referral_code: string | null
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
  disabled: boolean
  created_at: string
}

export type OrgListItem = Organization & {
  member_role: OrgMemberRole
  member_suspended?: boolean
  ip_allowlist_enabled?: boolean
  current_ip_allowed?: boolean
  wallet_available_atoms?: string | null
  my_allocation?: MemberAllocationSummary | null
}

export type OrgModelRateLimitSummary = {
  model_id: string
  model_public_id: string
  display_name: string
  default_rpm_limit: number | null
  default_tpm_limit: number | null
  default_max_concurrency: number | null
  effective_org_rpm_limit: number | null
  effective_org_tpm_limit: number | null
  effective_org_max_concurrency: number | null
}

export type ClientRateLimitOverride = {
  id: string
  scope_type: 'ORG' | 'API_KEY'
  scope_id: string
  organization_id: string
  api_key_id: string | null
  model_id: string
  model_public_id?: string
  api_key_name?: string | null
  api_key_prefix?: string | null
  rpm_limit: number | null
  tpm_limit: number | null
  max_concurrency: number | null
  created_at: string
  updated_at: string
}

export type OrgRateLimitOverviewResponse = {
  org_limits: {
    max_concurrency: number
    rpm_limit: number | null
    tpm_limit: number | null
    effective_rpm_limit: number | null
    effective_tpm_limit: number | null
  }
  model_limits: OrgModelRateLimitSummary[]
  items: ClientRateLimitOverride[]
}

export type OrgMember = {
  organization_id: string
  user_id: string
  role: OrgMemberRole
  suspended?: boolean
  email?: string
  name?: string
  created_at: string
}

export type OrgInvitation = {
  id: string
  organization_id: string
  invited_by_user_id: string
  email: string
  role: OrgMemberRole
  expires_at: string
  accepted_at: string | null
  created_at: string
}

export type InvitationMailDelivery = 'queued' | 'smtp_not_configured'

export type CreateInvitationResponse = {
  invitation: OrgInvitation
  token: string
  invite_url?: string
  mail_delivery?: InvitationMailDelivery
  mail_sent?: boolean
}

export type BatchOrgInvitationsResponse = {
  created: { invitation: OrgInvitation; token: string; invite_url?: string }[]
  skipped: { email: string; reason: string }[]
  mail_delivery?: InvitationMailDelivery
}

export type PendingOrgInvitation = OrgInvitation & {
  organization_name: string
  organization_slug: string
  invited_by_email: string | null
  invited_by_name: string | null
}

export type InvitationPreview = {
  organization_name: string
  organization_slug: string
  role: OrgMemberRole
  email_masked: string
  expires_at: string
  status: 'pending' | 'accepted' | 'expired'
}

export type OrgDetailResponse = {
  organization: Organization
  role: OrgMemberRole
  request_ip?: string | null
  currency_locked?: boolean
  ip_allowlist_enabled?: boolean
  current_ip_allowed?: boolean
}

export type CreateOrganizationInput = {
  name: string
  slug?: string
  settlement_currency: SettlementCurrency
  referral_code?: string
}

export const orgsApi = {
  listOrgs: () =>
    http.get<{
      items: OrgListItem[]
      request_ip?: string | null
      enterprise_onboarding_mode?: EnterpriseOnboardingMode
    }>('/orgs'),
  createOrg: (body: CreateOrganizationInput) =>
    http.post<{ organization: Organization }>('/orgs', body),
  getOrg: (orgId: string) =>
    http.get<OrgDetailResponse>(`/orgs/${segment(orgId)}`),
  updateOrg: (
    orgId: string,
    body: {
      name?: string
      settlement_currency?: SettlementCurrency
      allowed_ip_cidrs?: string[]
      enforce_ip_allowlist_on_console?: boolean
      allow_member_key_creation?: boolean
    }
  ) =>
    http.patch<{ organization: Organization; request_ip?: string | null }>(
      `/orgs/${segment(orgId)}`,
      body
    ),
  listRateLimitOverrides: (orgId: string) =>
    http.get<OrgRateLimitOverviewResponse>(
      `/orgs/${segment(orgId)}/rate-limit-overrides`
    ),
  listMembers: (orgId: string) =>
    http.get<{ items: OrgMember[] }>(`/orgs/${segment(orgId)}/members`),
  updateMemberRole: (
    orgId: string,
    userId: string,
    body: { role?: OrgMemberRole; suspended?: boolean }
  ) =>
    http.patch<{ member: OrgMember }>(
      `/orgs/${segment(orgId)}/members/${segment(userId)}`,
      body
    ),
  updateMember: (
    orgId: string,
    userId: string,
    body: { role?: OrgMemberRole; suspended?: boolean }
  ) =>
    http.patch<{ member: OrgMember }>(
      `/orgs/${segment(orgId)}/members/${segment(userId)}`,
      body
    ),
  removeMember: (orgId: string, userId: string) =>
    http.delete<{ removed: boolean }>(
      `/orgs/${segment(orgId)}/members/${segment(userId)}`
    ),
  listInvitations: (orgId: string) =>
    http.get<{ items: OrgInvitation[] }>(`/orgs/${segment(orgId)}/invitations`),
  createInvitation: (
    orgId: string,
    body: { email: string; role: OrgMemberRole }
  ) =>
    http.post<CreateInvitationResponse>(
      `/orgs/${segment(orgId)}/invitations`,
      body
    ),
  batchCreateInvitations: (
    orgId: string,
    body: { items: { email: string; role: OrgMemberRole }[] }
  ) =>
    http.post<BatchOrgInvitationsResponse>(
      `/orgs/${segment(orgId)}/invitations/batch`,
      body
    ),
  revokeInvitation: (orgId: string, invitationId: string) =>
    http.delete<{ revoked: boolean; id: string }>(
      `/orgs/${segment(orgId)}/invitations/${segment(invitationId)}`
    ),
  resendInvitation: (orgId: string, invitationId: string) =>
    http.post<CreateInvitationResponse>(
      `/orgs/${segment(orgId)}/invitations/${segment(invitationId)}/resend`,
      {}
    ),
  getPendingInvitations: () =>
    http.get<{ items: PendingOrgInvitation[] }>('/invitations/pending'),
  previewInvitation: (token: string) =>
    http.get<InvitationPreview>('/invitations/preview', { token }),
  acceptInvitation: (token: string) =>
    http.post<{
      accepted: boolean
      organization_id: string
      role: OrgMemberRole
    }>('/invitations/accept', { token }),
  acceptInvitationById: (invitationId: string) =>
    http.post<{
      accepted: boolean
      organization_id: string
      role: OrgMemberRole
    }>(`/invitations/${segment(invitationId)}/accept`, {}),
}

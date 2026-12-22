import { type SettlementCurrency } from '@gateway/kernel'
import { http } from './client'
import { segment } from './shared'

export type OrgKind = 'PERSONAL' | 'TEAM'
export type OrgMemberRole = 'OWNER' | 'ADMIN' | 'MEMBER'

export type Organization = {
  id: string
  name: string
  slug: string
  kind: OrgKind
  settlement_currency: SettlementCurrency
  customer_group_id?: string | null
  referral_code: string
  referred_by_org_id: string | null
  referred_by_org_name?: string | null
  referred_by_org_slug?: string | null
  min_balance_atoms: string
  max_concurrency: number
  disabled: boolean
  created_at: string
}

export type OrgListItem = Organization & {
  member_role: OrgMemberRole
  member_suspended?: boolean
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

export type BatchOrgInvitationsResponse = {
  created: { invitation: OrgInvitation; token: string }[]
  skipped: { email: string; reason: string }[]
}

export type CreateOrganizationInput = {
  name: string
  slug?: string
  settlement_currency: SettlementCurrency
  referral_code?: string
}

export const orgsApi = {
  listOrgs: () => http.get<{ items: OrgListItem[] }>('/orgs'),
  createOrg: (body: CreateOrganizationInput) =>
    http.post<{ organization: Organization }>('/orgs', body),
  getOrg: (orgId: string) =>
    http.get<{ organization: Organization; role: OrgMemberRole }>(
      `/orgs/${segment(orgId)}`
    ),
  updateOrg: (
    orgId: string,
    body: { name?: string; settlement_currency?: SettlementCurrency }
  ) =>
    http.patch<{ organization: Organization }>(`/orgs/${segment(orgId)}`, body),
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
    http.post<{ invitation: OrgInvitation; token: string }>(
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
    http.post<{ invitation: OrgInvitation; token: string }>(
      `/orgs/${segment(orgId)}/invitations/${segment(invitationId)}/resend`,
      {}
    ),
  acceptInvitation: (token: string) =>
    http.post<{
      accepted: boolean
      organization_id: string
      role: OrgMemberRole
    }>('/invitations/accept', { token }),
}

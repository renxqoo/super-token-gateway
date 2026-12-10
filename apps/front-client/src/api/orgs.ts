import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject } from './shared'

export type OrgRole = 'OWNER' | 'ADMIN' | 'FINANCE' | 'DEVELOPER' | 'VIEWER'

export type Organization = {
  id: string
  slug: string
  name: string
  kind: 'PERSONAL' | 'ENTERPRISE'
  status: 'ACTIVE' | 'SUSPENDED'
  role: OrgRole
  default_billing_account_id: string | null
  created_at: string
  updated_at?: string
}

export type MemberQuotaSummary = {
  available_atoms: string
  spent_atoms: string
  total_granted_atoms: string
}

export type OrgMember = {
  user_id: string
  member_id: string
  email: string
  display_name: string
  role: OrgRole
  joined_at: string
  membership_active: boolean
  quota?: MemberQuotaSummary
}

export type OrgInvitation = {
  id: string
  org_id: string
  email: string
  role: OrgRole
  status: string
  delivery_status: string | null
  expires_at: string
  created_at: string
  token?: string
  invitation_token?: string
}

export type BillingAccount = {
  id: string
  orgId: string
  name: string
  currency: string
  rpm: number
  tpm: number
  concurrency: number
  developerKeySpendLimitAtoms: string | null
  developerMaxActiveKeys: number | null
  enabled: boolean
  enterpriseManaged: boolean
  createdAt: string
  updatedAt: string
}

export type OrgAuditLog = {
  id: string
  actor_email: string | null
  action: string
  target_type: string
  target_id: string
  metadata: JsonObject | null
  created_at: string
}

export type OrgBillingProfile = {
  org_id: string
  legal_name: string
  tax_id: string
  billing_email: string
  address_line1: string
  city: string
  country: string
  updated_at: string | null
}

export type BatchInviteResult = {
  succeeded: (OrgInvitation & { invitation_token?: string })[]
  failed: { email: string; code: string; message: string }[]
}

export type AcceptInvitationResponse = {
  ok?: boolean
  org_id?: string
  role?: OrgRole
  member_id?: string
  status?: string
} & JsonObject

export const orgsApi = {
  listOrgs: (query?: Partial<PageQuery>) =>
    http.get<OffsetPage<Organization>>('/orgs', query),
  getOrg: (orgId: string) => http.get<Organization>(`/orgs/${segment(orgId)}`),
  updateOrg: (orgId: string, body: { name?: string }) =>
    http.patch<Organization>(`/orgs/${segment(orgId)}`, body),
  listMembers: (
    orgId: string,
    query?: Partial<PageQuery> & {
      search?: string
      role?: string
      include_quotas?: boolean
      billing_account_id?: string
    }
  ) =>
    http.get<
      OffsetPage<OrgMember> & {
        quota_currency?: string
        quota_unavailable?: boolean
      }
    >(`/orgs/${segment(orgId)}/members`, query),
  updateMemberRole: (
    orgId: string,
    memberId: string,
    body: { role: OrgRole }
  ) =>
    http.patch<JsonObject>(
      `/orgs/${segment(orgId)}/members/${segment(memberId)}`,
      body
    ),
  removeMember: (orgId: string, memberId: string) =>
    http.delete<JsonObject>(
      `/orgs/${segment(orgId)}/members/${segment(memberId)}`
    ),
  listInvitations: (
    orgId: string,
    query?: Partial<PageQuery> & { status?: string; search?: string }
  ) =>
    http.get<OffsetPage<OrgInvitation>>(
      `/orgs/${segment(orgId)}/invitations`,
      query
    ),
  createInvitation: (
    orgId: string,
    body: { email: string; role: Exclude<OrgRole, 'OWNER'> }
  ) =>
    http.post<OrgInvitation & { invitation_token?: string }>(
      `/orgs/${segment(orgId)}/invitations`,
      body
    ),
  batchCreateInvitations: (
    orgId: string,
    body: { items: { email: string; role: Exclude<OrgRole, 'OWNER'> }[] }
  ) =>
    http.post<BatchInviteResult>(
      `/orgs/${segment(orgId)}/invitations/batch`,
      body
    ),
  resendInvitation: (orgId: string, invitationId: string) =>
    http.post<OrgInvitation & { invitation_token?: string }>(
      `/orgs/${segment(orgId)}/invitations/${segment(invitationId)}/resend`
    ),
  revokeInvitation: (orgId: string, invitationId: string) =>
    http.delete<JsonObject>(
      `/orgs/${segment(orgId)}/invitations/${segment(invitationId)}`
    ),
  acceptInvitation: (token: string) =>
    http.post<AcceptInvitationResponse>(
      `/invitations/${segment(token)}/accept`
    ),
  listBillingAccounts: (orgId: string) =>
    http.get<{ items: BillingAccount[] }>(
      `/orgs/${segment(orgId)}/billing-accounts`
    ),
  openBillingAccount: (orgId: string, currency: string) =>
    http.post<BillingAccount>(`/orgs/${segment(orgId)}/billing-accounts`, {
      currency,
    }),
  getBillingAccount: (billingAccountId: string) =>
    http.get<BillingAccount>(`/billing-accounts/${segment(billingAccountId)}`),
  updateBillingAccount: (
    billingAccountId: string,
    body: {
      name?: string
      developer_key_spend_limit_atoms?: string | null
      developer_max_active_keys?: number | null
    }
  ) =>
    http.patch<BillingAccount>(
      `/billing-accounts/${segment(billingAccountId)}`,
      body
    ),
  listAuditLogs: (
    orgId: string,
    query?: Partial<PageQuery> & { action?: string }
  ) =>
    http.get<OffsetPage<OrgAuditLog>>(
      `/orgs/${segment(orgId)}/audit-logs`,
      query
    ),
  getBillingProfile: (orgId: string) =>
    http.get<OrgBillingProfile>(`/orgs/${segment(orgId)}/billing-profile`),
  updateBillingProfile: (
    orgId: string,
    body: Omit<OrgBillingProfile, 'org_id' | 'updated_at'>
  ) =>
    http.put<OrgBillingProfile>(
      `/orgs/${segment(orgId)}/billing-profile`,
      body
    ),
}

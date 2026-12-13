import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { type AdminMemberQuota } from './parity'
import { segment, type JsonObject } from './shared'

export type PlatformUser = {
  id: string
  email: string
  display_name: string
  is_platform_admin: boolean
  status: 'ACTIVE' | 'SUSPENDED' | 'PENDING_ACTIVATION'
  org_count?: number
  billing_account_count?: number
  last_login_at?: string | null
  created_at: string
}

export type UserBillingAccount = {
  id: string
  name: string
  currency: string
  enabled: boolean
  enterprise_managed: boolean
  wallet: { available_atoms: string } | null
  member_quota:
    | ({ status: 'ASSIGNED' } & AdminMemberQuota)
    | { status: 'UNASSIGNED' | 'UNAVAILABLE' }
    | null
}

export type UserOrganization = {
  id: string
  slug: string
  name: string
  kind: 'PERSONAL' | 'ENTERPRISE'
  status: 'ACTIVE' | 'SUSPENDED'
  memberships: {
    member_id: string
    role: string | null
    joined_at: string | null
    status: 'ACTIVE' | 'SYNCING' | 'REMOVAL_PENDING' | 'FORMER'
  }[]
  billing_accounts: UserBillingAccount[]
}

export type UserDetail = {
  user: PlatformUser
  organizations: UserOrganization[]
}

export type UserInvitation = {
  id: string
  email: string
  display_name: string
  kind: 'ACCOUNT' | 'ENTERPRISE_OWNER'
  created_at: string
  expires_at: string
  used_at: string | null
  revoked_at: string | null
  status: 'ACTIVE' | 'REVOKED' | 'EXPIRED' | 'PENDING'
  delivery_status: 'SENT' | 'PENDING' | 'FAILED'
}

type NewUser = { id: string; email: string; display_name: string }

export const usersApi = {
  detail: (id: string) => http.get<UserDetail>(`/users/${segment(id)}`),
  list: (
    query: PageQuery & {
      search?: string
      status?: string
      is_platform_admin?: string
    }
  ) => http.get<OffsetPage<PlatformUser>>('/users', query),
  create: (body: NewUser) => http.post<PlatformUser>('/users', body),
  update: (
    id: string,
    body: { status?: 'ACTIVE' | 'SUSPENDED'; is_platform_admin?: boolean }
  ) => http.patch<JsonObject>(`/users/${segment(id)}`, body),
  resetPassword: (id: string, body: { password: string }) =>
    http.post<{ ok: boolean; id: string }>(
      `/users/${segment(id)}/reset-password`,
      body
    ),
  listInvitations: (query: PageQuery) =>
    http.get<OffsetPage<UserInvitation>>('/user-invitations', query),
  invite: (body: NewUser) =>
    http.post<UserInvitation>('/user-invitations', body),
  revokeInvitation: (id: string) =>
    http.post<JsonObject>(`/user-invitations/${segment(id)}/revoke`),
  resendInvitation: (id: string) =>
    http.post<JsonObject>(`/user-invitations/${segment(id)}/resend`),
}

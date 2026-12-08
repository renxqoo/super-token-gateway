import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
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
  listInvitations: (query: PageQuery) =>
    http.get<OffsetPage<UserInvitation>>('/user-invitations', query),
  invite: (body: NewUser) =>
    http.post<UserInvitation>('/user-invitations', body),
  revokeInvitation: (id: string) =>
    http.post<JsonObject>(`/user-invitations/${segment(id)}/revoke`),
  resendInvitation: (id: string) =>
    http.post<JsonObject>(`/user-invitations/${segment(id)}/resend`),
}

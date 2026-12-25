import { type SettlementCurrency } from '@gateway/kernel'
import { type AdminUser } from '@/stores/auth-store'
import { http } from './client'
import { segment, type KeysetCursor } from './shared'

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

export const usersApi = {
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
}

import { type ClientUser } from '@/stores/auth-store'
import { http } from './client'
import { type SessionResponse } from './http'
import { segment } from './shared'

export type PortalMeta = {
  gateway_public_url: string
  protocols: ('chat' | 'responses' | 'messages' | 'gemini')[]
  registration_enabled: boolean
  mail_enabled: boolean
}

export type ClientSessionRow = {
  id: string
  scope: string
  expires_at: string
  refresh_expires_at: string
  user_agent: string | null
  ip_address: string | null
  created_at: string
}

export type ActivationPreview = {
  email: string
  display_name: string
  expires_at: string
  enterprise_opening?: {
    id: string
    name: string
    billing_currency: string
  } | null
}

export const authApi = {
  getMeta: () => http.get<PortalMeta>('/meta'),
  login: (body: { email: string; password: string }) =>
    http.post<SessionResponse>('/auth/login', body),
  register: (body: {
    email: string
    password: string
    display_name: string
    billing_currency: string
    registration_token?: string
  }) => http.post<SessionResponse>('/auth/register', body),
  logout: () => http.post<{ ok: boolean }>('/auth/logout'),
  me: () => http.get<{ user: ClientUser }>('/auth/me'),
  updateMe: (body: { display_name: string }) =>
    http.patch<{ user: ClientUser }>('/auth/me', body),
  changePassword: (body: { current_password: string; new_password: string }) =>
    http.post<{ ok: boolean }>('/auth/change-password', body),
  listSessions: () => http.get<{ items: ClientSessionRow[] }>('/auth/sessions'),
  revokeSession: (sessionId: string) =>
    http.delete<{ id: string; revoked: boolean }>(
      `/auth/sessions/${segment(sessionId)}`
    ),
  previewUserInvitation: (body: { invitation_token: string }) =>
    http.post<ActivationPreview>('/auth/user-invitations/preview', body),
  acceptUserInvitation: (body: {
    invitation_token: string
    email: string
    password: string
    display_name: string
    billing_currency: string
    confirm_enterprise_owner?: boolean
  }) => http.post<SessionResponse>('/auth/user-invitations/accept', body),
}

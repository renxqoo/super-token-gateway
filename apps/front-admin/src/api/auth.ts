import {
  useAuthStore,
  type AdminSession,
  type AdminSessionInfo,
  type AdminUser,
} from '@/stores/auth-store'
import { http } from './client'
import { segment } from './shared'

export type AuthSessionResponse = {
  user: AdminUser
  session: AdminSessionInfo
}

export type UpdateMeInput = {
  name?: string
  current_password?: string
  new_password?: string
  revoke_other_sessions?: boolean
}

export type UpdateMeResponse = {
  user: AdminUser
  session: AdminSessionInfo
  password_updated: boolean
  revoked_other_sessions: number
}

export type ActiveSessionItem = {
  id: string
  audience: 'client' | 'admin'
  ip: string | null
  user_agent: string | null
  current: boolean
  expires_at: string
  created_at: string
}

let inflightSessionProbe: Promise<AdminSession | null> | null = null

export const authApi = {
  login: (body: { email: string; password: string }) =>
    http.post<AuthSessionResponse>('/auth/login', body),
  logout: () => http.post<{ ok: boolean }>('/auth/logout'),
  me: () => http.get<AuthSessionResponse>('/auth/me'),
  updateMe: (body: UpdateMeInput) =>
    http.patch<UpdateMeResponse>('/auth/me', body),
  listSessions: () =>
    http.get<{ items: ActiveSessionItem[] }>('/auth/sessions'),
  revokeSession: (sessionId: string) =>
    http.delete<{ revoked: boolean; session_id: string }>(
      `/auth/sessions/${segment(sessionId)}`
    ),
  ensureSession: async (): Promise<AdminSession | null> => {
    const state = useAuthStore.getState()
    if (state.session) return state.session
    if (state.hydrated) return null
    if (!inflightSessionProbe) {
      inflightSessionProbe = http
        .get<AuthSessionResponse>('/auth/me')
        .then((data) => {
          const next: AdminSession = {
            user: data.user,
            session: data.session,
          }
          useAuthStore.getState().setSession(next)
          return next
        })
        .catch(() => {
          useAuthStore.getState().clear()
          return null
        })
        .finally(() => {
          inflightSessionProbe = null
        })
    }
    return inflightSessionProbe
  },
}

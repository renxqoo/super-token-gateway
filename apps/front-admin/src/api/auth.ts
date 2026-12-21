import {
  useAuthStore,
  type AdminSession,
  type AdminSessionInfo,
  type AdminUser,
} from '@/stores/auth-store'
import { http } from './client'

export type AuthSessionResponse = {
  user: AdminUser
  session: AdminSessionInfo
}

let inflightSessionProbe: Promise<AdminSession | null> | null = null

export const authApi = {
  login: (body: { email: string; password: string }) =>
    http.post<AuthSessionResponse>('/auth/login', body),
  logout: () => http.post<{ ok: boolean }>('/auth/logout'),
  me: () => http.get<AuthSessionResponse>('/auth/me'),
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

import { type AdminUser } from '@/stores/auth-store'
import { http } from './client'
import { type SessionResponse } from './http'

type BootstrapInput = {
  email: string
  password: string
  display_name: string
  bootstrap_token: string
}

type RegistrationToken = { registration_token: string; expires_at: string }

export const authApi = {
  login: (body: { email: string; password: string }) =>
    http.post<SessionResponse>('/auth/login', body),
  logout: () => http.post<{ ok: boolean }>('/auth/logout'),
  me: () => http.get<{ user: AdminUser }>('/auth/me'),
  bootstrap: (body: BootstrapInput) =>
    http.post<SessionResponse>('/auth/bootstrap', body),
  changePassword: (body: { current_password: string; new_password: string }) =>
    http.post<{ ok: boolean }>('/auth/change-password', body),
  createRegistrationToken: (body: { email: string }) =>
    http.post<RegistrationToken>('/auth/registration-token', body),
}

import { safeRedirect } from '@gateway/console-ui/lib/safe-redirect'
import { type SettlementCurrency } from '@gateway/kernel'
import {
  useAuthStore,
  type ClientSession,
  type ClientSessionInfo,
  type ClientUser,
  type OAuthAccountSummary,
} from '@/stores/auth-store'
import { clientApiOrigin, http } from './client'
import { type Organization } from './orgs'
import { segment } from './shared'

export type OAuthProviders = {
  github: boolean
  google: boolean
}

export type AuthLoginResponse = {
  user: ClientUser
  session: ClientSessionInfo
}

export type AuthRegisterResponse = {
  user: ClientUser
  session: ClientSessionInfo
  organization: Organization
}

export type AuthMeResponse = {
  user: ClientUser
  session: ClientSessionInfo
  has_password?: boolean
  oauth_accounts: OAuthAccountSummary[]
  request_ip?: string | null
}

export type AuthSessionRecord = {
  id: string
  audience: 'client' | 'admin'
  ip: string | null
  user_agent: string | null
  current: boolean
  expires_at: string
  created_at: string
}

export type UpdateProfileInput = {
  name?: string
  current_password?: string
  new_password?: string
  revoke_other_sessions?: boolean
}

export type UpdateProfileResponse = {
  user: ClientUser
  session: ClientSessionInfo
  password_updated: boolean
  revoked_other_sessions: number
  request_ip?: string | null
}

export function toClientSession(
  response: AuthLoginResponse | AuthMeResponse
): ClientSession {
  return {
    user: response.user,
    session: response.session,
    oauthAccounts: 'oauth_accounts' in response ? response.oauth_accounts : [],
  }
}

export function buildOAuthStartUrl(
  provider: 'github' | 'google',
  options?: { returnTo?: string; referralCode?: string }
): string {
  const params = new URLSearchParams()
  const safeReturnTo = safeRedirect(options?.returnTo, '/')
  params.set('return_to', safeReturnTo)
  const trimmedRef = options?.referralCode?.trim()
  if (trimmedRef) {
    params.set('referral_code', trimmedRef)
  }
  return `${clientApiOrigin}/api/v1/auth/oauth/${provider}/start?${params.toString()}`
}

let inflightSessionProbe: Promise<ClientSession | null> | null = null

export const authApi = {
  getOAuthProviders: () => http.get<OAuthProviders>('/auth/oauth/providers'),
  oauthStartUrl: buildOAuthStartUrl,
  login: (body: { email: string; password: string }) =>
    http.post<AuthLoginResponse>('/auth/login', body),
  register: (body: {
    email: string
    password: string
    name: string
    settlement_currency?: SettlementCurrency
    referral_code?: string
  }) => http.post<AuthRegisterResponse>('/auth/register', body),
  logout: () => http.post<{ ok: boolean }>('/auth/logout'),
  me: () => http.get<AuthMeResponse>('/auth/me'),
  updateMe: (body: UpdateProfileInput) =>
    http.patch<UpdateProfileResponse>('/auth/me', body),
  listSessions: () =>
    http.get<{ items: AuthSessionRecord[] }>('/auth/sessions'),
  revokeSession: (sessionId: string) =>
    http.delete<{ revoked: boolean; session_id: string }>(
      `/auth/sessions/${segment(sessionId)}`
    ),
  unlinkOAuthAccount: (accountId: string) =>
    http.delete<{ unlinked: boolean; id: string }>(
      `/auth/oauth/${segment(accountId)}`
    ),
  requestPasswordReset: (email: string) =>
    http.post<{ accepted: boolean }>('/auth/password-reset/request', { email }),
  confirmPasswordReset: (body: { token: string; new_password: string }) =>
    http.post<{ reset: boolean }>('/auth/password-reset/confirm', body),
  requestEmailVerification: () =>
    http.post<{ accepted: boolean; mail_job_id: string; expires_at: string }>(
      '/auth/verify-email/request',
      {}
    ),
  confirmEmailVerification: (token: string) =>
    http.post<{ verified: boolean; user_id: string }>(
      '/auth/verify-email/confirm',
      { token }
    ),
  ensureSession: async (): Promise<ClientSession | null> => {
    const state = useAuthStore.getState()
    if (state.session) return state.session
    if (state.hydrated) return null
    if (!inflightSessionProbe) {
      inflightSessionProbe = http
        .get<AuthMeResponse>('/auth/me')
        .then((data) => {
          const next = toClientSession(data)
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

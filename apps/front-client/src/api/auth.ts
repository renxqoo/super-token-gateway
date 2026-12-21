import { type SettlementCurrency } from '@gateway/kernel'
import {
  useAuthStore,
  type ClientSession,
  type ClientSessionInfo,
  type ClientUser,
  type OAuthAccountSummary,
} from '@/stores/auth-store'
import { safeRedirect } from '@/lib/safe-redirect'
import { clientApiOrigin, http } from './client'
import { type Organization } from './orgs'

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
  oauth_accounts: OAuthAccountSummary[]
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

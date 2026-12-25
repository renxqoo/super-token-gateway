import { create } from 'zustand'

export type ClientUser = {
  id: string
  email: string
  email_verified: boolean
  name: string
  avatar_url: string | null
  role: 'USER' | 'SUPER_ADMIN'
  disabled: boolean
  created_at: string
}

export type ClientSessionInfo = {
  id: string
  audience: 'client' | 'admin'
  expires_at: string
  created_at: string
}

export type OAuthAccountSummary = {
  id: string
  provider: 'github' | 'google'
  email: string
  created_at: string
}

export type ClientSession = {
  user: ClientUser
  session: ClientSessionInfo
  oauthAccounts: OAuthAccountSummary[]
}

type AuthState = {
  session: ClientSession | null
  hydrated: boolean
  setSession: (session: ClientSession) => void
  clear: () => void
  reset: () => void
}

export const useAuthStore = create<AuthState>()((set) => ({
  session: null,
  hydrated: false,
  setSession: (session) => set({ session, hydrated: true }),
  clear: () => set({ session: null, hydrated: true }),
  reset: () => set({ session: null, hydrated: false }),
}))

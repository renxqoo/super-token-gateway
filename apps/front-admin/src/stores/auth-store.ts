import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { create } from 'zustand'

export type AdminUser = {
  id: string
  email: string
  email_verified: boolean
  name: string
  avatar_url: string | null
  role: 'USER' | 'SUPER_ADMIN'
  disabled: boolean
  created_at: string
  owned_org_count?: number
  member_org_count?: number
  has_external_customer_org?: boolean
}

export type AdminSessionInfo = {
  id: string
  audience: 'client' | 'admin'
  expires_at: string
  created_at: string
}

export type AdminSession = {
  user: AdminUser
  session: AdminSessionInfo
}

type AuthState = {
  session: AdminSession | null
  hydrated: boolean
  setSession: (session: AdminSession) => void
  clear: () => void
  reset: () => void
}

export const useAuthStore = create<AuthState>()((set) => ({
  session: null,
  hydrated: false,
  setSession: (session) => set({ session, hydrated: true }),
  clear: () => {
    resetCurrencyRegistry()
    set({ session: null, hydrated: true })
  },
  reset: () => {
    resetCurrencyRegistry()
    set({ session: null, hydrated: false })
  },
}))

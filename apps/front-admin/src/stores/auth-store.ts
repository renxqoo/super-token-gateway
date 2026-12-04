import { z } from 'zod'
import { create } from 'zustand'

const storageKey = 'stg-admin-session'

const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  display_name: z.string(),
  is_platform_admin: z.boolean(),
})

const sessionSchema = z.object({
  loginId: z.string().min(1).optional(),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  user: userSchema,
})

export type AdminUser = z.infer<typeof userSchema>
export type AdminSession = z.infer<typeof sessionSchema>

type AuthState = {
  session: AdminSession | null
  setSession: (session: AdminSession) => void
  setUser: (user: AdminUser) => void
  clear: () => void
}

function readSession() {
  try {
    const raw = sessionStorage.getItem(storageKey)
    return raw ? (sessionSchema.safeParse(JSON.parse(raw)).data ?? null) : null
  } catch {
    return null
  }
}

function writeSession(session: AdminSession | null) {
  try {
    if (session) sessionStorage.setItem(storageKey, JSON.stringify(session))
    else sessionStorage.removeItem(storageKey)
  } catch {
    return
  }
}

export const useAuthStore = create<AuthState>()((set, get) => ({
  session: readSession(),
  setSession: (session) => {
    writeSession(session)
    set({ session })
  },
  setUser: (user) => {
    const { session } = get()
    if (session) get().setSession({ ...session, user })
  },
  clear: () => {
    writeSession(null)
    set({ session: null })
  },
}))

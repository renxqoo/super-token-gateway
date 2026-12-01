import { useAuthStore } from '@/stores/auth-store'
import { createHttp } from './http'

export const http = createHttp({
  baseURL: `${import.meta.env.VITE_ADMIN_API_ORIGIN ?? ''}/admin/v1`,
  session: {
    get: () => useAuthStore.getState().session,
    set: (session) => useAuthStore.getState().setSession(session),
    clear: () => useAuthStore.getState().clear(),
  },
})

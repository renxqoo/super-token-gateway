import { useAuthStore } from '@/stores/auth-store'
import { createHttp } from './http'

export const clientApiOrigin = import.meta.env.VITE_CLIENT_API_ORIGIN ?? ''

export const http = createHttp({
  baseURL: `${clientApiOrigin}/api/v1`,
  onUnauthorized: () => useAuthStore.getState().clear(),
})

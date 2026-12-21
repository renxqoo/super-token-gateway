import { useAuthStore } from '@/stores/auth-store'
import { createHttp } from './http'

export const adminApiOrigin = import.meta.env.VITE_ADMIN_API_ORIGIN ?? ''

export const http = createHttp({
  baseURL: `${adminApiOrigin}/admin/v1`,
  onUnauthorized: () => useAuthStore.getState().clear(),
})

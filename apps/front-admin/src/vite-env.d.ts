import type {} from 'vite/client'

declare global {
  interface ImportMetaEnv {
    readonly VITE_ADMIN_API_ORIGIN?: string
  }
}

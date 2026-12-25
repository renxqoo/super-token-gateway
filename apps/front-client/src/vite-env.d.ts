import type {} from 'vite/client'

declare global {
  interface ImportMetaEnv {
    readonly VITE_CLIENT_API_ORIGIN?: string
    readonly VITE_GATEWAY_PUBLIC_URL?: string
  }
}

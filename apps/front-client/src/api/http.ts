import { type AxiosAdapter } from 'axios'
import {
  createHttpClient,
  postPlaygroundRequest as sharedPostPlaygroundRequest,
  type WriteResult,
} from '@gateway/console-ui/lib/http'

export type { WriteResult }

type HttpOptions = {
  baseURL: string
  onUnauthorized?: () => void
  adapter?: AxiosAdapter
}

const unauthenticatedPaths = [
  '/auth/login',
  '/auth/register',
  '/auth/me',
  '/auth/oauth/providers',
  '/invitations/preview',
] as const

export function postPlaygroundRequest(
  url: string,
  body: unknown,
  signal: AbortSignal,
  onUnauthorized?: () => void
): Promise<Response> {
  return sharedPostPlaygroundRequest(url, body, signal, onUnauthorized)
}

export function createHttp({ baseURL, onUnauthorized, adapter }: HttpOptions) {
  return createHttpClient({
    baseURL,
    unauthenticatedPaths,
    onUnauthorized,
    adapter,
  })
}

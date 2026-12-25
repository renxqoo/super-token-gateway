import { type AxiosAdapter } from 'axios'
import {
  createHttpClient,
  postPlaygroundRequest as sharedPostPlaygroundRequest,
  type WriteResult,
} from '@gateway/console-ui/lib/http'
import { ApiError, describeError } from '@/lib/api-error'

export type { WriteResult }

type HttpOptions = {
  baseURL: string
  onUnauthorized?: () => void
  adapter?: AxiosAdapter
}

const unauthenticatedPaths = [
  '/auth/login',
  '/auth/me',
  '/quickstart/status',
  '/quickstart/bootstrap',
  '/providers/presets',
]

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
    parseError: (error) => new ApiError(describeError(error)),
  })
}

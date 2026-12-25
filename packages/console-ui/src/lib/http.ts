import axios, {
  AxiosError,
  type AxiosAdapter,
  type AxiosRequestConfig,
  type AxiosResponse,
} from 'axios'
import { isRejectedConsoleSession } from '@gateway/contracts/public-inference'

export type WriteResult<T> = { data: T; pending: boolean }

export type HttpClientOptions = {
  baseURL: string
  unauthenticatedPaths?: Iterable<string>
  onUnauthorized?: () => void
  adapter?: AxiosAdapter
  timeoutMs?: number
  parseError?: (error: unknown) => unknown
}

export async function postPlaygroundRequest(
  url: string,
  body: unknown,
  signal: AbortSignal,
  onUnauthorized?: () => void
): Promise<Response> {
  signal.throwIfAborted()
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal,
  })
  if (
    response.status === 401 &&
    !response.headers.has('x-playground-latency-ms')
  ) {
    const payload: unknown = await response
      .clone()
      .json()
      .catch(() => undefined)
    if (isRejectedConsoleSession(response.status, payload, false)) {
      onUnauthorized?.()
    }
  }
  return response
}

function compactParams(params?: Record<string, unknown>) {
  if (!params || typeof params !== 'object') return {}
  return Object.fromEntries(
    Object.entries(params).filter(
      ([, value]) => value !== undefined && value !== null && value !== ''
    )
  )
}

export function createHttpClient({
  baseURL,
  unauthenticatedPaths = [],
  onUnauthorized,
  adapter,
  timeoutMs = 60_000,
  parseError,
}: HttpClientOptions) {
  const ignoredPaths = new Set(unauthenticatedPaths)
  const client = axios.create({
    baseURL,
    timeout: timeoutMs,
    withCredentials: true,
    ...(adapter ? { adapter } : {}),
  })

  client.interceptors.response.use(
    (response) => response,
    (error: unknown) => {
      if (error instanceof AxiosError) {
        let responseData: unknown = error.response?.data
        if (typeof responseData === 'string') {
          try {
            responseData = JSON.parse(responseData)
          } catch {
            responseData = error.response?.data
          }
        }
        const requestPath = error.config?.url ?? ''
        if (
          !ignoredPaths.has(requestPath) &&
          isRejectedConsoleSession(
            error.response?.status,
            responseData,
            error.response?.headers['x-playground-latency-ms'] !== undefined
          )
        ) {
          onUnauthorized?.()
        }
      }
      return Promise.reject(parseError ? parseError(error) : error)
    }
  )

  function toWriteResult<T>(response: AxiosResponse<T>): WriteResult<T> {
    return { data: response.data, pending: response.status === 202 }
  }

  return {
    postPlayground(url: string, body: unknown, signal: AbortSignal) {
      return postPlaygroundRequest(
        `${baseURL}${url}`,
        body,
        signal,
        onUnauthorized
      )
    },
    async get<T>(
      url: string,
      params?: Record<string, unknown>,
      config?: AxiosRequestConfig
    ) {
      const response = await client.get<T>(url, {
        ...config,
        params: compactParams(params),
      })
      return response.data
    },
    async getText(
      url: string,
      params?: Record<string, unknown>,
      config?: AxiosRequestConfig
    ) {
      const response = await client.get<string>(url, {
        ...config,
        params: compactParams(params),
        responseType: 'text',
      })
      return response.data
    },
    async post<T>(url: string, body?: unknown, config?: AxiosRequestConfig) {
      return toWriteResult(await client.post<T>(url, body, config))
    },
    async put<T>(url: string, body: unknown) {
      return toWriteResult(await client.put<T>(url, body))
    },
    async patch<T>(url: string, body: unknown) {
      return toWriteResult(await client.patch<T>(url, body))
    },
    async delete<T>(url: string) {
      return toWriteResult(await client.delete<T>(url))
    },
  }
}

export const createHttp = createHttpClient

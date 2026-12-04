import axios, {
  AxiosError,
  type AxiosAdapter,
  type AxiosRequestConfig,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios'
import { type ClientSession } from '@/stores/auth-store'

export type SessionResponse = {
  user: ClientSession['user']
  session_id: string
  access_token: string
  refresh_token: string
  expires_at: string
  refresh_expires_at: string
}

export type WriteResult<T> = { data: T; pending: boolean }

type SessionAccess = {
  get: () => ClientSession | null
  set: (session: ClientSession) => void
  clear: () => void
}

type HttpOptions = {
  baseURL: string
  session: SessionAccess
  adapter?: AxiosAdapter
}

type RetriableConfig = InternalAxiosRequestConfig & {
  sentToken?: string
  retried?: boolean
}

const publicPaths = [
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/user-invitations/preview',
  '/auth/user-invitations/accept',
  '/meta',
]

export function toSession(response: SessionResponse): ClientSession {
  return {
    accessToken: response.access_token,
    refreshToken: response.refresh_token,
    user: response.user,
  }
}

function isRejectedSession(error: AxiosError) {
  const data = error.response?.data as { error?: { code?: string } } | undefined
  return error.response?.status === 401 && data?.error?.code === 'unauthorized'
}

export function createHttp({ baseURL, session, adapter }: HttpOptions) {
  const client = axios.create({
    baseURL,
    timeout: 60_000,
    ...(adapter ? { adapter } : {}),
  })
  let refreshing: Promise<string | null> | null = null

  async function rotate(current: ClientSession) {
    const stillCurrent = () =>
      session.get()?.refreshToken === current.refreshToken
    try {
      const { data } = await client.post<SessionResponse>('/auth/refresh', {
        refresh_token: current.refreshToken,
      })
      if (!stillCurrent()) return session.get()?.accessToken ?? null
      session.set(toSession(data))
      return data.access_token
    } catch (error) {
      const status =
        error instanceof AxiosError ? error.response?.status : undefined
      if (status !== 400 && status !== 401 && status !== 403) throw error
      if (stillCurrent()) session.clear()
      return null
    }
  }

  function renewToken(rejectedToken: string | undefined) {
    const current = session.get()
    if (!current) return Promise.resolve(null)
    if (current.accessToken !== rejectedToken)
      return Promise.resolve(current.accessToken)
    refreshing ??= rotate(current).finally(() => {
      refreshing = null
    })
    return refreshing
  }

  client.interceptors.request.use((config: RetriableConfig) => {
    const token = session.get()?.accessToken
    if (token && !publicPaths.includes(config.url ?? '')) {
      config.headers.set('Authorization', `Bearer ${token}`)
      config.sentToken = token
    }
    return config
  })

  client.interceptors.response.use(undefined, async (error: unknown) => {
    if (!(error instanceof AxiosError) || !isRejectedSession(error)) throw error
    const config = error.config as RetriableConfig | undefined
    if (!config?.sentToken) throw error
    if (config.retried) {
      if (session.get()?.accessToken === config.sentToken) session.clear()
      throw error
    }
    const token = await renewToken(config.sentToken)
    if (!token) throw error
    return client.request({ ...config, retried: true } as AxiosRequestConfig)
  })

  function toWriteResult<T>(response: AxiosResponse<T>): WriteResult<T> {
    return { data: response.data, pending: response.status === 202 }
  }

  return {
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
    async getText(url: string, params?: Record<string, unknown>) {
      const response = await client.get<string>(url, {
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

function compactParams(params: Record<string, unknown> = {}) {
  return Object.fromEntries(
    Object.entries(params).filter(
      ([, value]) => value !== undefined && value !== null && value !== ''
    )
  )
}

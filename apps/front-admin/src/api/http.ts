import axios, {
  AxiosError,
  CanceledError,
  type AxiosAdapter,
  type AxiosRequestConfig,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios'
import { type AdminSession } from '@/stores/auth-store'

export type SessionResponse = {
  user: AdminSession['user']
  session_id: string
  access_token: string
  refresh_token: string
  expires_at: string
  refresh_expires_at: string
}

export type WriteResult<T> = { data: T; pending: boolean }

type SessionAccess = {
  get: () => AdminSession | null
  set: (session: AdminSession) => void
  clear: () => void
}

type HttpOptions = {
  baseURL: string
  session: SessionAccess
  adapter?: AxiosAdapter
}

type RetriableConfig = InternalAxiosRequestConfig & {
  loginId?: string
  sentToken?: string
  retried?: boolean
}

const publicPaths = ['/auth/login', '/auth/refresh', '/auth/bootstrap']

export function toSession(response: SessionResponse): AdminSession {
  return {
    loginId: response.session_id,
    accessToken: response.access_token,
    refreshToken: response.refresh_token,
    user: response.user,
  }
}

function isRejectedSession(status: number | undefined, body: unknown) {
  const data = body as { error?: { code?: string } } | undefined
  return status === 401 && data?.error?.code === 'unauthorized'
}

const loginOf = (session: AdminSession | null) =>
  session?.loginId ?? session?.refreshToken

export function createHttp({ baseURL, session, adapter }: HttpOptions) {
  const client = axios.create({
    baseURL,
    timeout: 60_000,
    ...(adapter ? { adapter } : {}),
  })
  let refreshing: { loginId: string; token: Promise<string | null> } | null =
    null

  function assertCurrentLogin(loginId: string | undefined) {
    if (loginId && loginOf(session.get()) !== loginId)
      throw new CanceledError('Login changed')
  }

  async function rotate(current: AdminSession, loginId: string) {
    const stillCurrent = () => {
      const active = session.get()
      return (
        loginOf(active) === loginId &&
        active?.refreshToken === current.refreshToken
      )
    }
    try {
      const { data } = await client.post<SessionResponse>('/auth/refresh', {
        refresh_token: current.refreshToken,
      })
      if (!stillCurrent()) return null
      session.set({ ...toSession(data), loginId })
      return data.access_token
    } catch (error) {
      const status =
        error instanceof AxiosError ? error.response?.status : undefined
      if (status !== 400 && status !== 401 && status !== 403) throw error
      if (stillCurrent()) session.clear()
      return null
    }
  }

  function renewToken(loginId: string, rejectedToken: string) {
    const current = session.get()
    if (!current || loginOf(current) !== loginId) return Promise.resolve(null)
    if (current.accessToken !== rejectedToken)
      return Promise.resolve(current.accessToken)
    if (refreshing?.loginId === loginId) return refreshing.token
    const token = rotate(current, loginId).finally(() => {
      if (refreshing?.token === token) refreshing = null
    })
    refreshing = { loginId, token }
    return token
  }

  client.interceptors.request.use((config: RetriableConfig) => {
    assertCurrentLogin(config.loginId)
    const current = session.get()
    if (current && !publicPaths.includes(config.url ?? '')) {
      config.headers.set('Authorization', `Bearer ${current.accessToken}`)
      config.sentToken = current.accessToken
      config.loginId = current.loginId ?? current.refreshToken
    }
    return config
  })

  client.interceptors.response.use(
    (response) => {
      assertCurrentLogin((response.config as RetriableConfig).loginId)
      return response
    },
    async (error: unknown) => {
      if (
        !(error instanceof AxiosError) ||
        error.response?.headers['x-playground-latency-ms'] !== undefined ||
        !isRejectedSession(error.response?.status, error.response?.data)
      )
        throw error
      const config = error.config as RetriableConfig | undefined
      if (!config?.loginId || !config.sentToken) throw error
      assertCurrentLogin(config.loginId)
      if (config.retried) {
        if (session.get()?.accessToken === config.sentToken) session.clear()
        throw error
      }
      const token = await renewToken(config.loginId, config.sentToken)
      if (!token) throw error
      return client.request({ ...config, retried: true } as AxiosRequestConfig)
    }
  )

  function toWriteResult<T>(response: AxiosResponse<T>): WriteResult<T> {
    return { data: response.data, pending: response.status === 202 }
  }

  return {
    async postStream(url: string, body: unknown, signal: AbortSignal) {
      const current = session.get()
      const loginId = loginOf(current)
      const send = async (token?: string) => {
        assertCurrentLogin(loginId)
        const response = await fetch(`${baseURL}${url}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
          signal,
        })
        if (loginId && loginOf(session.get()) !== loginId) {
          void response.body?.cancel().catch(() => undefined)
          assertCurrentLogin(loginId)
        }
        return response
      }
      const response = await send(current?.accessToken)
      if (
        !loginId ||
        !current ||
        response.status !== 401 ||
        response.headers.has('x-playground-latency-ms') ||
        !isRejectedSession(
          response.status,
          await response
            .clone()
            .json()
            .catch(() => undefined)
        )
      )
        return response
      const token = await renewToken(loginId, current.accessToken)
      if (loginOf(session.get()) !== loginId) {
        void response.body?.cancel().catch(() => undefined)
        assertCurrentLogin(loginId)
      }
      if (!token) return response
      void response.body?.cancel().catch(() => undefined)
      return send(token)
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
    async getResult<T>(url: string) {
      return toWriteResult(await client.get<T>(url))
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

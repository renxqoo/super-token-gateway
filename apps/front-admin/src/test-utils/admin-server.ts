import {
  AxiosError,
  type AxiosAdapter,
  type AxiosRequestConfig,
  type AxiosResponse,
} from 'axios'
import { createHttp } from '@/api/http'
import { useAuthStore, type AdminSession } from '@/stores/auth-store'

export type AdminRequest = {
  method: string
  path: string
  params: Record<string, unknown>
  body: unknown
  withCredentials: boolean
  authorization: string | null
  signal?: AxiosRequestConfig['signal']
}

type Reply =
  | { status?: number; body: unknown; headers?: Record<string, string> }
  | 'network-error'
type Handler = (request: AdminRequest) => Reply | Promise<Reply>

const handlers = new Map<string, Handler>()
const requests: AdminRequest[] = []

const notFound: Handler = ({ method, path }) =>
  errorReply(404, 'not_found', `${method} ${path}`)

export function errorReply(status: number, code: string, message = code) {
  return { status, body: { error: { code, message } } }
}

const adapter: AxiosAdapter = async (config) => {
  const request: AdminRequest = {
    method: (config.method ?? 'get').toUpperCase(),
    path: config.url ?? '',
    params: (config.params ?? {}) as Record<string, unknown>,
    body:
      typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
    withCredentials: Boolean(config.withCredentials),
    authorization: (config.headers.get('Authorization') ?? null) as
      string | null,
    ...(config.signal ? { signal: config.signal } : {}),
  }
  requests.push(request)
  const handler = handlers.get(`${request.method} ${request.path}`) ?? notFound
  const reply = await handler(request)
  if (reply === 'network-error')
    throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, config)
  const status = reply.status ?? 200
  const response: AxiosResponse = {
    data: reply.body,
    status,
    statusText: '',
    headers: reply.headers ?? {},
    config,
  }
  if (config.validateStatus && !config.validateStatus(status))
    throw new AxiosError(
      `HTTP ${status}`,
      AxiosError.ERR_BAD_RESPONSE,
      config,
      null,
      response
    )
  return response
}

export const http = createHttp({
  baseURL: '/admin/v1',
  adapter,
  onUnauthorized: () => useAuthStore.getState().clear(),
})

export const testSession: AdminSession = {
  user: {
    id: '00000000-0000-4000-8000-00000000000a',
    email: 'admin@example.test',
    email_verified: true,
    name: 'Ada Admin',
    avatar_url: null,
    role: 'SUPER_ADMIN',
    disabled: false,
    created_at: '2026-12-01T00:00:00.000Z',
  },
  session: {
    id: '40000000-0000-4000-8000-00000000000a',
    audience: 'admin',
    expires_at: '2027-01-01T00:00:00.000Z',
    created_at: '2026-12-01T00:00:00.000Z',
  },
}

export const adminServer = {
  on(endpoint: string, handler: Handler) {
    handlers.set(endpoint, handler)
  },
  requestsTo(endpoint: string) {
    return requests.filter(
      ({ method, path }) => `${method} ${path}` === endpoint
    )
  },
  allRequests() {
    return [...requests]
  },
  reset() {
    handlers.clear()
    requests.length = 0
    useAuthStore.getState().reset()
  },
}

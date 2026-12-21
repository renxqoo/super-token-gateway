import {
  AxiosError,
  type AxiosAdapter,
  type AxiosRequestConfig,
  type AxiosResponse,
} from 'axios'
import { createHttp } from '@/api/http'
import { useAuthStore, type ClientSession } from '@/stores/auth-store'

type ClientRequest = {
  method: string
  path: string
  params: Record<string, unknown>
  body: unknown
  withCredentials: boolean
  signal?: AxiosRequestConfig['signal']
}

type Reply = { status?: number; body: unknown } | 'network-error'
type Handler = (request: ClientRequest) => Reply | Promise<Reply>

const handlers = new Map<string, Handler>()
const requests: ClientRequest[] = []

const notFound: Handler = ({ method, path }) => ({
  status: 404,
  body: { error: { code: 'not_found', message: `${method} ${path}` } },
})

const adapter: AxiosAdapter = async (config) => {
  const request: ClientRequest = {
    method: (config.method ?? 'get').toUpperCase(),
    path: config.url ?? '',
    params: (config.params ?? {}) as Record<string, unknown>,
    body:
      typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
    withCredentials: Boolean(config.withCredentials),
    ...(config.signal ? { signal: config.signal } : {}),
  }
  requests.push(request)
  const handler = handlers.get(`${request.method} ${request.path}`) ?? notFound
  const reply = await handler(request)
  if (reply === 'network-error') {
    throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, config)
  }
  const status = reply.status ?? 200
  const response: AxiosResponse = {
    data: reply.body,
    status,
    statusText: '',
    headers: {},
    config,
  }
  if (config.validateStatus && !config.validateStatus(status)) {
    throw new AxiosError(
      `HTTP ${status}`,
      AxiosError.ERR_BAD_RESPONSE,
      config,
      null,
      response
    )
  }
  return response
}

export const http = createHttp({
  baseURL: '/api/v1',
  adapter,
  onUnauthorized: () => useAuthStore.getState().clear(),
})

export const testSession: ClientSession = {
  user: {
    id: '10000000-0000-4000-8000-000000000001',
    email: 'dev@example.test',
    email_verified: true,
    name: 'Dev Alice',
    avatar_url: null,
    role: 'USER',
    disabled: false,
    created_at: '2026-12-01T00:00:00.000Z',
  },
  session: {
    id: '40000000-0000-4000-8000-000000000001',
    audience: 'client',
    expires_at: '2027-01-01T00:00:00.000Z',
    created_at: '2026-12-01T00:00:00.000Z',
  },
  oauthAccounts: [],
}

export const clientServer = {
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
  },
}

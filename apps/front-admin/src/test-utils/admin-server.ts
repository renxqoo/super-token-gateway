import { AxiosError, type AxiosAdapter, type AxiosResponse } from 'axios'
import { createHttp } from '@/api/http'
import { useAuthStore, type AdminSession } from '@/stores/auth-store'

type AdminRequest = {
  method: string
  path: string
  params: Record<string, unknown>
  body: unknown
  authorization: string | null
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
    authorization: (config.headers.get('Authorization') ?? null) as
      string | null,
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
  session: {
    get: () => useAuthStore.getState().session,
    set: (session) => useAuthStore.getState().setSession(session),
    clear: () => useAuthStore.getState().clear(),
  },
})

export const testSession: AdminSession = {
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  user: {
    id: '00000000-0000-4000-8000-00000000000a',
    email: 'admin@example.test',
    display_name: 'Ada Admin',
    is_platform_admin: true,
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
  reset() {
    handlers.clear()
    requests.length = 0
    useAuthStore.getState().clear()
  },
}

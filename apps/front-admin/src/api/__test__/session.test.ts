import {
  adminServer,
  errorReply,
  http,
  testSession,
} from '@/test-utils/admin-server'
import { beforeEach, describe, expect, it } from 'vitest'
import { useAuthStore } from '@/stores/auth-store'

const rotated = {
  user: testSession.user,
  session_id: 's-2',
  access_token: 'access-2',
  refresh_token: 'refresh-2',
  expires_at: '2030-01-01T00:00:00.000Z',
  refresh_expires_at: '2030-01-02T00:00:00.000Z',
}

const currentTokens = () => {
  const { session } = useAuthStore.getState()
  return session && [session.accessToken, session.refreshToken]
}

const acceptOnly = (token: string) =>
  function handle({ authorization }: { authorization: string | null }) {
    return authorization === `Bearer ${token}`
      ? { body: { ok: true } }
      : errorReply(401, 'unauthorized')
  }

describe('admin session', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('refreshes once for parallel expired requests and resends each of them', async () => {
    adminServer.on('GET /users', acceptOnly('access-2'))
    adminServer.on('GET /models', acceptOnly('access-2'))
    adminServer.on('POST /auth/refresh', () => ({ body: rotated }))

    const results = await Promise.all([http.get('/users'), http.get('/models')])

    expect(results).toEqual([{ ok: true }, { ok: true }])
    const refreshes = adminServer.requestsTo('POST /auth/refresh')
    expect(refreshes).toHaveLength(1)
    expect(refreshes[0].body).toEqual({ refresh_token: 'refresh-1' })
    expect(refreshes[0].authorization).toBeNull()
    expect(currentTokens()).toEqual(['access-2', 'refresh-2'])
  })

  it('resends an expired write with the same JSON body', async () => {
    const body = { amount_decimal: '1.50', external_ref: 'topup-1' }
    adminServer.on('POST /topups', acceptOnly('access-2'))
    adminServer.on('POST /auth/refresh', () => ({ body: rotated }))

    await http.post('/topups', body)

    expect(
      adminServer.requestsTo('POST /topups').map((sent) => sent.body)
    ).toEqual([body, body])
  })

  it.each([
    ['/auth/login', errorReply(401, 'invalid_credentials')],
    ['/auth/change-password', errorReply(400, 'invalid_password')],
  ])('does not refresh when %s rejects a password', async (path, reply) => {
    adminServer.on(`POST ${path}`, () => reply)

    await expect(http.post(path, {})).rejects.toMatchObject({
      response: { status: reply.status },
    })

    expect(adminServer.requestsTo('POST /auth/refresh')).toHaveLength(0)
    expect(currentTokens()).toEqual(['access-1', 'refresh-1'])
  })

  it('ends the session when the refresh token is rejected', async () => {
    adminServer.on('GET /users', () => errorReply(401, 'unauthorized'))
    adminServer.on('POST /auth/refresh', () =>
      errorReply(401, 'invalid_refresh_token')
    )

    await expect(http.get('/users')).rejects.toMatchObject({
      response: { status: 401 },
    })

    expect(currentTokens()).toBeNull()
    expect(adminServer.requestsTo('GET /users')).toHaveLength(1)
  })

  it.each([
    ['the network fails', 'network-error' as const],
    ['the server returns 503', errorReply(503, 'unavailable')],
  ])('keeps the session when %s during refresh', async (_label, reply) => {
    adminServer.on('GET /users', () => errorReply(401, 'unauthorized'))
    adminServer.on('POST /auth/refresh', () => reply)

    await expect(http.get('/users')).rejects.toThrow()

    expect(currentTokens()).toEqual(['access-1', 'refresh-1'])
  })

  it('ends the session after one resend when the new token is also rejected', async () => {
    adminServer.on('GET /users', () => errorReply(401, 'unauthorized'))
    adminServer.on('POST /auth/refresh', () => ({ body: rotated }))

    await expect(http.get('/users')).rejects.toMatchObject({
      response: { status: 401 },
    })

    expect(adminServer.requestsTo('GET /users')).toHaveLength(2)
    expect(adminServer.requestsTo('POST /auth/refresh')).toHaveLength(1)
    expect(currentTokens()).toBeNull()
  })

  it('does not restore a session that was signed out during refresh', async () => {
    adminServer.on('GET /users', () => errorReply(401, 'unauthorized'))
    adminServer.on('POST /auth/refresh', () => {
      useAuthStore.getState().clear()
      return { body: rotated }
    })

    await expect(http.get('/users')).rejects.toMatchObject({
      response: { status: 401 },
    })

    expect(currentTokens()).toBeNull()
    expect(adminServer.requestsTo('GET /users')).toHaveLength(1)
  })

  it('never resends a write whose outcome is unknown', async () => {
    adminServer.on('POST /topups', () => 'network-error')

    await expect(http.post('/topups', {})).rejects.toThrow()

    expect(adminServer.requestsTo('POST /topups')).toHaveLength(1)
  })

  it('reports HTTP 202 as pending and HTTP 200 as finished', async () => {
    adminServer.on('POST /slow', () => ({ status: 202, body: { id: 'a' } }))
    adminServer.on('POST /fast', () => ({ status: 200, body: { id: 'b' } }))

    expect(await http.post('/slow', {})).toEqual({
      data: { id: 'a' },
      pending: true,
    })
    expect(await http.post('/fast', {})).toEqual({
      data: { id: 'b' },
      pending: false,
    })
  })

  it('omits empty filters and keeps zero', async () => {
    adminServer.on('GET /holds', () => ({ body: {} }))

    await http.get('/holds', {
      state: '',
      account: undefined,
      cursor: null,
      offset: 0,
    })

    expect(adminServer.requestsTo('GET /holds')[0].params).toEqual({
      offset: 0,
    })
  })
})

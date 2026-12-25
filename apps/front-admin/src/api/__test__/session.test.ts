import { authApi, opsApi } from '@/api'
import { adminServer, errorReply, testSession } from '@/test-utils/admin-server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('admin cookie session and HTTP client', () => {
  beforeEach(() => {
    adminServer.reset()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('sends withCredentials=true without bearer headers or browser token storage', async () => {
    adminServer.on('POST /auth/login', () => ({
      body: { user: testSession.user, session: testSession.session },
    }))
    adminServer.on('GET /settings', () => ({
      body: { settings: { default_settlement_currency: 'USD' } },
    }))

    const loginRes = await authApi.login({
      email: 'admin@example.test',
      password: 'password123',
    })
    useAuthStore.getState().setSession({
      user: loginRes.data.user,
      session: loginRes.data.session,
    })

    await opsApi.getSettings()

    const loginReqs = adminServer.requestsTo('POST /auth/login')
    const settingsReqs = adminServer.requestsTo('GET /settings')
    expect(loginReqs).toHaveLength(1)
    expect(loginReqs[0]?.withCredentials).toBe(true)
    expect(loginReqs[0]?.authorization).toBeNull()
    expect(settingsReqs).toHaveLength(1)
    expect(settingsReqs[0]?.withCredentials).toBe(true)
    expect(settingsReqs[0]?.authorization).toBeNull()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('deduplicates concurrent GET /auth/me hydration calls', async () => {
    let resolveMe!: (value: { body: unknown }) => void
    adminServer.on(
      'GET /auth/me',
      () =>
        new Promise((resolve) => {
          resolveMe = resolve
        })
    )

    const p1 = authApi.ensureSession()
    const p2 = authApi.ensureSession()
    resolveMe({
      body: { user: testSession.user, session: testSession.session },
    })

    const [s1, s2] = await Promise.all([p1, p2])
    expect(s1?.user.email).toBe(testSession.user.email)
    expect(s2?.session.id).toBe(testSession.session.id)
    expect(adminServer.requestsTo('GET /auth/me')).toHaveLength(1)
  })

  it('clears the in-memory session when a protected API returns 401 unauthorized', async () => {
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /settings', () =>
      errorReply(401, 'unauthorized', 'Session expired')
    )

    await expect(opsApi.getSettings()).rejects.toThrow()
    expect(useAuthStore.getState().session).toBeNull()
  })
})

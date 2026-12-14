import { adminServer, errorReply, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

async function submitCredentials(
  path = '/users?page=2',
  identifier = 'admin@example.test'
) {
  const app = await renderApp(path)
  await userEvent.fill(app.screen.getByLabelText('邮箱或用户名'), identifier)
  await userEvent.fill(
    app.screen.getByLabelText('密码', { exact: true }),
    'secret-password'
  )
  await userEvent.click(app.screen.getByRole('button', { name: '登录' }))
  return app
}

describe('signing in', () => {
  beforeEach(() => adminServer.reset())

  it('returns to the protected page that was originally requested', async () => {
    adminServer.on('POST /auth/login', () => ({
      body: {
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        user: testSession.user,
      },
    }))
    adminServer.on('GET /users', () => ({ body: { items: [], total: 0 } }))
    const { screen, router } = await submitCredentials()

    await expect
      .element(screen.getByRole('heading', { name: '用户与邀请', exact: true }))
      .toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/users')
    expect(router.state.location.search).toMatchObject({ page: 2 })
    expect(useAuthStore.getState().session).toMatchObject({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
    })
  })

  it.each([
    ['omega', 'alpha'],
    ['[123]', 'null'],
  ])(
    'symptom: signing in converts duplicate directory filters %s and %s into a literal search',
    async (first, second) => {
      adminServer.on('POST /auth/login', () => ({
        body: {
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          user: testSession.user,
        },
      }))
      adminServer.on('GET /users', () => ({ body: { items: [], total: 0 } }))
      const query = new URLSearchParams([
        ['search', first],
        ['search', second],
        ['page', '2'],
      ])
      const { router } = await submitCredentials(`/users?${query}`)
      await expect
        .poll(() => adminServer.requestsTo('GET /users').length)
        .toBe(1)
      expect(router.state.location.pathname).toBe('/users')
      const params = adminServer.requestsTo('GET /users')[0]?.params
      expect(params?.search).toBeUndefined()
      expect(params?.offset).toBe(20)
    }
  )

  it('stays signed out and explains rejected credentials', async () => {
    adminServer.on('POST /auth/login', () =>
      errorReply(401, 'invalid_credentials')
    )
    const { screen, router } = await submitCredentials()

    await expect
      .element(screen.getByText('邮箱/用户名或密码错误'))
      .toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/sign-in')
    expect(useAuthStore.getState().session).toBeNull()
    expect(adminServer.requestsTo('POST /auth/refresh')).toHaveLength(0)
  })

  it('allows signing in with a legacy username without an @ sign', async () => {
    adminServer.on('POST /auth/login', ({ body }) => ({
      body: {
        access_token: 'username-access',
        refresh_token: 'username-refresh',
        user: {
          ...testSession.user,
          email: `${(body as { email: string }).email}@example.test`,
        },
      },
    }))
    adminServer.on('GET /users', () => ({ body: { items: [], total: 0 } }))
    await submitCredentials('/users', 'admin')

    expect(adminServer.requestsTo('POST /auth/login')[0]?.body).toEqual({
      email: 'admin',
      password: 'secret-password',
    })
    expect(useAuthStore.getState().session?.accessToken).toBe('username-access')
  })
})

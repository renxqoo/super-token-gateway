import { adminServer, errorReply, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

async function submitCredentials() {
  const app = await renderApp('/users?page=2')
  await userEvent.fill(app.screen.getByLabelText('邮箱'), 'admin@example.test')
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

  it('stays signed out and explains rejected credentials', async () => {
    adminServer.on('POST /auth/login', () =>
      errorReply(401, 'invalid_credentials')
    )
    const { screen, router } = await submitCredentials()

    await expect.element(screen.getByText('邮箱或密码错误')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/sign-in')
    expect(useAuthStore.getState().session).toBeNull()
    expect(adminServer.requestsTo('POST /auth/refresh')).toHaveLength(0)
  })
})

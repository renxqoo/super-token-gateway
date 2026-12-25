import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore, type AdminUser } from '@/stores/auth-store'
import { EditUserDialog } from '../user-dialogs'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const targetUser: AdminUser = {
  id: '93000000-0000-4000-8000-000000000001',
  email: 'dev@acme.test',
  email_verified: true,
  name: 'Dev User',
  avatar_url: null,
  role: 'USER',
  disabled: false,
  created_at: '2026-12-01T00:00:00.000Z',
}

describe('Users regressions (P1 #12 admin-user-detail invalidation)', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('symptom: P1 #12 EditUserDialog invalidates admin-user-detail after updating user', async () => {
    adminServer.on(`PATCH /users/${targetUser.id}`, () => ({
      body: { user: { ...targetUser, name: 'Updated Dev' } },
    }))

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <EditUserDialog user={targetUser} onClose={vi.fn()} />
      </QueryClientProvider>
    )

    await userEvent.clear(screen.getByLabelText('名称'))
    await userEvent.fill(screen.getByLabelText('名称'), 'Updated Dev')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    await vi.waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ['admin-user-detail'],
      })
    )
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['admin-users'] })
  })

  it('symptom: P1 #12 UsersPage disable mutation invalidates admin-user-detail so user detail sheet reflects updated status and 0 active sessions', async () => {
    let disabled = false
    adminServer.on('GET /quickstart/status', () => ({
      body: {
        initialized: true,
        has_super_admin: true,
        has_channel: true,
        has_model: true,
      },
    }))
    adminServer.on('GET /users', () => ({
      body: {
        items: [{ ...targetUser, disabled }],
        next_cursor: null,
        total: 1,
      },
    }))
    adminServer.on(`GET /users/${targetUser.id}/detail`, () => ({
      body: {
        user: { ...targetUser, disabled },
        has_password: true,
        memberships: [],
        oauth_accounts: [],
        active_sessions_count: disabled ? 0 : 2,
        active_sessions: [],
      },
    }))
    adminServer.on(`PATCH /users/${targetUser.id}`, () => {
      disabled = true
      return { body: { user: { ...targetUser, disabled: true } } }
    })

    const { screen } = await renderApp('/users')

    await expect.element(screen.getByText('dev@acme.test')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '详情' }))
    await expect.element(screen.getByText('2', { exact: true })).toBeVisible()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(screen.getByRole('button', { name: '停用' }))
    await userEvent.click(
      screen.getByRole('button', { name: '确认停用并吊销' })
    )
    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(`PATCH /users/${targetUser.id}`)
      ).toHaveLength(1)
    )

    await userEvent.click(screen.getByRole('button', { name: '详情' }))
    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(`GET /users/${targetUser.id}/detail`).length
      ).toBeGreaterThanOrEqual(2)
    )
    await expect.element(screen.getByText('0', { exact: true })).toBeVisible()
  })
})

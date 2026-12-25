import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { Toaster } from '@gateway/console-ui/ui/sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { SignOutDialog } from '../sign-out-dialog'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

async function signOut() {
  const screen = await render(
    <QueryClientProvider client={new QueryClient()}>
      <SignOutDialog open onOpenChange={vi.fn()} />
      <Toaster />
    </QueryClientProvider>
  )
  await userEvent.click(screen.getByRole('button', { name: '退出登录' }))
  return screen
}

describe('SignOutDialog', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('revokes the cookie session before clearing this tab without sending bearer tokens', async () => {
    adminServer.on('POST /auth/logout', () => ({ body: { ok: true } }))
    await signOut()

    await expect.poll(() => useAuthStore.getState().session).toBeNull()
    expect(adminServer.requestsTo('POST /auth/logout')).toMatchObject([
      { withCredentials: true, authorization: null },
    ])
  })

  it('clears this tab and warns when the server cannot be reached', async () => {
    adminServer.on('POST /auth/logout', () => 'network-error')
    const screen = await signOut()

    await expect.poll(() => useAuthStore.getState().session).toBeNull()
    await expect
      .element(screen.getByText('已退出此标签页，但未能确认服务端会话已注销'))
      .toBeInTheDocument()
  })
})

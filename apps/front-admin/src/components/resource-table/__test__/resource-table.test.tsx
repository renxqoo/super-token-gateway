import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const accountId = '88888888-8888-4888-8888-888888888888'

describe('ResourceTable', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /finance/charges', () => ({
      body: { items: [], total: 100 },
    }))
  })

  it('restores the page and filters from the URL', async () => {
    await renderApp(
      `/charges?page=3&pageSize=20&billing_account_id=${accountId}`
    )

    await expect
      .poll(() => adminServer.requestsTo('GET /finance/charges').at(-1)?.params)
      .toMatchObject({
        billing_account_id: accountId,
        offset: 40,
      })
  })

  it('returns to the first page when a filter changes', async () => {
    const { screen, router } = await renderApp('/charges?page=3&pageSize=20')
    await userEvent.click(screen.getByLabelText('计费账户'))
    await userEvent.fill(screen.getByPlaceholder('搜索或直接输入'), accountId)
    await userEvent.click(
      screen.getByRole('option', { name: `使用“${accountId}”` })
    )
    await userEvent.click(screen.getByRole('button', { name: '查询' }))

    await expect
      .poll(() => adminServer.requestsTo('GET /finance/charges').at(-1)?.params)
      .toMatchObject({ billing_account_id: accountId, offset: 0 })
    expect(router.state.location.search).toMatchObject({
      billing_account_id: accountId,
      pageSize: 20,
    })
    expect(router.state.location.search).not.toHaveProperty('page', 3)
  })

  it('requests the following rows without losing the active filter', async () => {
    const { screen } = await renderApp(
      `/charges?pageSize=20&billing_account_id=${accountId}`
    )
    await userEvent.click(screen.getByRole('button', { name: '下一页' }))

    await expect
      .poll(() => adminServer.requestsTo('GET /finance/charges').at(-1)?.params)
      .toMatchObject({
        billing_account_id: accountId,
        offset: 20,
      })
  })
})

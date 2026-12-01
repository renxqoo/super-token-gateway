import { adminServer, testSession } from '@/test-utils/admin-server'
import { pricingTemplate } from '@/test-utils/pricing-template'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

beforeEach(() => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
})

it('warns that a price version is outdated when its template has an unsynced update', async () => {
  adminServer.on('GET /pricing-templates', () => ({
    body: {
      items: [
        pricingTemplate({
          id: '20000000-0000-4000-8000-000000000001',
          name: '已同步价',
          side: 'CUSTOMER',
          currentPriceVersionId: '30000000-0000-4000-8000-000000000001',
        }),
        pricingTemplate({
          id: '20000000-0000-4000-8000-000000000002',
          name: '未同步价',
          side: 'CUSTOMER',
          currentPriceVersionId: '30000000-0000-4000-8000-000000000002',
          desiredRevision: 2,
          syncedRevision: 1,
          syncStatus: 'FAILED',
        }),
      ],
    },
  }))
  const { screen } = await renderApp('/model-onboarding')
  await userEvent.click(screen.getByLabelText('客户价格版本'))

  await expect
    .element(screen.getByRole('option', { name: /未同步价.*旧价格/ }))
    .toBeInTheDocument()
  await expect
    .element(screen.getByRole('option', { name: /已同步价/ }))
    .not.toHaveTextContent('旧价格')
})

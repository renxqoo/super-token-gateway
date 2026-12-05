import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { expect, it, vi } from 'vitest'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

it('symptom: the overview shows zero configured channels when the router has no observations', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  adminServer.on('GET /channels/health', () => ({
    body: { channels: [], total_channels: 10 },
  }))
  adminServer.on('GET /gateway/health', () => ({ body: { ok: true } }))
  adminServer.on('GET /sync/organizations', () => ({ body: { pending: 0 } }))
  adminServer.on('GET /analytics/timeseries', () => ({ body: { items: [] } }))
  adminServer.on('GET /finance/summary', () => ({ body: { by_currency: [] } }))
  adminServer.on('GET /billing-accounts', () => ({ body: { items: [] } }))
  adminServer.on('GET /channels', () => ({ body: { items: [] } }))

  const { screen } = await renderApp('/')
  const detailLink = screen.getByRole('link', {
    name: /共 \d+ 个渠道，查看详情/,
  })
  await expect
    .element(detailLink, { timeout: 2500 })
    .toHaveTextContent('共 10 个渠道，查看详情')
})

it.each([{ currencies: ['EUR'] }, { currencies: ['EUR', 'USD'] }])(
  'marks cost and margin as pending without conversion rates for $currencies',
  async ({ currencies }) => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /finance/summary', () => ({
      body: {
        by_currency: [
          {
            currency: 'PTS',
            customer_billed_atoms: '0',
            net_customer_revenue_atoms: '0',
            supplier_cost_atoms: null,
            gross_margin_atoms: null,
            unconverted_supplier_currencies: currencies,
            charge_count: 1,
            moderation_absorbed_count: 0,
          },
        ],
        by_billing_account: [],
        by_model: [],
        by_channel: [],
      },
    }))
    for (const path of [
      '/billing-accounts',
      '/channels',
      '/analytics/timeseries',
    ]) {
      adminServer.on('GET ' + path, () => ({ body: { items: [] } }))
    }
    adminServer.on('GET /channels/health', () => ({ body: { channels: [] } }))
    adminServer.on('GET /gateway/health', () => ({ body: { ok: true } }))
    adminServer.on('GET /sync/organizations', () => ({ body: { pending: 0 } }))
    const { screen } = await renderApp('/')
    await expect
      .element(screen.getByText('待折算', { exact: true }).nth(1), {
        timeout: 1500,
      })
      .toBeVisible()
    await expect
      .element(
        screen.getByText('缺少汇率（' + currencies.join('、') + '）', {
          exact: true,
        })
      )
      .toBeVisible()
  }
)

import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type Transaction } from '@/api/finance'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

it('filters existing transactions by a visible currency outside the directory', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  adminServer.on('GET /currencies', () => ({
    body: { items: [{ code: 'EUR', name: '欧元', symbol: '€' }] },
  }))
  const transaction: Transaction = {
    id: 'historical-transaction',
    side: 'SUPPLIER',
    entity_id: 'supplier',
    billing_account_id: null,
    charge_id: null,
    account_id: null,
    kind: 'RECHARGE',
    external_ref: 'fixture-historical-recharge',
    amount_atoms: '1000000000000000000',
    currency: 'GBP',
    reason: 'Bank transfer',
    payload: {},
    receipt: {},
    created_at: '2026-12-01T00:00:00.000Z',
  }
  const endpoint = 'GET /finance/transactions'
  adminServer.on(endpoint, () => ({ body: { items: [transaction] } }))

  const { screen } = await renderApp('/transactions')
  await expect.element(screen.getByText(transaction.external_ref)).toBeVisible()
  await userEvent.click(screen.getByLabelText('币种', { exact: true }))
  await userEvent.fill(screen.getByPlaceholder('搜索'), 'gbp')
  await userEvent.click(
    screen.getByRole('option', { name: 'GBP', exact: true })
  )
  await userEvent.click(
    screen.getByRole('button', { name: '查询', exact: true })
  )
  await vi.waitFor(() =>
    expect(adminServer.requestsTo(endpoint).at(-1)?.params.currency).toBe('GBP')
  )
})

import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type ChargeSettlementBasis } from '@/api/finance'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const requestId = '77777777-7777-4777-8777-777777777771'
const charge = {
  id: '77777777-7777-4777-8777-777777777772',
  request_id: requestId,
  currency: 'USD',
  supplier_currency: 'USD',
  model: 'cache-demo',
  operation: 'responses',
  outcome: 'SETTLED',
  created_at: '2026-12-12T00:00:00.000Z',
  customer_atoms: '312840000000000',
  funded_atoms: '312840000000000',
  debt_atoms: '0',
  refunded_atoms: '0',
  net_revenue_atoms: '312840000000000',
  supplier_cost_atoms: '312840000000000',
  gross_margin_atoms: '0',
}
const observed: ChargeSettlementBasis = {
  customer: 'observed',
  supplier: 'observed',
  estimated_dimensions: [],
}
const meteredUsage = {
  input_tokens: '8',
  output_tokens: '9',
  cached_input_tokens: '193',
  cache_write_tokens: '255',
  cache_write_5m_tokens: '255',
  cache_write_1h_tokens: '0',
}
const estimated = (
  dimension: 'input_tokens' | 'output_tokens'
): ChargeSettlementBasis => ({
  customer: 'request_completion',
  supplier: 'estimated',
  estimated_dimensions: [dimension],
})

beforeEach(() => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
})

it('shows observed settlement and counts cache writes once in the fee list detail drawer', async () => {
  adminServer.on('GET /finance/charges', () => ({
    body: {
      items: [{ ...charge, settlement_basis: observed, usage: meteredUsage }],
      total: 1,
    },
  }))
  const { screen } = await renderApp('/finance/flows?tab=charges')
  await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
  await userEvent.click(screen.getByRole('menuitem', { name: '查看详情' }))
  const dialog = screen.getByRole('dialog', { name: '费用详情' })
  await expect
    .element(dialog.getByText('上游或协议计量', { exact: true }))
    .toBeVisible()
  await expect.element(dialog.getByText(/^42\.3%/)).toBeVisible()
  await expect
    .element(dialog.getByText('（193 / 456 Token）', { exact: true }))
    .toBeVisible()
})

it.each([
  {
    name: 'input estimation',
    usage: meteredUsage,
    basis: estimated('input_tokens'),
    rate: '约 42.3%',
  },
  {
    name: 'output estimation',
    usage: meteredUsage,
    basis: estimated('output_tokens'),
    rate: '42.3%',
  },
  {
    name: 'historical estimation with unrecorded dimensions',
    usage: meteredUsage,
    basis: { ...estimated('input_tokens'), estimated_dimensions: null },
    rate: '约 42.3%',
  },
  {
    name: 'explicit zero hits',
    usage: { input_tokens: '8', cached_input_tokens: '0' },
    basis: observed,
    rate: '0%',
  },
  {
    name: 'missing hit evidence',
    usage: { input_tokens: '8' },
    basis: null,
    rate: '—',
  },
  {
    name: 'zero total input',
    usage: { input_tokens: '0', cached_input_tokens: '0' },
    basis: observed,
    rate: '—',
  },
  {
    name: 'only cache write partitions',
    usage: {
      input_tokens: '8',
      cached_input_tokens: '16',
      cache_write_5m_tokens: '8',
      cache_write_1h_tokens: '8',
    },
    basis: observed,
    rate: '40%',
  },
  {
    name: 'incomplete cache write partition',
    usage: {
      input_tokens: '8',
      cached_input_tokens: '16',
      cache_write_5m_tokens: '8',
    },
    basis: observed,
    rate: '—',
  },
])(
  'computes the displayed rate from the settled usage for $name',
  async ({ usage, basis, rate }) => {
    adminServer.on(`GET /finance/requests/${requestId}`, () => ({
      body: {
        hold: null,
        charge: { ...charge, usage, settlement_basis: basis },
        entries: [],
      },
    }))
    const { screen } = await renderApp(`/requests/${requestId}`)
    const label = screen.getByText('输入缓存命中率', { exact: true })
    await expect.element(label).toBeVisible()
    expect(label.element().nextElementSibling?.textContent?.trim()).toMatch(
      new RegExp(`^${rate.replace('.', '\\.')}($|\\s*（)`)
    )
    if (basis === null) {
      await expect
        .element(screen.getByText('未记录', { exact: true }))
        .toBeVisible()
    } else if (basis.supplier === 'estimated') {
      await expect
        .element(screen.getByText('客户费用 · 按次', { exact: true }))
        .toBeVisible()
      await expect
        .element(screen.getByText('上游成本 · 含估算用量', { exact: true }))
        .toBeVisible()
    }
  }
)

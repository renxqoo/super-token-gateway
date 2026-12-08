import { adminServer, testSession } from '@/test-utils/admin-server'
import { pricingTemplate } from '@/test-utils/pricing-template'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const templateId = '20000000-0000-4000-8000-000000000001'
const outdatedPriceId = '30000000-0000-4000-8000-000000000001'

const override = {
  id: '40000000-0000-4000-8000-000000000001',
  billingAccountId: '50000000-0000-4000-8000-000000000001',
  modelName: 'demo-chat',
  operation: 'chat',
  overrideKind: 'EXACT_PRICE',
  billingPriceId: outdatedPriceId,
  multiplierNumerator: null,
  multiplierDenominator: null,
  enabled: true,
  desiredRevision: 1,
  syncedRevision: 1,
  syncStatus: 'SYNCED',
  lastSyncError: null,
}

async function savedBody(endpoint: string) {
  await vi.waitFor(() =>
    expect(adminServer.requestsTo(endpoint)).toHaveLength(1)
  )
  return adminServer.requestsTo(endpoint)[0].body
}

async function editOverride() {
  const { screen } = await renderApp('/pricing-overrides')
  await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
  await userEvent.click(screen.getByRole('menuitem', { name: '编辑' }))
  return screen
}

describe('exact customer prices', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /pricing-overrides', () => ({
      body: { items: [override] },
    }))
    adminServer.on('GET /pricing-templates', () => ({
      body: {
        items: [
          pricingTemplate({
            id: templateId,
            name: '客户价',
            side: 'CUSTOMER',
            currentPriceVersionId: outdatedPriceId,
            desiredRevision: 2,
            syncedRevision: 1,
            syncStatus: 'FAILED',
          }),
        ],
      },
    }))
    adminServer.on('PUT /pricing-overrides', () => ({ body: override }))
  })

  it('does not save the outdated price of a template whose latest price is not synced', async () => {
    const screen = await editOverride()
    await userEvent.click(screen.getByLabelText(/^客户价格/))
    await userEvent.click(
      screen.getByRole('option', { name: '客户价（USD）', exact: true })
    )
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    const body = await savedBody('PUT /pricing-overrides')
    expect(body).toMatchObject({ billing_template_id: templateId })
    expect(body).not.toHaveProperty('billing_price_id')
  })

  it('resends the saved price version when only other settings change', async () => {
    const screen = await editOverride()
    await userEvent.click(screen.getByLabelText('启用规则'))
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    const body = await savedBody('PUT /pricing-overrides')
    expect(body).toMatchObject({
      billing_price_id: outdatedPriceId,
      enabled: false,
    })
    expect(body).not.toHaveProperty('billing_template_id')
  })
})

it('edits the price multiplier as a percentage and sends the exact ratio', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  const discounted = {
    ...override,
    overrideKind: 'MULTIPLIER',
    billingPriceId: null,
    multiplierNumerator: '9',
    multiplierDenominator: '10',
  }
  adminServer.on('GET /pricing-overrides', () => ({
    body: { items: [discounted] },
  }))
  adminServer.on('PUT /pricing-overrides', () => ({ body: discounted }))

  const screen = await editOverride()
  const dialog = screen.getByRole('dialog', { name: '编辑客户专属价' })
  const percentage = dialog.getByLabelText('价格倍率')
  await expect.element(percentage).toHaveValue('90')
  await userEvent.fill(percentage, '88.5%')
  await expect
    .element(dialog.getByText('%', { exact: true }))
    .not.toBeInTheDocument()
  await userEvent.click(dialog.getByRole('button', { name: '保存' }))

  expect(await savedBody('PUT /pricing-overrides')).toMatchObject({
    override_kind: 'MULTIPLIER',
    multiplier_numerator: '177',
    multiplier_denominator: '200',
  })
})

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

const channelId = '10000000-0000-4000-8000-000000000001'
const routeId = '10000000-0000-4000-8000-000000000002'
const customerTemplateId = '20000000-0000-4000-8000-000000000001'
const supplierTemplateId = '20000000-0000-4000-8000-000000000002'
const unsyncedTemplateId = '20000000-0000-4000-8000-000000000003'
const outdatedCustomerPriceId = '30000000-0000-4000-8000-000000000001'
const boundSupplierPriceId = '30000000-0000-4000-8000-000000000002'
const typedPriceId = '30000000-0000-4000-8000-000000000003'

const route = {
  id: routeId,
  modelName: 'demo-chat',
  channelId,
  upstreamModel: 'upstream-existing',
  operationAllowlist: ['chat'],
  effectiveOperations: ['chat'],
  priority: 0,
  weight: 1,
  billingPriceId: outdatedCustomerPriceId,
  costVersionId: boundSupplierPriceId,
  requestPolicy: {},
  adapterOverrides: {},
  retryPolicy: {},
  enabled: true,
  pendingReleaseId: null,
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

async function openNewRoute() {
  const { screen } = await renderApp('/model-routes')
  const choose = async (label: RegExp, option: string) => {
    await userEvent.click(screen.getByLabelText(label))
    await userEvent.click(
      screen.getByRole('option', { name: option, exact: true })
    )
  }
  await userEvent.click(screen.getByRole('button', { name: '新建路由' }))
  await choose(/^模型$/, 'Demo（demo-chat）')
  await choose(/^渠道$/, 'primary')
  await userEvent.fill(screen.getByLabelText('上游模型名称'), 'upstream-new')
  const save = () =>
    userEvent.click(screen.getByRole('button', { name: '保存' }))
  return { screen, choose, save }
}

async function openExistingRoute() {
  const { screen } = await renderApp('/model-routes')
  await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
  await userEvent.click(screen.getByRole('menuitem', { name: '编辑' }))
  const save = () =>
    userEvent.click(screen.getByRole('button', { name: '保存' }))
  return { screen, save }
}

describe('route prices', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /models', () => ({
      body: {
        items: [
          {
            name: 'demo-chat',
            displayName: 'Demo',
            operations: ['chat', 'embeddings'],
          },
        ],
      },
    }))
    adminServer.on('GET /channels', () => ({
      body: { items: [{ id: channelId, name: 'primary' }] },
    }))
    adminServer.on('GET /routes', () => ({ body: { items: [route] } }))
    adminServer.on('GET /pricing-templates', () => ({
      body: {
        items: [
          pricingTemplate({
            id: customerTemplateId,
            name: '客户价',
            side: 'CUSTOMER',
            currentPriceVersionId: outdatedCustomerPriceId,
            desiredRevision: 2,
            syncedRevision: 1,
            syncStatus: 'FAILED',
          }),
          pricingTemplate({
            id: supplierTemplateId,
            name: '成本价',
            side: 'SUPPLIER',
            currentPriceVersionId: boundSupplierPriceId,
          }),
          pricingTemplate({
            id: unsyncedTemplateId,
            name: '新成本价',
            side: 'SUPPLIER',
            currentPriceVersionId: null,
            syncedRevision: 0,
            syncStatus: 'FAILED',
          }),
        ],
      },
    }))
    adminServer.on('POST /routes', () => ({ status: 201, body: route }))
    adminServer.on(`PATCH /routes/${routeId}`, () => ({ body: route }))
  })

  it('does not bind a new route to the outdated price of a template whose latest price is not synced', async () => {
    const { choose, save } = await openNewRoute()
    await choose(/^客户价格/, '客户价（USD）')
    await choose(/^上游成本/, '成本价（USD）')
    await save()

    const body = await savedBody('POST /routes')
    expect(body).toMatchObject({
      billing_template_id: customerTemplateId,
      cost_template_id: supplierTemplateId,
    })
    expect(body).not.toHaveProperty('billing_price_id')
    expect(body).not.toHaveProperty('cost_version_id')
  })

  it('can use a template that has never been synced', async () => {
    const { choose, save } = await openNewRoute()
    await choose(/^客户价格/, '客户价（USD）')
    await choose(/^上游成本/, '新成本价（USD）')
    await save()

    const body = await savedBody('POST /routes')
    expect(body).toMatchObject({
      cost_template_id: unsyncedTemplateId,
      operation_allowlist: null,
    })
  })

  it('only offers the model operations when restricting a route', async () => {
    const { screen, choose, save } = await openNewRoute()
    await choose(/^客户价格/, '客户价（USD）')
    await choose(/^上游成本/, '成本价（USD）')
    await userEvent.click(
      screen.getByRole('switch', { name: '继承模型开放的 API' })
    )
    await userEvent.click(screen.getByLabelText('允许的 API'))
    await expect
      .element(screen.getByRole('option', { name: 'rerank', exact: true }))
      .not.toBeInTheDocument()
    await userEvent.click(
      screen.getByRole('option', { name: 'embeddings', exact: true })
    )
    await userEvent.keyboard('{Escape}')
    await save()
    expect(await savedBody('POST /routes')).toMatchObject({
      operation_allowlist: ['embeddings'],
    })
  })

  it('clears an explicit allowlist when changing its route back to model inheritance', async () => {
    const { screen, save } = await openExistingRoute()
    await userEvent.click(
      screen.getByRole('switch', { name: '继承模型开放的 API' })
    )
    await save()
    expect(await savedBody(`PATCH /routes/${routeId}`)).toMatchObject({
      operation_allowlist: null,
    })
  })

  it('sends a typed ID as a specific price version', async () => {
    const { screen, choose, save } = await openNewRoute()
    await userEvent.click(screen.getByLabelText(/^客户价格/))
    await userEvent.fill(
      screen.getByPlaceholder('搜索或直接输入'),
      typedPriceId
    )
    await userEvent.click(
      screen.getByRole('option', { name: `使用“${typedPriceId}”` })
    )
    await choose(/^上游成本/, '成本价（USD）')
    await save()

    const body = await savedBody('POST /routes')
    expect(body).toMatchObject({ billing_price_id: typedPriceId })
    expect(body).not.toHaveProperty('billing_template_id')
  })

  it('leaves both prices alone when only other route settings change', async () => {
    const { screen, save } = await openExistingRoute()
    await userEvent.fill(screen.getByLabelText('权重'), '3')
    await save()

    const body = await savedBody(`PATCH /routes/${routeId}`)
    expect(body).toMatchObject({ weight: 3, expected_revision: 1 })
    for (const field of [
      'billing_price_id',
      'billing_template_id',
      'cost_version_id',
      'cost_template_id',
    ])
      expect(body).not.toHaveProperty(field)
  })

  it('updates an existing route to the latest price of its template', async () => {
    const { screen, save } = await openExistingRoute()
    await userEvent.click(screen.getByLabelText(/^客户价格/))
    await userEvent.click(
      screen.getByRole('option', { name: '客户价（USD）', exact: true })
    )
    await save()

    const body = await savedBody(`PATCH /routes/${routeId}`)
    expect(body).toMatchObject({ billing_template_id: customerTemplateId })
    expect(body).not.toHaveProperty('billing_price_id')
    expect(body).not.toHaveProperty('cost_version_id')
  })
})

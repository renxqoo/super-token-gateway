import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('Community Pricing Catalog Sync UI', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('previews diff rows from community catalog and applies selected entries atomically', async () => {
    const modelId = '77777777-7777-4777-8777-777777777777'

    adminServer.on('GET /models', () => ({ body: { items: [] } }))
    adminServer.on('GET /pricing/versions', () => ({ body: { items: [] } }))

    adminServer.on('POST /pricing/sync/preview', () => ({
      body: {
        source: 'litellm',
        fetched_at: '2026-12-21T10:00:00.000Z',
        summary: {
          added: 1,
          updated: 1,
          unchanged: 0,
          skipped: 0,
        },
        items: [
          {
            public_id: 'openai/gpt-4o',
            model_id: modelId,
            status: 'updated',
            current_supplier_rates_usd: { input: '2.5', output: '10' },
            proposed_supplier_rates_usd: { input: '2', output: '8' },
            proposed_customer_rates_usd: { input: '2.4', output: '9.6' },
          },
          {
            public_id: 'unregistered/model-x',
            model_id: null,
            status: 'added',
            current_supplier_rates_usd: null,
            proposed_supplier_rates_usd: { input: '1', output: '3' },
            proposed_customer_rates_usd: { input: '1.2', output: '3.6' },
          },
        ],
      },
    }))

    adminServer.on('POST /pricing/sync/apply', ({ body }) => {
      const payload = body as {
        entries: {
          model_id: string
          supplier_rates_usd: Record<string, string>
          customer_rates_usd: Record<string, string>
        }[]
      }
      return {
        body: {
          applied_count: payload.entries.length,
          entries: payload.entries.map((entry) => ({
            id: '88888888-8888-4888-8888-888888888888',
            model_id: entry.model_id,
            operation: '*',
            side: 'CUSTOMER',
            currency: 'USD',
            basis: 'PROVIDER_USAGE',
            rates: {},
            ceilings: {},
            pricing_spec: {},
            version: 2,
            effective_from: '2026-12-21T10:01:00.000Z',
            source: 'SYNC',
            source_digest: 'a'.repeat(64),
            created_at: '2026-12-21T10:01:00.000Z',
          })),
          price_versions: [
            {
              id: '88888888-8888-4888-8888-888888888888',
              model_id: payload.entries[0]!.model_id,
              operation: '*',
              side: 'SUPPLIER',
              currency: 'USD',
              basis: 'PROVIDER_USAGE',
              rates: {},
              ceilings: {},
              pricing_spec: {},
              version: 2,
              effective_from: '2026-12-21T10:01:00.000Z',
              source: 'SYNC',
              source_digest: 'a'.repeat(64),
              created_at: '2026-12-21T10:01:00.000Z',
            },
            {
              id: '88888888-8888-4888-8888-888888888889',
              model_id: payload.entries[0]!.model_id,
              operation: '*',
              side: 'CUSTOMER',
              currency: 'USD',
              basis: 'PROVIDER_USAGE',
              rates: {},
              ceilings: {},
              pricing_spec: {},
              version: 2,
              effective_from: '2026-12-21T10:01:00.000Z',
              source: 'SYNC',
              source_digest: 'b'.repeat(64),
              created_at: '2026-12-21T10:01:00.000Z',
            },
          ],
        },
      }
    })

    const { screen } = await renderApp('/pricing')

    await userEvent.click(screen.getByRole('tab', { name: '社区价格同步' }))
    await userEvent.click(screen.getByRole('combobox', { name: '价格数据源' }))
    await userEvent.click(screen.getByRole('option', { name: /LiteLLM/ }))
    await userEvent.click(screen.getByRole('button', { name: '预览差异' }))

    await expect.element(screen.getByText('openai/gpt-4o')).toBeVisible()
    await expect.element(screen.getByText('unregistered/model-x')).toBeVisible()
    await expect.element(screen.getByText('未在模型目录注册')).toBeVisible()

    await userEvent.click(
      screen.getByRole('button', { name: '原子应用选中项（1）' })
    )
    await expect.element(screen.getByText('社区定价已原子应用')).toBeVisible()

    const applyReqs = adminServer.requestsTo('POST /pricing/sync/apply')
    expect(applyReqs).toHaveLength(1)
    expect(applyReqs[0]?.body).toEqual({
      source: 'litellm',
      markup_bps: 2000,
      entries: [
        {
          model_id: modelId,
          supplier_rates_usd: { input: '2', output: '8' },
          customer_rates_usd: { input: '2.4', output: '9.6' },
        },
      ],
    })
  })
})

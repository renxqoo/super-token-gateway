import { adminServer, testSession } from '@/test-utils/admin-server'
import { pricingTemplate } from '@/test-utils/pricing-template'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type CatalogModel } from '@/api/catalog'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const savedVersion = '10000000-0000-4000-8000-000000000001'
const newerVersion = '10000000-0000-4000-8000-000000000002'
const templateName = 'demo-chat · 客户售价'
const savedRate = {
  input_tokens: { numerator: '250000000000000000', denominator: '1000' },
}

const model: CatalogModel = {
  name: 'demo-chat',
  displayName: 'Demo Chat',
  providerBrand: 'Demo',
  description: '',
  contextLength: 8192,
  maxOutputTokens: 2048,
  operations: ['chat'],
  routingStrategy: 'WEIGHTED',
  adaptiveRouting: null,
  tags: [],
  marketPriceVersionId: null,
  isPublic: true,
  enabled: true,
  pendingReleaseId: null,
  desiredRevision: 1,
  syncedRevision: 1,
  syncStatus: 'SYNCED',
  lastSyncError: null,
  createdAt: '2026-05-06T07:08:09.000Z',
  updatedAt: '2026-05-06T07:08:09.000Z',
}

async function openSavedPrice(
  price: Partial<CatalogModel>,
  currentVersion = savedVersion
) {
  adminServer.on('GET /models', () => ({
    body: { items: [{ ...model, ...price }] },
  }))
  adminServer.on('GET /pricing-templates', () => ({
    body: {
      items: [
        pricingTemplate({
          id: '20000000-0000-4000-8000-000000000001',
          name: templateName,
          side: 'CUSTOMER',
          currency: 'CNY',
          currentPriceVersionId: currentVersion,
          rates: {
            input_tokens: {
              numerator: '9000000000000000000',
              denominator: '1000',
            },
          },
        }),
      ],
    },
  }))
  const { screen } = await renderApp('/models')
  await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
  await userEvent.click(screen.getByRole('menuitem', { name: '编辑' }))
  return screen.getByRole('region', { name: '当前市场展示价' })
}

describe('saved market display price', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('shows that the display price is unset in keep mode even when a matching model template exists', async () => {
    const summary = await openSavedPrice({})

    await expect.element(summary.getByText('未设置市场展示价')).toBeVisible()
  })

  it('shows the saved fee, currency and associated template in keep mode', async () => {
    const summary = await openSavedPrice({
      marketPriceVersionId: savedVersion,
      marketPrice: { id: savedVersion, rates: savedRate, currency: 'CNY' },
    })

    await expect.element(summary.getByText(templateName)).toBeVisible()
    await expect.element(summary.getByText(savedVersion)).toBeVisible()
    await expect.element(summary.getByText('0.25 CNY / 1000')).toBeVisible()
  })

  it('shows the saved version and fee after a newer template version is published', async () => {
    const summary = await openSavedPrice(
      {
        marketPriceVersionId: savedVersion,
        marketPrice: { id: savedVersion, rates: savedRate, currency: 'CNY' },
      },
      newerVersion
    )

    await expect.element(summary.getByText(savedVersion)).toBeVisible()
    await expect.element(summary.getByText('0.25 CNY / 1000')).toBeVisible()
    await expect
      .element(summary.getByText(templateName))
      .not.toBeInTheDocument()
  })

  it('displays a persisted snapshot without an associated template', async () => {
    const summary = await openSavedPrice(
      {
        marketPriceVersionId: savedVersion,
        marketPrice: { id: savedVersion, rates: savedRate, currency: 'CNY' },
      },
      newerVersion
    )

    await expect.element(summary.getByText('已保存的价格版本')).toBeVisible()
    await expect.element(summary.getByText('0.25 CNY / 1000')).toBeVisible()
  })

  it('applies a routing scenario preset and preserves semantic fallbacks on submit', async () => {
    let submittedBody: unknown
    const withFallbacks: CatalogModel = {
      ...model,
      adaptiveRouting: {
        operations: ['chat'],
        mode: 'active',
        execution_policy: 'protected',
        first_content_target_ms: 1500,
        context_window_fallbacks: ['gpt-4o-long'],
        content_policy_fallbacks: ['claude-sonnet-4-6'],
      },
    }
    adminServer.on('PATCH /models/demo-chat', ({ body }) => {
      submittedBody = body
      return { body: withFallbacks }
    })
    adminServer.on('GET /models', () => ({ body: { items: [withFallbacks] } }))
    adminServer.on('GET /pricing-templates', () => ({ body: { items: [] } }))
    const { screen } = await renderApp('/models')
    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '编辑' }))

    const presetRegion = screen.getByRole('region', { name: '路由场景预设' })
    await userEvent.click(
      presetRegion.getByRole('button', { name: 'Agent 缓存护航' })
    )
    await expect
      .element(
        presetRegion.getByText(
          '保护长上下文 Prompt Cache 命中，并允许有界补贴容灾。'
        )
      )
      .toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    await vi.waitFor(() => {
      expect(submittedBody).toMatchObject({
        adaptive_routing: {
          mode: 'active',
          execution_policy: 'protected',
          profile: 'balanced',
          cache_affinity_min_tokens: 4096,
          first_content_target_ms: 2000,
          fallback_margin_policy: {
            default_mode: 'budgeted_subsidy',
            max_loss_per_request_atoms: '50000000000000000',
            max_loss_per_hour_atoms: '20000000000000000000',
          },
          context_window_fallbacks: ['gpt-4o-long'],
          content_policy_fallbacks: ['claude-sonnet-4-6'],
        },
      })
    })
  })
})

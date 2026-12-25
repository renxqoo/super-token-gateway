import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/money'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const MODEL_ID = '77777777-7777-4777-8777-777777777777'
const ORG_ID = '99999999-9999-4999-8999-999999999999'

const CURRENCIES = [
  {
    code: 'CNY',
    name: 'Chinese Yuan',
    symbol: '¥',
    decimals: 9,
    minor_digits: 2,
    kind: 'FIAT',
    settlement_enabled: true,
    fiat_payment_enabled: true,
    created_at: '2026-12-01T00:00:00.000Z',
  },
  {
    code: 'USD',
    name: 'US Dollar',
    symbol: '$',
    decimals: 9,
    minor_digits: 2,
    kind: 'FIAT',
    settlement_enabled: true,
    fiat_payment_enabled: true,
    created_at: '2026-12-01T00:00:00.000Z',
  },
]

const MODELS = [
  {
    id: MODEL_ID,
    public_id: 'deepseek-chat',
    display_name: 'DeepSeek Chat',
    provider_family: 'deepseek',
    capabilities: ['text'],
    context_window: 128000,
    max_output_tokens: 8192,
    enabled: true,
    created_at: '2026-12-01T00:00:00.000Z',
  },
]

describe('Pricing Overrides EXACT_PRICE filtering', () => {
  beforeEach(() => {
    toast.dismiss()
    adminServer.reset()
    resetCurrencyRegistry()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /currencies', () => ({ body: { items: CURRENCIES } }))
    adminServer.on('GET /models', () => ({ body: { items: MODELS } }))
    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: ORG_ID,
            name: 'Enterprise CN',
            slug: 'enterprise-cn',
            kind: 'TEAM',
            settlement_currency: 'CNY',
            referral_code: 'ENTCN',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 100,
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
            cash_atoms: '500000000000',
            balance_version: '1',
            frozen_debt: false,
          },
        ],
      },
    }))
    adminServer.on('GET /channels', () => ({ body: { items: [] } }))
    adminServer.on('GET /pricing/modifiers', () => ({ body: { items: [] } }))
    adminServer.on('GET /pricing/overrides', () => ({ body: { items: [] } }))
  })

  it('filters EXACT_PRICE override versions by operation and clears stale priceVersionId when operation changes', async () => {
    adminServer.on('GET /pricing/versions', () => ({
      body: {
        items: [
          {
            id: '33333333-3333-4333-8333-333333333301',
            model_id: MODEL_ID,
            operation: 'chat',
            side: 'CUSTOMER',
            currency: 'CNY',
            basis: 'PROVIDER_USAGE',
            rates: { input_tokens: { numerator: '1500', denominator: '1' } },
            ceilings: {},
            pricing_spec: {},
            version: 2,
            effective_from: '2026-12-01T00:00:00.000Z',
            source: 'MANUAL',
            source_digest: 'f'.repeat(64),
            created_at: '2026-12-01T00:00:00.000Z',
          },
          {
            id: '33333333-3333-4333-8333-333333333302',
            model_id: MODEL_ID,
            operation: '*',
            side: 'CUSTOMER',
            currency: 'CNY',
            basis: 'PROVIDER_USAGE',
            rates: { input_tokens: { numerator: '1800', denominator: '1' } },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            effective_from: '2026-12-01T00:00:00.000Z',
            source: 'MANUAL',
            source_digest: '0'.repeat(64),
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))

    const { screen } = await renderApp('/pricing?tab=overrides')

    await userEvent.click(screen.getByRole('button', { name: '新建客户覆盖' }))
    await userEvent.click(
      screen.getByRole('radio', { name: '专属价卡 (EXACT_PRICE)' })
    )

    await userEvent.click(screen.getByLabelText('适用操作'))
    await userEvent.click(
      screen.getByRole('option', { name: '文本对话 (chat)' })
    )

    await userEvent.click(screen.getByLabelText('专属客户价卡（CUSTOMER 侧）'))
    await expect
      .element(
        screen.getByRole('option', {
          name: 'deepseek-chat · chat · CNY · v2',
        })
      )
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('option', {
          name: 'deepseek-chat · * · CNY · v1',
        })
      )
      .toBeVisible()
    await userEvent.click(
      screen.getByRole('option', {
        name: 'deepseek-chat · chat · CNY · v2',
      })
    )

    await userEvent.click(screen.getByLabelText('适用操作'))
    await userEvent.click(
      screen.getByRole('option', { name: '图片生成 (images)' })
    )

    await userEvent.click(screen.getByRole('button', { name: '保存覆盖' }))
    await expect
      .element(screen.getByText('请选择专属客户价卡版本'))
      .toBeVisible()
    expect(adminServer.requestsTo('POST /pricing/overrides')).toHaveLength(0)
  })
})

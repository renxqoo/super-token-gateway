import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { operations } from '@gateway/ai/values'
import { ThemeSwitch } from '@gateway/console-ui/chrome/theme-switch'
import { ThemeProvider } from '@gateway/console-ui/context/theme-provider'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { Checkbox } from '@gateway/console-ui/ui/checkbox'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { formatOperationLabel } from '@/lib/operations'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000077'

function seedBasicOrg(currency = 'CNY') {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(orgId)
  clientServer.on('GET /currencies', () => ({
    body: {
      items: [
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
      ],
    },
  }))
  clientServer.on('GET /orgs', () => ({
    body: {
      items: [
        {
          id: orgId,
          name: 'Design Lab',
          slug: 'design-lab',
          kind: 'TEAM',
          settlement_currency: currency,
          referral_code: 'REF-LAB',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
          member_role: 'OWNER',
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${orgId}/wallet`, () => ({
    body: {
      organization_id: orgId,
      currency,
      cash_atoms: '10000000000',
      grant_atoms: '0',
      grant_remaining_atoms: '0',
      subscription_atoms: '0',
      subscription_remaining_atoms: '0',
      available_atoms: '10000000000',
      reserved_atoms: '0',
      frozen_debt: false,
      debt_atoms: '0',
      balance_version: '1',
      updated_at: '2026-12-01T00:00:00.000Z',
      grants: [],
    },
  }))
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
  window.localStorage.removeItem('stg-client-theme')
  window.localStorage.removeItem('stg-client-brand')
  document.cookie = 'stg-client-theme=; max-age=0; path=/'
  document.cookie = 'stg-client-brand=; max-age=0; path=/'
  document.documentElement.classList.remove('dark', 'light')
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.brand
})

describe('Pearl Indigo UI primitives, theme presets, unpriced models, and localized operations', () => {
  it('renders Checkbox with square rounded-[4px] corners rather than rounded-lg', async () => {
    const screen = await render(<Checkbox aria-label='测试复选框' />)
    const box = screen.getByRole('checkbox', { name: '测试复选框' }).element()
    expect(box.className).toContain('rounded-[4px]')
    expect(box.className).not.toContain('rounded-lg')
  })

  it('toggles light/dark theme and indigo/cobalt/teal brand presets via ThemeProvider and ThemeSwitch', async () => {
    const screen = await render(
      <ThemeProvider
        defaultTheme='light'
        defaultBrand='indigo'
        storagePrefix='stg-client'
      >
        <ThemeSwitch />
      </ThemeProvider>
    )
    expect(document.documentElement.classList.contains('light')).toBe(true)
    expect(document.documentElement.dataset.brand).toBe('indigo')

    const trigger = screen.getByRole('button', { name: '切换主题与品牌色' })
    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('menuitem', { name: '深色模式' }))
    await expect.element(screen.getByRole('menu')).not.toBeInTheDocument()
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem('stg-client-theme')).toBe('dark')

    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('menuitem', { name: '暖石翠青' }))
    await expect.element(screen.getByRole('menu')).not.toBeInTheDocument()
    expect(document.documentElement.dataset.brand).toBe('teal')
    expect(window.localStorage.getItem('stg-client-brand')).toBe('teal')

    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('menuitem', { name: '星海蔚蓝' }))
    await expect.element(screen.getByRole('menu')).not.toBeInTheDocument()
    expect(document.documentElement.dataset.brand).toBe('cobalt')
    expect(window.localStorage.getItem('stg-client-brand')).toBe('cobalt')
  })

  it('localizes all 17 operations in formatOperationLabel and /logs filter dropdown', async () => {
    expect(operations).toHaveLength(17)
    for (const op of operations) {
      const label = formatOperationLabel(op)
      expect(label).not.toBe(op)
      expect(label).toContain(`(${op})`)
    }

    seedBasicOrg('USD')
    clientServer.on('GET /models', () => ({ body: { items: [] } }))
    clientServer.on(`GET /orgs/${orgId}/request-logs`, () => ({
      body: { items: [], next_cursor: null },
    }))
    const { screen } = await renderApp('/logs')
    await userEvent.click(screen.getByRole('combobox', { name: '按操作筛选' }))
    await expect
      .element(screen.getByRole('option', { name: '文本对话 (chat)' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('option', { name: '向量嵌入 (embeddings)' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('option', { name: '视频生成 (videos)' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('option', { name: '重排序 (rerank)' }))
      .toBeVisible()
  })

  it('disables 试用 CTA on unpriced models and shows 公式计价 badge without USD fallback on CNY formula model', async () => {
    seedBasicOrg('CNY')
    clientServer.on('GET /models', () => ({
      body: {
        display_currency: 'CNY',
        items: [
          {
            id: '30000000-0000-4000-8000-000000000101',
            public_id: 'unpriced-model',
            display_name: 'Unpriced Model',
            provider_family: 'openai',
            capabilities: ['text'],
            context_window: 128000,
            max_output_tokens: 4096,
            enabled: true,
            created_at: '2026-12-01T00:00:00.000Z',
            available_routes: 1,
            pricing: null,
          },
          {
            id: '30000000-0000-4000-8000-000000000102',
            public_id: 'cny-formula-model',
            display_name: 'CNY Formula Model',
            provider_family: 'deepseek',
            capabilities: ['text'],
            context_window: 128000,
            max_output_tokens: 8192,
            enabled: true,
            created_at: '2026-12-01T00:00:00.000Z',
            available_routes: 1,
            pricing: {
              display_currency: 'CNY',
              customer_rates: {
                currency: 'CNY',
                source_currency: 'CNY',
                fx_applied: false,
                operation: '*',
                basis: 'PROVIDER_USAGE',
                pricing_mode: 'FORMULA',
              },
              rate_cards: [
                {
                  id: 'rc-cny-formula',
                  operation: '*',
                  currency: 'CNY',
                  basis: 'PROVIDER_USAGE',
                  rates: {},
                  ceilings: {},
                  pricing_spec: {
                    formula: {
                      version: 1,
                      mode: 'expression',
                      expr: 'input_tokens / 1e6 * 2',
                    },
                  },
                  version: 1,
                  effective_from: '2026-12-01T00:00:00.000Z',
                },
                {
                  id: 'rc-usd-std',
                  operation: 'chat',
                  currency: 'USD',
                  basis: 'PROVIDER_USAGE',
                  rates: {
                    input_tokens: { numerator: '500', denominator: '1' },
                    output_tokens: { numerator: '2000', denominator: '1' },
                  },
                  ceilings: {},
                  pricing_spec: {},
                  version: 1,
                  effective_from: '2026-12-01T00:00:00.000Z',
                },
              ],
              time_window_modifiers: [],
            },
          },
        ],
      },
    }))

    const { screen } = await renderApp('/models')
    await expect.element(screen.getByText('Unpriced Model')).toBeVisible()
    const disabledTry = screen.getByRole('button', { name: '试用' })
    await expect.element(disabledTry).toBeDisabled()
    await expect
      .element(disabledTry)
      .toHaveAttribute('title', '暂未发布定价，暂不可调用')

    await expect
      .element(screen.getByTestId('formula-badge-cny-formula-model'))
      .toBeVisible()
    await expect.element(screen.getByText('按公式实时计费')).toBeVisible()
    expect(screen.getByText('$0.50 / 1M').query()).toBeNull()
    expect(screen.getByText('$2.00 / 1M').query()).toBeNull()
  })
})

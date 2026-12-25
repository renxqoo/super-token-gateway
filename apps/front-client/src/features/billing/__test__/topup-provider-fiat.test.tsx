import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000777'

function seedCurrenciesAndOrg() {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(orgId)
  clientServer.on('GET /currencies', () => ({
    body: {
      items: [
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
          code: 'CHF',
          name: 'Swiss Franc',
          symbol: 'CHF',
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
          name: 'Fiat Filter Org',
          slug: 'fiat-filter-org',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: 'REF-FIAT',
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
      currency: 'USD',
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
  clientServer.on(`GET /orgs/${orgId}/orders`, () => ({
    body: { items: [], next_cursor: null },
  }))
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
})

describe('TopUpPanel provider fiat filtering, loading guard, and symbol formatting', () => {
  it('symptom: TopUpPanel submits before providers load, allows unsupported fiat on wechat, and misformats suffix currency presets', async () => {
    seedCurrenciesAndOrg()

    let resolveProviders!: () => void
    const providersGate = new Promise<void>((resolve) => {
      resolveProviders = resolve
    })

    clientServer.on('GET /payments/providers', async () => {
      await providersGate
      return {
        body: {
          providers: [
            {
              id: 'stripe',
              name: 'Stripe',
              enabled: true,
              supported_fiat_currencies: ['USD', 'CNY', 'CHF'],
            },
            {
              id: 'wechat',
              name: 'WeChat Pay',
              enabled: true,
              supported_fiat_currencies: ['CNY'],
            },
          ],
          enabled_providers: ['stripe', 'wechat'],
        },
      }
    })

    const { screen } = await renderApp('/billing')

    const loadingBtn = screen.getByRole('button', { name: /正在加载支付渠道/ })
    await expect.element(loadingBtn).toBeVisible()
    await expect.element(loadingBtn).toBeDisabled()

    resolveProviders()

    await expect
      .element(screen.getByRole('button', { name: /立即充值 \$50\.00/ }))
      .toBeEnabled()

    await userEvent.click(screen.getByRole('combobox', { name: '支付法币' }))
    await userEvent.click(
      screen.getByRole('option', { name: 'CHF (Swiss Franc)' })
    )
    await expect
      .element(screen.getByRole('button', { name: '100 CHF', exact: true }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('combobox', { name: '支付渠道' }))
    await userEvent.click(screen.getByRole('option', { name: '微信支付' }))

    await expect.element(screen.getByLabelText('充值金额（CNY）')).toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '¥100', exact: true }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('combobox', { name: '支付法币' }))
    await expect
      .element(screen.getByRole('option', { name: 'CNY (¥ 人民币)' }))
      .toBeVisible()
    expect(screen.getByRole('option', { name: /USD/ }).query()).toBeNull()
    expect(screen.getByRole('option', { name: /CHF/ }).query()).toBeNull()
  })
})

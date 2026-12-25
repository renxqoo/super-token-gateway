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

const orgId = '20000000-0000-4000-8000-000000000021'
const planId = '60000000-0000-4000-8000-000000000001'

function seedBillingWorkspace(options?: {
  currency?: 'USD' | 'POINTS'
  frozenDebt?: boolean
}) {
  const currency = options?.currency ?? 'USD'
  const frozenDebt = options?.frozenDebt ?? false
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
          code: 'EUR',
          name: 'Euro',
          symbol: '€',
          decimals: 9,
          minor_digits: 2,
          kind: 'FIAT',
          settlement_enabled: true,
          fiat_payment_enabled: true,
          created_at: '2026-12-01T00:00:00.000Z',
        },
        {
          code: 'POINTS',
          name: 'Service Points',
          symbol: 'pts',
          decimals: 6,
          minor_digits: 0,
          kind: 'VIRTUAL',
          settlement_enabled: true,
          fiat_payment_enabled: false,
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
          name: 'Commerce Studio',
          slug: 'commerce-studio',
          kind: 'TEAM',
          settlement_currency: currency,
          referral_code: 'REF-COMMERCE',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 50,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
          member_role: 'OWNER',
        },
      ],
    },
  }))

  let grantRemaining = currency === 'USD' ? '5000000000' : '5000000'
  const walletBody = () => ({
    organization_id: orgId,
    currency,
    cash_atoms: frozenDebt ? '-12500000000' : '25000000000',
    grant_atoms: grantRemaining,
    grant_remaining_atoms: grantRemaining,
    subscription_atoms: '10000000000',
    subscription_remaining_atoms: '10000000000',
    available_atoms: frozenDebt ? '0' : '40000000000',
    reserved_atoms: '0',
    frozen_debt: frozenDebt,
    debt_atoms: frozenDebt ? '12500000000' : '0',
    balance_version: '7',
    updated_at: '2026-12-20T00:00:00.000Z',
    grants: [],
  })

  clientServer.on(`GET /orgs/${orgId}/wallet`, () => ({ body: walletBody() }))
  clientServer.on(`GET /orgs/${orgId}/orders`, () => ({
    body: { items: [], next_cursor: null },
  }))
  clientServer.on(`GET /orgs/${orgId}/transactions`, () => ({
    body: { items: [], next_cursor: null },
  }))

  return {
    setGrantRemaining(next: string) {
      grantRemaining = next
    },
  }
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
})

describe('v6 billing and commercialization flows', () => {
  it('shows frozen_debt banner and creates a topup checkout order', async () => {
    seedBillingWorkspace({ currency: 'USD', frozenDebt: true })
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    clientServer.on(`POST /orgs/${orgId}/orders/topup`, () => ({
      status: 201,
      body: {
        order: {
          id: '70000000-0000-4000-8000-000000000001',
          organization_id: orgId,
          kind: 'TOPUP',
          plan_id: null,
          provider: 'alipay',
          external_id: 'ali-001',
          fiat_currency: 'CNY',
          fiat_amount_cents: 10000,
          credit_currency: 'USD',
          credit_atoms: '14000000000',
          bonus_atoms: '0',
          fx_rate_version_id: '79000000-0000-4000-8000-000000000001',
          fx_rate_snapshot: '100/720',
          refunded_fiat_cents: 0,
          refunded_credit_atoms: '0',
          status: 'PENDING',
          checkout_url: 'https://pay.example.test/checkout/ali-001',
          paid_at: null,
          created_at: '2026-12-20T01:00:00.000Z',
        },
        checkout_url: 'https://pay.example.test/checkout/ali-001',
      },
    }))

    try {
      const { screen } = await renderApp('/billing')
      await expect
        .element(screen.getByTestId('frozen-debt-banner'))
        .toBeVisible()
      await expect
        .element(screen.getByTestId('frozen-debt-banner').getByText('$12.50'))
        .toBeVisible()

      await userEvent.click(screen.getByRole('combobox', { name: '支付渠道' }))
      await userEvent.click(screen.getByRole('option', { name: '支付宝' }))
      await userEvent.click(screen.getByRole('combobox', { name: '支付法币' }))
      await expect
        .element(screen.getByRole('option', { name: 'EUR (€ Euro)' }))
        .toBeVisible()
      await userEvent.click(
        screen.getByRole('option', { name: 'CNY (¥ 人民币)' })
      )
      await userEvent.clear(screen.getByLabelText('充值金额（CNY）'))
      await userEvent.fill(screen.getByLabelText('充值金额（CNY）'), '100')
      await userEvent.click(
        screen.getByRole('button', { name: /立即充值 ¥100\.00/ })
      )

      await expect
        .element(screen.getByTestId('topup-checkout-alert'))
        .toBeVisible()
      await expect
        .element(screen.getByTestId('topup-fx-summary'))
        .toHaveTextContent(/1 CNY ≈ 0\.1389 USD \(5\/36\)/)
      await expect
        .element(screen.getByTestId('topup-fx-summary'))
        .toHaveTextContent(/\$14\.00/)
      await expect
        .element(screen.getByRole('link', { name: /前往支付收银台/ }))
        .toHaveAttribute('href', 'https://pay.example.test/checkout/ali-001')

      const req = clientServer.requestsTo(`POST /orgs/${orgId}/orders/topup`)[0]
      expect(req?.withCredentials).toBe(true)
      expect(req?.body).toMatchObject({
        provider: 'alipay',
        fiat_currency: 'CNY',
        fiat_amount_cents: 10000,
      })
      expect(openSpy).toHaveBeenCalledWith(
        'https://pay.example.test/checkout/ali-001',
        '_blank',
        'noopener,noreferrer'
      )
    } finally {
      openSpy.mockRestore()
    }
  })

  it('claims a redeem code and refreshes wallet balance immediately', async () => {
    const walletCtrl = seedBillingWorkspace({ currency: 'USD' })
    clientServer.on(`POST /orgs/${orgId}/redeem`, () => {
      walletCtrl.setGrantRemaining('15000000000')
      return {
        body: {
          code_id: '80000000-0000-4000-8000-000000000001',
          organization_id: orgId,
          wallet_grant_id: '80000000-0000-4000-8000-000000000002',
          currency: 'USD',
          grant_atoms: '10000000000',
          claimed_at: '2026-12-20T02:00:00.000Z',
        },
      }
    })

    const { screen } = await renderApp('/billing?tab=redeem')
    await expect.element(screen.getByText('$5.00')).toBeVisible()

    await userEvent.fill(
      screen.getByRole('textbox', { name: '兑换码' }),
      'STG-LAUNCH-2026'
    )
    await userEvent.click(screen.getByRole('button', { name: '立即兑换' }))

    await expect
      .element(screen.getByTestId('redeem-success-alert'))
      .toBeVisible()
    await expect
      .element(screen.getByTestId('redeem-success-alert').getByText('$10.00'))
      .toBeVisible()
    await expect.element(screen.getByText('$15.00')).toBeVisible()
    expect(
      clientServer.requestsTo(`POST /orgs/${orgId}/redeem`)[0]?.body
    ).toEqual({ code: 'STG-LAUNCH-2026' })
  })

  it('displays referral summary, shareable link, and reward history', async () => {
    seedBillingWorkspace({ currency: 'POINTS' })
    clientServer.on(`GET /orgs/${orgId}/referrals`, () => ({
      body: {
        referral_code: 'REF-PTS-888',
        currency: 'POINTS',
        total_referrals: 4,
        total_reward_atoms: '250000000',
        clawed_back_atoms: '10000000',
        total_clawed_back_atoms: '10000000',
        rewards: [
          {
            id: '81000000-0000-4000-8000-000000000001',
            referrer_org_id: orgId,
            referee_org_id: '20000000-0000-4000-8000-000000000099',
            trigger_type: 'FIRST_TOPUP',
            trigger_id: 'ord-99',
            currency: 'POINTS',
            reward_atoms: '250000000',
            clawed_back_atoms: '10000000',
            wallet_grant_id: '82000000-0000-4000-8000-000000000001',
            created_at: '2026-12-19T12:00:00.000Z',
          },
        ],
      },
    }))

    const { screen } = await renderApp('/billing?tab=referrals')
    await expect
      .element(screen.getByText('REF-PTS-888', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText(/\/register\?referral_code=REF-PTS-888/))
      .toBeVisible()
    await expect
      .element(screen.getByText('250.00 pts', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('+250.00 pts', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('10.00 pts').first()).toBeVisible()
    await expect.element(screen.getByText('首充奖励')).toBeVisible()
  })

  it('renders currency-filtered plans and invoices with PDF link and CSV export', async () => {
    seedBillingWorkspace({ currency: 'USD' })
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    clientServer.on(`GET /orgs/${orgId}/subscription`, () => ({
      body: { subscription: null },
    }))
    clientServer.on('GET /plans', () => ({
      body: {
        items: [
          {
            id: planId,
            code: 'pro-usd',
            name: 'Pro USD',
            currency: 'USD',
            billing_cycle: 'MONTHLY',
            price_fiat_cents: 2900,
            price_fiat_currency: 'USD',
            allowance_atoms: '40000000000',
            reset_interval: 'MONTHLY',
            stripe_price_id: 'price_pro',
            enabled: true,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    clientServer.on(`POST /orgs/${orgId}/orders/subscription`, () => ({
      status: 201,
      body: {
        order: { id: '70000000-0000-4000-8000-000000000002' },
        checkout_url: 'https://checkout.stripe.test/sub/1',
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/invoices`, () => ({
      body: {
        items: [
          {
            id: '75000000-0000-4000-8000-000000000001',
            organization_id: orgId,
            payment_order_id: '70000000-0000-4000-8000-000000000001',
            invoice_number: 'INV-2026-0001',
            currency: 'USD',
            amount_cents: 5000,
            status: 'ISSUED',
            billing_profile: {},
            external_pdf_url: 'https://invoices.stripe.test/inv-1.pdf',
            issued_at: '2026-12-18T10:00:00.000Z',
          },
        ],
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/invoices/export.csv`, () => ({
      body: 'invoice_number,amount_cents\r\nINV-2026-0001,5000\r\n',
    }))

    try {
      const { screen } = await renderApp('/billing?tab=subscriptions')
      await expect.element(screen.getByText('Pro USD')).toBeVisible()
      await userEvent.click(screen.getByRole('button', { name: '订阅此套餐' }))
      await expect
        .element(screen.getByRole('link', { name: /前往完成订阅/ }))
        .toHaveAttribute('href', 'https://checkout.stripe.test/sub/1')

      await userEvent.click(screen.getByRole('tab', { name: '发票与导出' }))
      await expect.element(screen.getByText('INV-2026-0001')).toBeVisible()
      await expect
        .element(screen.getByRole('link', { name: /下载 PDF/ }))
        .toHaveAttribute('href', 'https://invoices.stripe.test/inv-1.pdf')

      await userEvent.click(
        screen.getByRole('button', { name: '导出发票 CSV' })
      )
      await vi.waitFor(() =>
        expect(
          clientServer.requestsTo(`GET /orgs/${orgId}/invoices/export.csv`)
        ).toHaveLength(1)
      )
      expect(
        clientServer.requestsTo(`GET /orgs/${orgId}/invoices/export.csv`)[0]
          ?.withCredentials
      ).toBe(true)
    } finally {
      openSpy.mockRestore()
    }
  })

  it('symptom: unsafe javascript: and data: URLs in checkout and invoice PDF render executable links or open windows', async () => {
    seedBillingWorkspace({ currency: 'USD' })
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    clientServer.on(`GET /orgs/${orgId}/orders`, () => ({
      body: {
        items: [
          {
            id: '70000000-0000-4000-8000-000000000091',
            organization_id: orgId,
            kind: 'TOPUP',
            plan_id: null,
            provider: 'stripe',
            external_id: 'bad-order',
            fiat_currency: 'USD',
            fiat_amount_cents: 1000,
            credit_currency: 'USD',
            credit_atoms: '10000000000',
            bonus_atoms: '0',
            refunded_fiat_cents: 0,
            refunded_credit_atoms: '0',
            status: 'PENDING',
            checkout_url: 'javascript:alert(1)',
            paid_at: null,
            created_at: '2026-12-20T01:00:00.000Z',
          },
        ],
        next_cursor: null,
      },
    }))
    clientServer.on(`POST /orgs/${orgId}/orders/topup`, () => ({
      status: 201,
      body: {
        order: { id: '70000000-0000-4000-8000-000000000092' },
        checkout_url: 'javascript:alert(1)',
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/subscription`, () => ({
      body: { subscription: null },
    }))
    clientServer.on('GET /plans', () => ({
      body: {
        items: [
          {
            id: planId,
            code: 'pro-usd',
            name: 'Pro USD',
            currency: 'USD',
            billing_cycle: 'MONTHLY',
            price_fiat_cents: 2900,
            price_fiat_currency: 'USD',
            allowance_atoms: '40000000000',
            reset_interval: 'MONTHLY',
            stripe_price_id: 'price_pro',
            enabled: true,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    clientServer.on(`POST /orgs/${orgId}/orders/subscription`, () => ({
      status: 201,
      body: {
        order: { id: '70000000-0000-4000-8000-000000000093' },
        checkout_url: 'data:text/html,<script>alert(1)</script>',
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/invoices`, () => ({
      body: {
        items: [
          {
            id: '75000000-0000-4000-8000-000000000091',
            organization_id: orgId,
            payment_order_id: '70000000-0000-4000-8000-000000000091',
            invoice_number: 'INV-UNSAFE-01',
            currency: 'USD',
            amount_cents: 1000,
            status: 'ISSUED',
            billing_profile: {},
            external_pdf_url: 'data:text/html,<svg onload=alert(1)>',
            issued_at: '2026-12-18T10:00:00.000Z',
          },
        ],
      },
    }))

    try {
      const { screen } = await renderApp('/billing')
      await expect.element(screen.getByText('$10.00').first()).toBeVisible()
      expect(screen.getByRole('link', { name: /去支付/ }).query()).toBeNull()

      await userEvent.click(screen.getByRole('button', { name: /立即充值/ }))
      await vi.waitFor(() =>
        expect(
          clientServer.requestsTo(`POST /orgs/${orgId}/orders/topup`)
        ).toHaveLength(1)
      )
      expect(openSpy).not.toHaveBeenCalled()
      expect(screen.getByTestId('topup-checkout-alert').query()).toBeNull()
      expect(document.querySelector('a[href^="javascript:"]')).toBeNull()

      await userEvent.click(screen.getByRole('tab', { name: '订阅套餐' }))
      await expect.element(screen.getByText('Pro USD')).toBeVisible()
      await userEvent.click(screen.getByRole('button', { name: '订阅此套餐' }))
      await vi.waitFor(() =>
        expect(
          clientServer.requestsTo(`POST /orgs/${orgId}/orders/subscription`)
        ).toHaveLength(1)
      )
      expect(openSpy).not.toHaveBeenCalled()
      expect(
        screen.getByTestId('subscription-checkout-alert').query()
      ).toBeNull()
      expect(document.querySelector('a[href^="data:"]')).toBeNull()

      await userEvent.click(screen.getByRole('tab', { name: '发票与导出' }))
      await expect.element(screen.getByText('INV-UNSAFE-01')).toBeVisible()
      expect(screen.getByRole('link', { name: /下载 PDF/ }).query()).toBeNull()
      expect(document.querySelector('a[href^="data:"]')).toBeNull()
    } finally {
      openSpy.mockRestore()
    }
  })

  it('renders copyable QR payment link without window.open for weixin://wxpay URIs', async () => {
    seedBillingWorkspace({ currency: 'USD' })
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const wechatUri = 'weixin://wxpay/bizpayurl?pr=qrtest123'
    clientServer.on(`POST /orgs/${orgId}/orders/topup`, () => ({
      status: 201,
      body: {
        order: { id: '70000000-0000-4000-8000-000000000095' },
        checkout_url: wechatUri,
      },
    }))

    try {
      const { screen } = await renderApp('/billing')
      await userEvent.click(screen.getByRole('button', { name: /立即充值/ }))
      await expect
        .element(screen.getByTestId('topup-checkout-alert'))
        .toBeVisible()
      await expect
        .element(screen.getByText('微信扫码支付链接已就绪'))
        .toBeVisible()
      await expect
        .element(screen.getByRole('button', { name: `复制 ${wechatUri}` }))
        .toBeVisible()
      expect(openSpy).not.toHaveBeenCalled()
      expect(
        screen.getByRole('link', { name: /前往支付收银台/ }).query()
      ).toBeNull()
      expect(document.querySelector('a[href^="weixin:"]')).toBeNull()
    } finally {
      openSpy.mockRestore()
    }
  })
})

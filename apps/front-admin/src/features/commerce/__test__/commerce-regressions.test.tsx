import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import {
  resetCurrencyRegistry,
  setPlatformDefaultCurrency,
} from '@gateway/console-ui/lib/currency-registry'
import { Toaster } from '@gateway/console-ui/ui/sonner'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { CreateRedeemCodeDialog } from '../create-redeem-code-dialog'
import { InvoicesTab } from '../invoices-tab'
import { SubscriptionsTab } from '../subscriptions-tab'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const datetimeState = {
  forceInvalidExpiry: false,
}

vi.mock('@gateway/console-ui/lib/datetime', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@gateway/console-ui/lib/datetime')>()
  return {
    ...actual,
    localInputToIso: (value: string, original?: string | null) =>
      datetimeState.forceInvalidExpiry
        ? undefined
        : actual.localInputToIso(value, original),
  }
})

const orgId = '91000000-0000-4000-8000-000000000001'
const subId = '91000000-0000-4000-8000-000000000011'
const invId = '91000000-0000-4000-8000-000000000021'

describe('Commerce regressions (P1 #11, P1 #12, P2 #26, P2 #27)', () => {
  beforeEach(() => {
    datetimeState.forceInvalidExpiry = false
    toast.dismiss()
    adminServer.reset()
    resetCurrencyRegistry()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /currencies', () => ({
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
        ],
      },
    }))
  })

  it('symptom: P1 #11 SubscriptionsTab cancel toast formats currency via formatCurrencyAtoms instead of raw atoms', async () => {
    adminServer.on('GET /subscriptions', () => ({
      body: {
        items: [
          {
            id: subId,
            organization_id: orgId,
            organization_name: 'Acme CN',
            organization_slug: 'acme-cn',
            plan_id: '91000000-0000-4000-8000-000000000012',
            plan_code: 'pro-cny',
            plan_name: 'Pro CNY',
            currency: 'CNY',
            status: 'ACTIVE',
            allowance_atoms: '50000000000',
            remaining_atoms: '12500000000',
            period_start: '2026-12-01T00:00:00.000Z',
            period_end: '2027-01-01T00:00:00.000Z',
            next_allowance_reset_at: '2027-01-01T00:00:00.000Z',
            external_subscription_id: null,
            updated_at: '2026-12-20T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on(`POST /subscriptions/${subId}/cancel`, () => ({
      body: {
        subscription_id: subId,
        organization_id: orgId,
        status: 'CANCELLED',
        expired_atoms: '12500000000',
        transaction_id: '91000000-0000-4000-8000-000000000013',
        balance_version: '3',
        available_atoms: '0',
      },
    }))

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <Toaster />
        <SubscriptionsTab />
      </QueryClientProvider>
    )

    await expect.element(screen.getByText('Acme CN')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '强制取消' }))
    await userEvent.click(screen.getByRole('button', { name: '确认强制取消' }))

    await expect
      .element(screen.getByText('订阅已取消，已回收剩余周期额度 ¥12.50'))
      .toBeVisible()
    expect(screen.getByText(/atoms/).query()).toBeNull()
  })

  it('symptom: P1 #12 InvoicesTab voiding an invoice invalidates admin-org-invoices as well as admin-invoices', async () => {
    adminServer.on('GET /invoices', () => ({
      body: {
        items: [
          {
            id: invId,
            organization_id: orgId,
            organization_name: 'Invoice Corp',
            organization_slug: 'invoice-corp',
            payment_order_id: '91000000-0000-4000-8000-000000000099',
            invoice_number: 'INV-202612-0009',
            currency: 'USD',
            amount_cents: 2500,
            status: 'ISSUED',
            billing_profile: {},
            external_pdf_url: null,
            issued_at: '2026-12-20T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on(`POST /invoices/${invId}/void`, () => ({
      body: { invoice: { id: invId, status: 'VOID' } },
    }))

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <InvoicesTab />
      </QueryClientProvider>
    )

    await expect.element(screen.getByText('INV-202612-0009')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '作废发票' }))
    await userEvent.fill(screen.getByLabelText('作废原因'), '开票抬头错误')
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: '确认永久作废该发票（ISSUED → VOID），知悉不可恢复。',
      })
    )
    await userEvent.click(screen.getByRole('button', { name: '确认作废' }))

    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(`POST /invoices/${invId}/void`)
      ).toHaveLength(1)
    )
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ['admin-invoices'],
    })
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ['admin-org-invoices'],
    })
  })

  it('symptom: P2 #26 CreateRedeemCodeDialog defaults to platform currency, sets step=1, and rejects malformed expiresAt', async () => {
    setPlatformDefaultCurrency('CNY')
    adminServer.on('GET /settings', () => ({
      body: { settings: { default_settlement_currency: 'CNY' } },
    }))
    adminServer.on('POST /redeem-codes', () => ({
      status: 201,
      body: { code: 'SHOULD-NOT-SUBMIT', redeem_code: {} },
    }))

    datetimeState.forceInvalidExpiry = true
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const onClose = vi.fn()
    const onCreated = vi.fn()

    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <CreateRedeemCodeDialog open onClose={onClose} onCreated={onCreated} />
      </QueryClientProvider>
    )

    await expect.element(screen.getByLabelText('面值（CNY）')).toBeVisible()
    const expInput = screen.getByLabelText('过期时间（可选）')
    expect(expInput.element().getAttribute('step')).toBe('1')
    await userEvent.fill(expInput, '2027-01-01T12:00:00')
    await userEvent.click(screen.getByRole('button', { name: '创建兑换码' }))

    await expect.element(screen.getByText('过期时间格式无效')).toBeVisible()
    expect(adminServer.requestsTo('POST /redeem-codes')).toHaveLength(0)
    expect(onCreated).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('symptom: P2 #27 GrowthPage defers fetching GET /referrals until referrals tab is activated', async () => {
    adminServer.on('GET /redeem-codes', () => ({ body: { items: [] } }))
    adminServer.on('GET /referrals', () => ({ body: { items: [] } }))

    const { screen } = await renderApp('/growth')
    await expect.element(screen.getByText('暂无兑换码记录')).toBeVisible()
    expect(adminServer.requestsTo('GET /referrals')).toHaveLength(0)

    await userEvent.click(screen.getByRole('tab', { name: '推广返佣记录' }))
    await expect.element(screen.getByText('暂无返佣发放记录')).toBeVisible()
    expect(adminServer.requestsTo('GET /referrals')).toHaveLength(1)
  })
})

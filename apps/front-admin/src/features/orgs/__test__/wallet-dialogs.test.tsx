import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/money'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { type AdminOrg } from '@/api/ops'
import { useAuthStore } from '@/stores/auth-store'
import { WalletAdjustDialog, WalletGrantDialog } from '../org-dialogs'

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

const testOrg: AdminOrg = {
  id: '81000000-0000-4000-8000-000000000001',
  name: 'Wallet Test Org',
  slug: 'wallet-test',
  kind: 'TEAM',
  settlement_currency: 'USD',
  customer_group_id: null,
  referral_code: 'WALLET',
  referred_by_org_id: null,
  min_balance_atoms: '0',
  max_concurrency: 50,
  is_internal: false,
  disabled: false,
  created_at: '2026-12-01T00:00:00.000Z',
  cash_atoms: '10000000000',
  balance_version: '1',
  frozen_debt: false,
}

describe('WalletAdjustDialog & WalletGrantDialog validation regressions', () => {
  beforeEach(() => {
    datetimeState.forceInvalidExpiry = false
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
        ],
      },
    }))
  })

  it('symptom: WalletAdjustDialog rejects leading plus sign like +50.00', async () => {
    const submittedBodies: Record<string, unknown>[] = []
    adminServer.on(`POST /orgs/${testOrg.id}/wallet/adjust`, ({ body }) => {
      submittedBodies.push(body as Record<string, unknown>)
      return { status: 200, body: { ok: true } }
    })

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const onClose = vi.fn()
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <WalletAdjustDialog org={testOrg} onClose={onClose} />
      </QueryClientProvider>
    )

    await userEvent.fill(screen.getByLabelText(/现金变动额/), '+50.00')
    await expect.element(screen.getByText('$60.00')).toBeVisible()
    await userEvent.fill(screen.getByLabelText('调账原因'), '对公汇款入账')
    await userEvent.click(screen.getByRole('checkbox'))
    await userEvent.click(screen.getByRole('button', { name: '确认调账' }))

    await vi.waitFor(() => expect(submittedBodies).toHaveLength(1))
    expect(submittedBodies[0]?.cash_delta_atoms).toBe('50000000000')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('symptom: WalletGrantDialog silently submits expires_at: null when non-empty expiresAt fails parsing', async () => {
    const grantRequests: unknown[] = []
    adminServer.on(`POST /orgs/${testOrg.id}/wallet/grants`, ({ body }) => {
      grantRequests.push(body)
      return { status: 201, body: { ok: true } }
    })

    datetimeState.forceInvalidExpiry = true
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const onClose = vi.fn()
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <WalletGrantDialog org={testOrg} onClose={onClose} />
      </QueryClientProvider>
    )

    await userEvent.fill(screen.getByLabelText(/赠金额度/), '100')
    await userEvent.fill(
      screen.getByLabelText('到期时间（可选）'),
      '2027-01-01T12:00'
    )
    await userEvent.fill(screen.getByLabelText('发放原因'), '试点赠金')
    await userEvent.click(screen.getByRole('button', { name: '确认发放' }))

    await expect.element(screen.getByText('到期时间格式无效')).toBeVisible()
    expect(grantRequests).toHaveLength(0)
    expect(onClose).not.toHaveBeenCalled()
  })
})

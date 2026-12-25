import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/money'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { type AdminOrg } from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { ActivationLinkDialog } from '../activation-link-dialog'
import { EditOrgDialog } from '../edit-org-dialog'
import {
  EditAllocationDialog,
  OrgAllocationForms,
} from '../org-allocation-forms'
import { WalletAdjustDialog } from '../wallet-adjust-dialog'
import { WalletGrantDialog } from '../wallet-grant-dialog'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const testOrg: AdminOrg = {
  id: '82000000-0000-4000-8000-000000000001',
  name: 'Frozen Org',
  slug: 'frozen-org',
  kind: 'TEAM',
  settlement_currency: 'USD',
  customer_group_id: null,
  referral_code: 'FROZEN',
  referred_by_org_id: null,
  min_balance_atoms: '0',
  max_concurrency: 50,
  is_internal: false,
  disabled: false,
  created_at: '2026-12-01T00:00:00.000Z',
  cash_atoms: '-5000000000',
  balance_version: '2',
  frozen_debt: true,
}

describe('Orgs regressions (P1 #12, P1 #18, P0 datetime-local step=1)', () => {
  beforeEach(() => {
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

  it('symptom: P1 #18 ActivationLinkDialog prevents accidental Escape or outside-click dismissal of one-time activation URL', async () => {
    const onClose = vi.fn()
    const screen = await render(
      <ActivationLinkDialog
        organizationName='Acme Team'
        ownerEmail='owner@acme.test'
        activation={{
          mail_job_id: '82000000-0000-4000-8000-000000000099',
          expires_at: '2026-12-27T00:00:00.000Z',
          activation_url: 'https://console.example.test/activate?token=once123',
        }}
        onClose={onClose}
      />
    )

    await expect
      .element(
        screen.getByText('https://console.example.test/activate?token=once123')
      )
      .toBeVisible()

    await userEvent.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    await expect
      .element(
        screen.getByText('https://console.example.test/activate?token=once123')
      )
      .toBeVisible()

    const overlay = document.querySelector('[data-slot="dialog-overlay"]')
    if (overlay) {
      overlay.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
      )
      overlay.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true })
      )
    }
    expect(onClose).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: '完成' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('symptom: P1 #12 WalletAdjustDialog invalidates admin-action-items after settling frozen debt', async () => {
    adminServer.on(`POST /orgs/${testOrg.id}/wallet/adjust`, () => ({
      body: { ok: true },
    }))
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <WalletAdjustDialog org={testOrg} onClose={vi.fn()} />
      </QueryClientProvider>
    )
    await userEvent.fill(screen.getByLabelText(/现金变动额/), '+20.00')
    await userEvent.fill(screen.getByLabelText('调账原因'), '结清欠费')
    await userEvent.click(screen.getByRole('checkbox'))
    await userEvent.click(screen.getByRole('button', { name: '确认调账' }))
    await vi.waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ['admin-action-items'],
      })
    )
  })

  it('symptom: P1 #12 EditOrgDialog invalidates admin-action-items after updating org', async () => {
    adminServer.on(`PATCH /orgs/${testOrg.id}`, () => ({
      body: { organization: { ...testOrg, name: 'Recovered Org' } },
    }))
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <EditOrgDialog org={testOrg} onClose={vi.fn()} />
      </QueryClientProvider>
    )
    await userEvent.clear(screen.getByLabelText('组织名称'))
    await userEvent.fill(screen.getByLabelText('组织名称'), 'Recovered Org')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await vi.waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ['admin-action-items'],
      })
    )
  })

  it('symptom: P1 #12 WalletGrantDialog sets step=1 on expiry input and invalidates admin-action-items', async () => {
    adminServer.on(`POST /orgs/${testOrg.id}/wallet/grant`, () => ({
      body: { ok: true },
    }))
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <WalletGrantDialog org={testOrg} onClose={vi.fn()} />
      </QueryClientProvider>
    )
    const expInput = screen.getByLabelText('到期时间（可选）')
    await expect.element(expInput).toBeVisible()
    expect(expInput.element().getAttribute('step')).toBe('1')
    await userEvent.fill(screen.getByLabelText(/赠金额度/), '10')
    await userEvent.fill(screen.getByLabelText('发放原因'), '补偿赠金')
    await userEvent.click(screen.getByRole('button', { name: '确认发放' }))
    await vi.waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ['admin-action-items'],
      })
    )
  })

  it('symptom: P0 OrgAllocationForms single allocation datetime-local input sets step=1', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <OrgAllocationForms
          org={testOrg}
          members={[
            {
              organization_id: testOrg.id,
              user_id: '82000000-0000-4000-8000-000000000051',
              role: 'MEMBER',
              suspended: false,
              email: 'member@acme.test',
              name: 'Member One',
              created_at: '2026-12-01T00:00:00.000Z',
              api_key_count: 1,
              allocation_id: null,
              allocated_atoms: null,
              spent_atoms: null,
              remaining_atoms: null,
              allocation_expires_at: null,
            },
          ]}
          mode='single'
          onClose={vi.fn()}
          onMutated={vi.fn()}
        />
      </QueryClientProvider>
    )
    const expInput = screen.getByLabelText('到期时间（可选）')
    await expect.element(expInput).toBeVisible()
    expect(expInput.element().getAttribute('step')).toBe('1')
  })

  it('symptom: P0 EditAllocationDialog datetime-local input sets step=1', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <EditAllocationDialog
          org={testOrg}
          allocation={{
            id: '82000000-0000-4000-8000-000000000061',
            organization_id: testOrg.id,
            user_id: '82000000-0000-4000-8000-000000000051',
            user_email: 'member@acme.test',
            currency: 'USD',
            allocated_atoms: '10000000000',
            spent_atoms: '0',
            remaining_atoms: '10000000000',
            expires_at: '2026-12-31T23:59:59.000Z',
            revoked_at: null,
            revoked_by_user_id: null,
            reason: null,
            allocation_version: '1',
            created_at: '2026-12-01T00:00:00.000Z',
          }}
          onClose={vi.fn()}
        />
      </QueryClientProvider>
    )
    const expInput = screen.getByLabelText('到期时间（可选）')
    await expect.element(expInput).toBeVisible()
    expect(expInput.element().getAttribute('step')).toBe('1')
  })
})

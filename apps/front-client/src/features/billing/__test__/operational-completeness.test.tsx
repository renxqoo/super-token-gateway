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

const orgId = '30000000-0000-4000-8000-000000000021'
const taskId = 'task_30000000-0000-4000-8000-000000000031'

function seedClientBase() {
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
      ],
    },
  }))
  clientServer.on('GET /orgs', () => ({
    body: {
      items: [
        {
          id: orgId,
          name: 'V10 Client Org',
          slug: 'v10-client-org',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: 'REF-V10',
          referred_by_org_id: '30000000-0000-4000-8000-000000000001',
          referred_by_org_name: 'Referrer Studio',
          referred_by_org_slug: 'referrer-studio',
          min_balance_atoms: '0',
          max_concurrency: 50,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
          member_role: 'OWNER',
        },
      ],
    },
  }))
}

describe('Client V10 operational completeness UI flows', () => {
  beforeEach(() => {
    clientServer.reset()
    useAuthStore.getState().clear()
    useWorkspaceStore.getState().reset()
    resetCurrencyRegistry()
    seedClientBase()
  })

  it('shows empty-state when no payment providers configured, cancels subscription, and shows grant_breakdown', async () => {
    let subStatus: 'ACTIVE' | 'CANCELLED' = 'ACTIVE'
    clientServer.on('GET /payments/providers', () => ({
      body: {
        providers: [
          {
            id: 'stripe',
            name: 'Stripe',
            enabled: false,
            supported_fiat_currencies: ['USD'],
          },
        ],
        enabled_providers: [],
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/wallet`, () => ({
      body: {
        organization_id: orgId,
        currency: 'USD',
        cash_atoms: '10000000000',
        grant_atoms: '4000000000',
        grant_remaining_atoms: '4000000000',
        subscription_atoms: subStatus === 'ACTIVE' ? '20000000000' : '0',
        subscription_remaining_atoms:
          subStatus === 'ACTIVE' ? '20000000000' : '0',
        available_atoms: subStatus === 'ACTIVE' ? '34000000000' : '14000000000',
        reserved_atoms: '0',
        frozen_debt: false,
        debt_atoms: '0',
        balance_version: '3',
        updated_at: '2026-12-20T00:00:00.000Z',
        grants: [],
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/orders`, () => ({
      body: { items: [], next_cursor: null },
    }))
    clientServer.on(`GET /orgs/${orgId}/subscription`, () => ({
      body: {
        subscription: {
          id: '30000000-0000-4000-8000-000000000077',
          organization_id: orgId,
          plan_id: '30000000-0000-4000-8000-000000000078',
          plan_code: 'pro-usd',
          plan_name: 'Pro Plan',
          currency: 'USD',
          status: subStatus,
          allowance_atoms: '25000000000',
          remaining_atoms: subStatus === 'ACTIVE' ? '20000000000' : '0',
          period_start: '2026-12-01T00:00:00.000Z',
          period_end: '2027-01-01T00:00:00.000Z',
          next_allowance_reset_at: '2027-01-01T00:00:00.000Z',
          external_subscription_id: null,
          updated_at: '2026-12-20T00:00:00.000Z',
        },
      },
    }))
    clientServer.on('GET /plans', () => ({ body: { items: [] } }))
    clientServer.on(`POST /orgs/${orgId}/subscription/cancel`, () => {
      subStatus = 'CANCELLED'
      return {
        body: {
          subscription_id: '30000000-0000-4000-8000-000000000077',
          status: 'CANCELLED',
          expired_atoms: '20000000000',
          transaction_id: '30000000-0000-4000-8000-000000000079',
          balance_version: '4',
          available_atoms: '14000000000',
        },
      }
    })
    clientServer.on(`GET /orgs/${orgId}/transactions`, () => ({
      body: {
        items: [
          {
            id: '30000000-0000-4000-8000-000000000088',
            organization_id: orgId,
            idempotency_key: 'usage-1',
            kind: 'USAGE_BATCH',
            currency: 'USD',
            sub_delta_atoms: '0',
            grant_delta_atoms: '-1500000000',
            cash_delta_atoms: '0',
            grant_breakdown: [
              {
                grant_id: 'abcdef12-0000-4000-8000-000000000001',
                delta_atoms: '-1500000000',
              },
            ],
            subscription_id: null,
            reference_type: 'usage_batch',
            reference_id: 'batch-1',
            balance_version: '3',
            created_at: '2026-12-21T00:00:00.000Z',
          },
        ],
        next_cursor: null,
      },
    }))

    const { screen } = await renderApp('/billing')
    await expect
      .element(screen.getByTestId('no-payment-providers-alert'))
      .toBeVisible()
    await expect.element(screen.getByText('实时可用现金')).toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: '前往兑换码充值' })
    )
    await expect
      .element(screen.getByRole('textbox', { name: '兑换码' }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('tab', { name: '订阅套餐' }))
    await userEvent.click(screen.getByRole('button', { name: '取消订阅' }))
    await userEvent.click(screen.getByRole('button', { name: '确认取消订阅' }))
    expect(
      clientServer.requestsTo(`POST /orgs/${orgId}/subscription/cancel`).length
    ).toBeGreaterThanOrEqual(1)

    await userEvent.click(screen.getByRole('tab', { name: '资金流水' }))
    await expect.element(screen.getByText('#abcdef')).toBeVisible()
  })

  it('triggers email verification on /account and cancels active async task on /logs', async () => {
    let verified = false
    clientServer.on('GET /auth/me', () => ({
      body: {
        user: { ...testSession.user, email_verified: verified },
        session: testSession.session,
        has_password: true,
        oauth_accounts: [],
      },
    }))
    clientServer.on('GET /auth/sessions', () => ({ body: { items: [] } }))
    clientServer.on('POST /auth/verify-email/request', () => ({
      status: 202,
      body: {
        accepted: true,
        mail_job_id: '30000000-0000-4000-8000-000000000051',
        expires_at: '2026-12-23T00:00:00.000Z',
      },
    }))
    clientServer.on('POST /auth/verify-email/confirm', () => {
      verified = true
      return { body: { verified: true, user_id: testSession.user.id } }
    })

    const acc = await renderApp('/account')
    await expect.element(acc.screen.getByText('邮箱地址尚未验证')).toBeVisible()
    await userEvent.click(
      acc.screen.getByRole('button', { name: '发送验证邮件' })
    )
    await expect
      .element(acc.screen.getByText('验证邮件已入队', { exact: true }))
      .toBeVisible()
    await userEvent.fill(
      acc.screen.getByLabelText('输入邮件中的验证令牌'),
      'verify-token-1234567890'
    )
    await userEvent.click(acc.screen.getByRole('button', { name: '确认验证' }))
    await expect.element(acc.screen.getByText('已验证')).toBeVisible()

    let taskStatus: 'PROCESSING' | 'CANCELLED' = 'PROCESSING'
    clientServer.on('GET /models', () => ({ body: { items: [] } }))
    clientServer.on(`GET /orgs/${orgId}/api-keys`, () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /orgs/${orgId}/request-logs`, () => ({
      body: { items: [], next_cursor: null },
    }))
    clientServer.on(`GET /orgs/${orgId}/async-tasks`, () => ({
      body: {
        items: [
          {
            id: taskId,
            request_id: '30000000-0000-4000-8000-000000000091',
            charge_id: null,
            organization_id: orgId,
            api_key_id: null,
            model_public_id: 'sora-2',
            operation: 'videos',
            status: taskStatus,
            user_cancelled: taskStatus === 'CANCELLED',
            failure_category:
              taskStatus === 'CANCELLED' ? 'USER_CANCELLED' : null,
            refund_eligibility:
              taskStatus === 'CANCELLED' ? 'DENIED_USER_CANCELLED' : 'PENDING',
            refund_tx_id: null,
            result_json: null,
            created_at: '2026-12-22T00:00:00.000Z',
            updated_at: '2026-12-22T00:00:00.000Z',
            completed_at: null,
          },
        ],
        next_cursor: null,
      },
    }))
    clientServer.on(`POST /orgs/${orgId}/async-tasks/${taskId}/cancel`, () => {
      taskStatus = 'CANCELLED'
      return { body: { task: { id: taskId, status: 'CANCELLED' } } }
    })

    const logs = await renderApp('/logs')
    await userEvent.click(logs.screen.getByRole('tab', { name: '异步任务' }))
    await userEvent.click(logs.screen.getByRole('button', { name: '取消任务' }))
    await userEvent.click(
      logs.screen.getByRole('button', { name: '确认取消任务' })
    )
    expect(
      clientServer.requestsTo(
        `POST /orgs/${orgId}/async-tasks/${taskId}/cancel`
      ).length
    ).toBeGreaterThanOrEqual(1)
  })
})

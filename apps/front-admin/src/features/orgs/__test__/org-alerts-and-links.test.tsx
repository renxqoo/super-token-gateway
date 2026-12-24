import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('Customer drawer alert rules & cross-page deep links', () => {
  const orgId = '22000000-0000-4000-8000-000000000001'

  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('symptom: P0-3 formats ERROR_RATE alerts as bps percentage with localized kind labels and exposes drawer quick links', async () => {
    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: orgId,
            name: 'Delta Systems',
            slug: 'delta-sys',
            kind: 'PERSONAL',
            settlement_currency: 'USD',
            customer_group_id: null,
            referral_code: 'DELTAREF',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 20,
            is_internal: false,
            owner_user_id: '22000000-0000-4000-8000-000000000099',
            owner_email: 'owner@delta.io',
            owner_name: 'Delta Owner',
            disabled: false,
            created_at: '2026-12-20T00:00:00.000Z',
            cash_atoms: '25000000000',
            balance_version: '1',
            frozen_debt: false,
            member_count: 1,
            active_allocation_count: 0,
          },
        ],
        next_cursor: null,
        total: 1,
      },
    }))
    adminServer.on(`GET /orgs/${orgId}/detail`, () => ({
      body: {
        organization: {
          id: orgId,
          name: 'Delta Systems',
          slug: 'delta-sys',
          kind: 'PERSONAL',
          settlement_currency: 'USD',
          customer_group_id: null,
          referral_code: 'DELTAREF',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          is_internal: false,
          owner_user_id: '22000000-0000-4000-8000-000000000099',
          owner_email: 'owner@delta.io',
          owner_name: 'Delta Owner',
          disabled: false,
          created_at: '2026-12-20T00:00:00.000Z',
        },
        budget_summary: {
          currency: 'USD',
          wallet_available_atoms: '25000000000',
          cash_atoms: '25000000000',
          frozen_debt: false,
          active_allocation_count: 0,
          total_allocated_atoms: '0',
          total_allocation_spent_atoms: '0',
          total_allocation_remaining_atoms: '0',
          overallocated: false,
        },
        billing_profile: null,
        routing_preferences: null,
        member_counts: { total: 1, suspended: 0 },
        active_api_key_count: 2,
      },
    }))
    adminServer.on(`GET /orgs/${orgId}/wallet/grants`, () => ({
      body: { items: [] },
    }))
    adminServer.on(`GET /orgs/${orgId}/alerts`, () => ({
      body: {
        rules: [
          {
            id: '22000000-0000-4000-8000-000000000101',
            organization_id: orgId,
            kind: 'ERROR_RATE',
            threshold_atoms: '500',
            webhook_url: 'https://hooks.delta.io/alerts',
            notify_email: null,
            cooldown_seconds: 300,
            enabled: true,
            last_triggered_at: null,
            created_at: '2026-12-20T00:00:00.000Z',
            updated_at: '2026-12-20T00:00:00.000Z',
          },
          {
            id: '22000000-0000-4000-8000-000000000102',
            organization_id: orgId,
            kind: 'LOW_BALANCE',
            threshold_atoms: '5000000000',
            webhook_url: null,
            notify_email: 'ops@delta.io',
            cooldown_seconds: 600,
            enabled: true,
            last_triggered_at: null,
            created_at: '2026-12-20T00:00:00.000Z',
            updated_at: '2026-12-20T00:00:00.000Z',
          },
          {
            id: '22000000-0000-4000-8000-000000000103',
            organization_id: orgId,
            kind: 'DAILY_SPEND',
            threshold_atoms: '10000000000',
            webhook_url: null,
            notify_email: 'ops@delta.io',
            cooldown_seconds: 600,
            enabled: true,
            last_triggered_at: null,
            created_at: '2026-12-20T00:00:00.000Z',
            updated_at: '2026-12-20T00:00:00.000Z',
          },
          {
            id: '22000000-0000-4000-8000-000000000104',
            organization_id: orgId,
            kind: 'MONTHLY_SPEND',
            threshold_atoms: '100000000000',
            webhook_url: null,
            notify_email: 'ops@delta.io',
            cooldown_seconds: 600,
            enabled: false,
            last_triggered_at: null,
            created_at: '2026-12-20T00:00:00.000Z',
            updated_at: '2026-12-20T00:00:00.000Z',
          },
        ],
        deliveries: [],
      },
    }))

    const { screen } = await renderApp('/orgs')
    await expect.element(screen.getByText('Delta Systems')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '账户详情' }))

    await expect.element(screen.getByText('错误率告警')).toBeVisible()
    await expect.element(screen.getByText('5.00% (500 bps)')).toBeVisible()
    await expect.element(screen.getByText('低余额告警')).toBeVisible()
    await expect.element(screen.getByText('$5.00')).toBeVisible()
    await expect.element(screen.getByText('单日消费告警')).toBeVisible()
    await expect.element(screen.getByText('$10.00')).toBeVisible()
    await expect.element(screen.getByText('月度消费告警')).toBeVisible()
    await expect.element(screen.getByText('$100.00')).toBeVisible()
    expect(screen.getByText('ERROR_RATE').query()).toBeNull()
    expect(screen.getByText('$0.0000005').query()).toBeNull()

    const logsLink = screen.getByRole('link', { name: '查看请求日志' })
    const keysLink = screen.getByRole('link', { name: '查看 API Keys' })
    await expect.element(logsLink).toBeVisible()
    await expect.element(keysLink).toBeVisible()
    expect(logsLink.element().getAttribute('href')).toContain(
      `/request-logs?organization_id=${orgId}`
    )
    expect(keysLink.element().getAttribute('href')).toContain(
      `/api-keys?organization_id=${orgId}`
    )
  })
})

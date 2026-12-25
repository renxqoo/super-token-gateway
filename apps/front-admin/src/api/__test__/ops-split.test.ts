import {
  auditLogsApi,
  billingApi,
  dashboardApi,
  invoicesApi,
  mailJobsApi,
  observabilityApi,
  opsApi,
  orgsApi,
  playgroundApi,
  settingsApi,
  usersApi,
} from '@/api'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type PaymentOrder } from '@/api/billing'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('API ops split barrel & DTO parity', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('re-exports every domain API method through opsApi barrel without dropping callers', () => {
    const domainApis = [
      dashboardApi,
      usersApi,
      orgsApi,
      invoicesApi,
      mailJobsApi,
      settingsApi,
      auditLogsApi,
      playgroundApi,
    ]
    for (const domainApi of domainApis) {
      for (const [key, fn] of Object.entries(domainApi)) {
        expect(opsApi[key as keyof typeof opsApi]).toBe(fn)
      }
    }
  })

  it('forwards before_request_id on observabilityApi.listRequestLogs and types FX fields on PaymentOrder', async () => {
    const cursorId = '95000000-0000-4000-8000-000000000001'
    adminServer.on('GET /request-logs', () => ({
      body: { items: [], next_cursor: null },
    }))
    adminServer.on('GET /orders', () => ({
      body: {
        items: [
          {
            id: '95000000-0000-4000-8000-000000000002',
            organization_id: '95000000-0000-4000-8000-000000000003',
            kind: 'TOPUP',
            plan_id: null,
            provider: 'stripe',
            external_id: 'cs_1',
            fiat_currency: 'USD',
            fiat_amount_cents: 1000,
            credit_currency: 'CNY',
            credit_atoms: '72000000000',
            bonus_atoms: '0',
            fx_rate_version_id: '95000000-0000-4000-8000-000000000004',
            fx_rate_snapshot: '7.200000',
            refunded_fiat_cents: 0,
            refunded_credit_atoms: '0',
            status: 'PAID',
            checkout_url: null,
            paid_at: '2026-12-20T00:00:00.000Z',
            created_at: '2026-12-20T00:00:00.000Z',
          } satisfies PaymentOrder,
        ],
        next_cursor: null,
      },
    }))

    await observabilityApi.listRequestLogs({
      before_started_at: '2026-12-20T00:00:00.000Z',
      before_request_id: cursorId,
    })
    expect(
      adminServer.requestsTo('GET /request-logs')[0]?.params
    ).toMatchObject({
      before_started_at: '2026-12-20T00:00:00.000Z',
      before_request_id: cursorId,
    })

    const orders = await billingApi.listOrders()
    expect(orders.items[0]?.fx_rate_version_id).toBe(
      '95000000-0000-4000-8000-000000000004'
    )
    expect(orders.items[0]?.fx_rate_snapshot).toBe('7.200000')
  })
})

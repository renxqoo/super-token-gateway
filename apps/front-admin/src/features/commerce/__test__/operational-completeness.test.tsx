import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const orgId = '80000000-0000-4000-8000-000000000001'
const subId = '80000000-0000-4000-8000-000000000011'
const invId = '80000000-0000-4000-8000-000000000021'
const userId = '80000000-0000-4000-8000-000000000031'
const codeId = '80000000-0000-4000-8000-000000000041'

function seedCommon() {
  adminServer.on('GET /quickstart/status', () => ({
    body: {
      initialized: true,
      has_super_admin: true,
      has_channel: true,
      has_model: true,
    },
  }))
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
}

describe('Admin V10 operational completeness UI flows', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    seedCommon()
  })

  it('renders global invoices void and I1-I6 conservation tabs on /orders', async () => {
    let invoiceStatus: 'ISSUED' | 'VOID' = 'ISSUED'
    adminServer.on('GET /orders', () => ({
      body: { items: [], next_cursor: null },
    }))
    adminServer.on('GET /invoices', () => ({
      body: {
        items: [
          {
            id: invId,
            organization_id: orgId,
            organization_name: 'Acme AI',
            organization_slug: 'acme-ai',
            payment_order_id: '80000000-0000-4000-8000-000000000099',
            invoice_number: 'INV-202612-AAA1',
            currency: 'USD',
            amount_cents: 5000,
            status: invoiceStatus,
            billing_profile: {},
            external_pdf_url: null,
            issued_at: '2026-12-20T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on(`POST /invoices/${invId}/void`, () => {
      invoiceStatus = 'VOID'
      return {
        body: {
          invoice: {
            id: invId,
            status: 'VOID',
          },
        },
      }
    })
    adminServer.on('GET /billing/conservation', () => ({
      body: {
        ok: true,
        checked_at: '2026-12-22T00:00:00.000Z',
        include_redis: true,
        invariants_checked: 6,
        violation_count: 0,
        violations: [],
        metrics: {
          i1_cash_drift_atoms: '0',
          i2_grant_drift_atoms: '0',
          i3_subscription_drift_atoms: '0',
          i4_charge_drift_atoms: '0',
          i4_refund_drift_atoms: '0',
          i4_duplicate_request_ids: 0,
          i5_bounds_violations: 0,
          i6_redis_drift_atoms: '0',
          i6_redis_reserved_atoms: '0',
          i6_redis_holds_count: 0,
          i6_key_spend_drift_atoms: '0',
          i6_member_allocation_drift_atoms: '0',
        },
        invariants: [
          { id: 'I1', name: 'Wallet Cash Conservation', ok: true, value: '0' },
          { id: 'I6', name: 'Redis Quota Cache Parity', ok: true, value: '0' },
        ],
      },
    }))

    const { screen } = await renderApp('/orders')
    await userEvent.click(screen.getByRole('tab', { name: '全局发票' }))
    await expect.element(screen.getByText('INV-202612-AAA1')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '作废发票' }))
    await userEvent.fill(screen.getByLabelText('作废原因'), '重新开票')
    await userEvent.click(screen.getByRole('button', { name: '确认作废' }))
    await expect
      .element(screen.getByText('已作废', { exact: true }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('tab', { name: '资金守恒核账' }))
    await expect
      .element(screen.getByText('核账通过：6 项不变量全部零偏差'))
      .toBeVisible()
    await expect
      .element(screen.getByText('Redis Quota Cache Parity'))
      .toBeVisible()
  })

  it('cancels tenant subscription on /plans and expires redeem code on /growth', async () => {
    let subStatus: 'ACTIVE' | 'CANCELLED' = 'ACTIVE'
    adminServer.on('GET /plans', () => ({ body: { items: [] } }))
    adminServer.on('GET /subscriptions', () => ({
      body: {
        items: [
          {
            id: subId,
            organization_id: orgId,
            organization_name: 'Sub Tenant',
            organization_slug: 'sub-tenant',
            plan_id: '80000000-0000-4000-8000-000000000012',
            plan_code: 'pro-usd',
            plan_name: 'Pro Monthly',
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
        ],
      },
    }))
    adminServer.on(`POST /subscriptions/${subId}/cancel`, () => {
      subStatus = 'CANCELLED'
      return {
        body: {
          subscription_id: subId,
          organization_id: orgId,
          status: 'CANCELLED',
          expired_atoms: '20000000000',
          transaction_id: '80000000-0000-4000-8000-000000000013',
          balance_version: '2',
          available_atoms: '0',
        },
      }
    })

    const { screen } = await renderApp('/plans')
    await userEvent.click(screen.getByRole('tab', { name: '租户订阅' }))
    await expect.element(screen.getByText('Sub Tenant')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '强制取消' }))
    await userEvent.click(screen.getByRole('button', { name: '确认强制取消' }))
    await expect.element(screen.getByText('CANCELLED')).toBeVisible()

    let expiresAt: string | null = null
    adminServer.on('GET /redeem-codes', () => ({
      body: {
        items: [
          {
            id: codeId,
            code_prefix: 'PROMO26',
            currency: 'USD',
            grant_atoms: '5000000000',
            expires_at: expiresAt,
            max_uses: 10,
            used_count: 1,
            created_at: '2026-12-20T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on('GET /referrals', () => ({ body: { items: [] } }))
    adminServer.on(`POST /redeem-codes/${codeId}/expire`, () => {
      expiresAt = '2026-12-22T00:00:00.000Z'
      return {
        body: {
          redeem_code: { id: codeId, expires_at: expiresAt },
        },
      }
    })

    const growth = await renderApp('/growth')
    await expect.element(growth.screen.getByText('PROMO26***')).toBeVisible()
    await userEvent.click(
      growth.screen.getByRole('button', { name: '立即失效' })
    )
    await userEvent.click(
      growth.screen.getByRole('button', { name: '确认失效' })
    )
    expect(
      adminServer.requestsTo(`POST /redeem-codes/${codeId}/expire`).length
    ).toBeGreaterThanOrEqual(1)
  })

  it('opens user detail sheet and triggers admin password reset', async () => {
    adminServer.on('GET /users', () => ({
      body: {
        items: [
          {
            id: userId,
            email: 'ops-target@example.com',
            email_verified: true,
            name: 'Target Dev',
            avatar_url: null,
            role: 'USER',
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on(`GET /users/${userId}/detail`, () => ({
      body: {
        user: {
          id: userId,
          email: 'ops-target@example.com',
          email_verified: true,
          name: 'Target Dev',
          avatar_url: null,
          role: 'USER',
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
        },
        has_password: true,
        memberships: [
          {
            organization_id: orgId,
            organization_name: 'Dev Team',
            organization_slug: 'dev-team',
            organization_kind: 'TEAM',
            settlement_currency: 'USD',
            role: 'OWNER',
            suspended: false,
            joined_at: '2026-12-02T00:00:00.000Z',
          },
        ],
        oauth_accounts: [],
        active_sessions_count: 2,
        active_sessions: [],
      },
    }))
    adminServer.on(`POST /users/${userId}/password-reset`, () => ({
      status: 202,
      body: {
        mail_job_id: '80000000-0000-4000-8000-000000000055',
        user_id: userId,
        email: 'ops-target@example.com',
        expires_at: '2026-12-22T01:00:00.000Z',
      },
    }))

    const { screen } = await renderApp('/users')
    await userEvent.click(screen.getByRole('button', { name: '详情' }))
    await expect.element(screen.getByText('Dev Team')).toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: '代发重置密码邮件' })
    )
    expect(
      adminServer.requestsTo(`POST /users/${userId}/password-reset`).length
    ).toBeGreaterThanOrEqual(1)
  })

  it('requires confirmation before promoting a user to SUPER_ADMIN and supports cursor pagination on /users', async () => {
    const nextCursor = {
      before_created_at: '2026-12-01T00:00:00.000000Z',
      before_id: userId,
    }
    adminServer.on('GET /users', ({ params }) => {
      if (params.before_id === userId) {
        return {
          body: {
            items: [
              {
                id: '80000000-0000-4000-8000-000000000032',
                email: 'page-two@example.com',
                email_verified: true,
                name: 'Second Page Dev',
                avatar_url: null,
                role: 'USER',
                disabled: false,
                created_at: '2026-11-30T00:00:00.000Z',
              },
            ],
            next_cursor: null,
            total: 2,
          },
        }
      }
      return {
        body: {
          items: [
            {
              id: userId,
              email: 'ops-target@example.com',
              email_verified: true,
              name: 'Target Dev',
              avatar_url: null,
              role: 'USER',
              disabled: false,
              created_at: '2026-12-01T00:00:00.000Z',
            },
          ],
          next_cursor: nextCursor,
          total: 2,
        },
      }
    })
    adminServer.on(`PATCH /users/${userId}`, () => ({
      body: {
        user: {
          id: userId,
          email: 'ops-target@example.com',
          email_verified: true,
          name: 'Renamed Dev',
          avatar_url: null,
          role: 'USER',
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      },
    }))
    adminServer.on('POST /platform-admins', () => ({
      status: 201,
      body: {
        user: {
          id: '66000000-0000-4000-8000-000000000099',
          email: 'new-ops@example.com',
          email_verified: true,
          name: 'New Ops',
          avatar_url: null,
          role: 'SUPER_ADMIN',
          disabled: false,
          created_at: '2026-12-23T00:00:00.000Z',
        },
      },
    }))

    const { screen } = await renderApp('/users')
    await expect.element(screen.getByText('共 2 条')).toBeVisible()
    expect(adminServer.requestsTo('GET /users')[0]?.params).toMatchObject({
      role: 'USER',
    })

    await userEvent.click(
      screen.getByRole('button', { name: '编辑用户 ops-target@example.com' })
    )
    expect(screen.getByRole('combobox', { name: '角色' }).query()).toBeNull()
    const nameInput = screen.getByLabelText('名称')
    await userEvent.clear(nameInput)
    await userEvent.fill(nameInput, 'Renamed Dev')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    await vi.waitFor(() =>
      expect(adminServer.requestsTo(`PATCH /users/${userId}`)).toHaveLength(1)
    )
    expect(adminServer.requestsTo(`PATCH /users/${userId}`)[0]?.body).toEqual({
      name: 'Renamed Dev',
    })

    await userEvent.click(screen.getByRole('button', { name: '下一页' }))
    await expect.element(screen.getByText('page-two@example.com')).toBeVisible()
    const userListReqs = adminServer.requestsTo('GET /users')
    expect(userListReqs.at(-1)?.params).toMatchObject({
      role: 'USER',
      before_created_at: nextCursor.before_created_at,
      before_id: nextCursor.before_id,
    })

    await userEvent.click(screen.getByRole('tab', { name: '平台管理员' }))
    await vi.waitFor(() =>
      expect(
        adminServer
          .requestsTo('GET /users')
          .some((req) => req.params.role === 'SUPER_ADMIN')
      ).toBe(true)
    )
    await userEvent.click(
      screen.getByRole('button', { name: /新建平台管理员/ })
    )
    await userEvent.fill(
      screen.getByLabelText('管理员邮箱'),
      'new-ops@example.com'
    )
    await userEvent.fill(screen.getByLabelText('姓名'), 'New Ops')
    await userEvent.fill(
      screen.getByLabelText('初始密码（至少 8 位）'),
      'OpsPass123!'
    )
    await userEvent.click(
      screen.getByRole('button', { name: '创建平台管理员' })
    )
    await vi.waitFor(() =>
      expect(adminServer.requestsTo('POST /platform-admins')).toHaveLength(1)
    )
    expect(adminServer.requestsTo('POST /platform-admins')[0]?.body).toEqual({
      email: 'new-ops@example.com',
      name: 'New Ops',
      password: 'OpsPass123!',
    })
  })
})

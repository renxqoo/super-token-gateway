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
    const confirmVoidButton = screen.getByRole('button', { name: '确认作废' })
    await expect.element(confirmVoidButton).toBeDisabled()
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: '确认永久作废该发票（ISSUED → VOID），知悉不可恢复。',
      })
    )
    await expect.element(confirmVoidButton).toBeEnabled()
    await userEvent.click(confirmVoidButton)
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
    await expect.element(screen.getByText('共 2 条').first()).toBeVisible()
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

  it('supports order quick-views, segmented chargeback refund, single-charge refund modal, and refund history on /orders', async () => {
    const orderId = '80000000-0000-4000-8000-000000000101'
    const chargeId = '80000000-0000-4000-8000-000000000102'

    adminServer.on('GET /orders', ({ params }) => ({
      body: {
        items:
          params.status === 'PENDING'
            ? []
            : [
                {
                  id: orderId,
                  organization_id: orgId,
                  kind: 'TOPUP',
                  plan_id: null,
                  provider: 'stripe',
                  external_id: 'cs_live_101',
                  fiat_currency: 'USD',
                  fiat_amount_cents: 50000,
                  credit_currency: 'USD',
                  credit_atoms: '500000000000',
                  bonus_atoms: '50000000000',
                  refunded_fiat_cents: 10000,
                  refunded_credit_atoms: '100000000000',
                  status: 'PARTIALLY_REFUNDED',
                  checkout_url: null,
                  paid_at: '2026-12-23T01:12:00.000Z',
                  created_at: '2026-12-23T01:12:00.000Z',
                },
              ],
        next_cursor: null,
      },
    }))
    adminServer.on(`GET /orders/${orderId}/refunds`, () => ({
      body: {
        items: [
          {
            id: '80000000-0000-4000-8000-000000000103',
            order_id: orderId,
            kind: 'REFUND',
            status: 'SUCCEEDED',
            external_refund_id: 're_history_001',
            fiat_cents: 10000,
            credit_atoms: '100000000000',
            bonus_clawback_atoms: '10000000000',
            referral_clawback_atoms: '0',
            reason: '部分退款记录',
            created_at: '2026-12-23T01:30:00.000Z',
          },
        ],
      },
    }))
    adminServer.on(`POST /orders/${orderId}/refund`, () => ({
      body: {
        applied: true,
        refund_id: '80000000-0000-4000-8000-000000000104',
        external_refund_id: 'chb_001',
        order_status: 'CHARGEBACK',
        credit_atoms: '400000000000',
        bonus_clawback_atoms: '40000000000',
        referral_clawback_atoms: '0',
        invoice_voided: true,
      },
    }))
    adminServer.on(`POST /charges/${chargeId}/refund`, () => ({
      body: {
        applied: true,
        transaction_id: '80000000-0000-4000-8000-000000000105',
        cash_refund_atoms: '2500000000',
        grant_refund_atoms: '0',
        refund_grant_id: null,
        balance_version: '12',
      },
    }))

    const { screen } = await renderApp('/orders')
    await expect.element(screen.getByText('$500.00').first()).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '待支付' }))
    await expect.element(screen.getByText('暂无匹配的支付订单')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '已退款/争议' }))
    await expect.element(screen.getByText('$500.00').first()).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '退款流水' }))
    await expect.element(screen.getByText('re_history_001')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '关闭' }).first())

    await userEvent.click(screen.getByRole('button', { name: '退款 / 拒付' }))
    await userEvent.click(
      screen.getByRole('radio', { name: '拒付 CHARGEBACK' })
    )
    await userEvent.fill(screen.getByLabelText('原因说明'), '发卡行争议扣款')
    const confirmOrderRefundButton = screen.getByRole('button', {
      name: '确认执行',
    })
    await expect.element(confirmOrderRefundButton).toBeDisabled()
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: '确认按比例追回余额/赠金/返佣并提交不可逆退款流水。',
      })
    )
    await expect.element(confirmOrderRefundButton).toBeEnabled()
    await userEvent.click(confirmOrderRefundButton)
    await expect
      .element(screen.getByText(/订单退款已完成（新状态：CHARGEBACK）/))
      .toBeVisible()
    expect(
      adminServer.requestsTo(`POST /orders/${orderId}/refund`)[0]?.body
    ).toMatchObject({
      fiat_cents: 40000,
      kind: 'CHARGEBACK',
      reason: '发卡行争议扣款',
    })

    await userEvent.click(screen.getByRole('button', { name: '单笔调用冲正' }))
    await userEvent.fill(
      screen.getByLabelText('调用账单 ID（charge_id UUID）'),
      chargeId
    )
    await userEvent.fill(screen.getByLabelText('退款金额（USD）'), '2.5')
    await userEvent.fill(screen.getByLabelText('退款原因'), '上游断流补偿')
    const confirmChargeRefundButton = screen.getByRole('button', {
      name: '执行单笔调用退款',
    })
    await expect.element(confirmChargeRefundButton).toBeDisabled()
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: '确认执行单笔调用冲正并写入不可篡改账本，该操作不可逆。',
      })
    )
    await expect.element(confirmChargeRefundButton).toBeEnabled()
    await userEvent.click(confirmChargeRefundButton)
    await expect.element(screen.getByText('单笔费用退款成功')).toBeVisible()
    expect(
      adminServer.requestsTo(`POST /charges/${chargeId}/refund`)[0]?.body
    ).toMatchObject({
      amount_atoms: '2500000000',
      reason: '上游断流补偿',
    })
  })

  it('creates a redeem code with one-time plaintext reveal banner and switches to referral rewards on /growth', async () => {
    const referralOrg = '80000000-0000-4000-8000-000000000201'
    adminServer.on('GET /redeem-codes', () => ({
      body: {
        items: [
          {
            id: codeId,
            code_prefix: 'STG-LAUN',
            currency: 'USD',
            grant_atoms: '50000000000',
            expires_at: null,
            max_uses: 100,
            used_count: 64,
            created_at: '2026-12-20T10:15:00.000Z',
          },
        ],
      },
    }))
    adminServer.on('POST /redeem-codes', () => ({
      status: 201,
      body: {
        code: 'STG-LAUNCH-2026-X9K4',
        redeem_code: {
          id: '80000000-0000-4000-8000-000000000202',
          code_prefix: 'STG-LAUN',
          currency: 'USD',
          grant_atoms: '50000000000',
          expires_at: null,
          max_uses: 50,
          used_count: 0,
          created_at: '2026-12-23T02:00:00.000Z',
        },
      },
    }))
    adminServer.on('GET /referrals', () => ({
      body: {
        items: [
          {
            id: '80000000-0000-4000-8000-000000000203',
            referrer_org_id: orgId,
            referee_org_id: referralOrg,
            trigger_type: 'FIRST_TOPUP',
            trigger_id: '80000000-0000-4000-8000-000000000204',
            currency: 'USD',
            reward_atoms: '15000000000',
            clawed_back_atoms: '0',
            wallet_grant_id: '80000000-0000-4000-8000-000000000205',
            created_at: '2026-12-22T12:00:00.000Z',
          },
        ],
      },
    }))

    const { screen } = await renderApp('/growth')
    await expect.element(screen.getByText('64 / 100')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '新建兑换码' }))
    await userEvent.clear(screen.getByLabelText('面值（USD）'))
    await userEvent.fill(screen.getByLabelText('面值（USD）'), '50')
    await userEvent.clear(screen.getByLabelText('最大可用次数'))
    await userEvent.fill(screen.getByLabelText('最大可用次数'), '50')
    await userEvent.click(screen.getByRole('button', { name: '创建兑换码' }))

    await expect.element(screen.getByText('STG-LAUNCH-2026-X9K4')).toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: '收起一次性兑换码提示' })
    )
    expect(screen.getByText('STG-LAUNCH-2026-X9K4').query()).toBeNull()

    await userEvent.click(screen.getByRole('tab', { name: '推广返佣记录' }))
    await expect.element(screen.getByText('首次充值')).toBeVisible()
    await expect.element(screen.getByText('$15.00')).toBeVisible()
  })
})

import { adminServer, errorReply, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('Overview, Commercial Operations, Wallet Adjust/Grant & Audit Logs', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('renders dual-currency gross margin overview and health counts', async () => {
    adminServer.on('GET /quickstart/status', () => ({
      body: {
        initialized: true,
        has_super_admin: true,
        has_channel: true,
        has_model: true,
      },
    }))
    adminServer.on('GET /dashboard/overview', () => ({
      body: {
        from: '2026-11-21',
        to: '2026-12-21',
        revenue_by_currency: {
          USD: {
            request_count: '1200',
            error_count: '12',
            customer_revenue_atoms: '150000000000',
            refunded_atoms: '10000000000',
            net_revenue_atoms: '140000000000',
            supplier_cost_usd_atoms: '80000000000',
          },
          POINTS: {
            request_count: '800',
            error_count: '4',
            customer_revenue_atoms: '25000000000',
            refunded_atoms: '0',
            net_revenue_atoms: '25000000000',
            supplier_cost_usd_atoms: '15000000000',
          },
        },
        usd_summary: {
          points_per_usd: '1000',
          net_customer_revenue_usd_atoms: '165000000000',
          supplier_cost_usd_atoms: '95000000000',
          gross_margin_usd_atoms: '70000000000',
        },
        organizations: {
          total: 24,
          active: 21,
          disabled: 3,
          frozen_debt: 2,
        },
        channel_health: {
          channels_total: 6,
          channels_enabled: 5,
          channels_auto_disabled: 1,
          keys_total: 12,
          keys_healthy: 10,
          keys_cooling_down: 1,
          keys_disabled: 1,
        },
      },
    }))

    const { screen } = await renderApp('/')

    await expect.element(screen.getByText('$165.00')).toBeVisible()
    await expect.element(screen.getByText('$95.00')).toBeVisible()
    await expect.element(screen.getByText('+$70.00')).toBeVisible()
    await expect
      .element(screen.getByText('25,000.00 pts').first())
      .toBeVisible()
    await expect.element(screen.getByText('欠费冻结 2')).toBeVisible()
    await expect.element(screen.getByText('冷却中 1')).toBeVisible()
  })

  it('renders dynamic CNY reporting summary and handles 409 currency_locked on org currency switch', async () => {
    const orgId = '99999999-9999-4999-8999-999999999901'
    adminServer.on('GET /quickstart/status', () => ({
      body: {
        initialized: true,
        has_super_admin: true,
        has_channel: true,
        has_model: true,
      },
    }))
    adminServer.on('GET /dashboard/overview', () => ({
      body: {
        from: '2026-11-21',
        to: '2026-12-21',
        reporting_base_currency: 'CNY',
        revenue_by_currency: {
          CNY: {
            request_count: '500',
            error_count: '2',
            customer_revenue_atoms: '725000000000',
            refunded_atoms: '0',
            net_revenue_atoms: '725000000000',
            supplier_cost_usd_atoms: '50000000000',
            subsidy_atoms: '0',
          },
        },
        reporting_summary: {
          currency: 'CNY',
          net_customer_revenue_atoms: '725000000000',
          supplier_cost_atoms: '362500000000',
          gross_margin_atoms: '362500000000',
          subsidy_atoms: '0',
          unconverted_currencies: [],
        },
        usd_summary: {
          points_per_usd: '1000',
          net_customer_revenue_usd_atoms: '100000000000',
          supplier_cost_usd_atoms: '50000000000',
          gross_margin_usd_atoms: '50000000000',
        },
        organizations: { total: 1, active: 1, disabled: 0, frozen_debt: 0 },
        channel_health: {
          channels_total: 1,
          channels_enabled: 1,
          channels_auto_disabled: 0,
          keys_total: 1,
          keys_healthy: 1,
          keys_cooling_down: 0,
          keys_disabled: 0,
        },
      },
    }))
    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: orgId,
            name: 'Locked CN Org',
            slug: 'locked-cn',
            kind: 'TEAM',
            settlement_currency: 'CNY',
            referral_code: 'LCKCN',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 20,
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
            cash_atoms: '88000000000',
            balance_version: '2',
            frozen_debt: false,
          },
        ],
      },
    }))
    adminServer.on(`PATCH /orgs/${orgId}`, () =>
      errorReply(
        409,
        'currency_locked',
        'Organization already has transactions and cannot switch currency'
      )
    )

    const { screen: ovScreen } = await renderApp('/')
    await expect.element(ovScreen.getByText('¥725.00').first()).toBeVisible()
    await expect.element(ovScreen.getByText('+¥362.50')).toBeVisible()

    const { screen: orgScreen } = await renderApp('/orgs')
    await expect.element(orgScreen.getByText('¥88.00')).toBeVisible()
    await userEvent.click(
      orgScreen.getByRole('button', { name: '编辑组织 Locked CN Org' })
    )
    await userEvent.click(orgScreen.getByRole('combobox', { name: '结算币种' }))
    await userEvent.click(orgScreen.getByRole('option', { name: /USD/ }))
    await userEvent.click(orgScreen.getByRole('button', { name: '保存' }))
    await expect
      .element(
        orgScreen.getByText('该组织已产生账务流水，结算币种已锁定，不可切换')
      )
      .toBeVisible()
  })

  it('triggers order refund and single-charge refund from /orders', async () => {
    const orderId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const chargeId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

    adminServer.on('GET /orders', () => ({
      body: {
        items: [
          {
            id: orderId,
            organization_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            kind: 'TOPUP',
            plan_id: null,
            provider: 'stripe',
            external_id: 'cs_test_1',
            fiat_currency: 'USD',
            fiat_amount_cents: 5000,
            credit_currency: 'USD',
            credit_atoms: '50000000000',
            bonus_atoms: '0',
            refunded_fiat_cents: 0,
            refunded_credit_atoms: '0',
            status: 'PAID',
            checkout_url: null,
            paid_at: '2026-12-20T00:00:00.000Z',
            created_at: '2026-12-20T00:00:00.000Z',
          },
        ],
        next_cursor: null,
      },
    }))
    adminServer.on(`POST /orders/${orderId}/refund`, () => ({
      body: {
        applied: true,
        refund_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        external_refund_id: 're_test_1',
        order_status: 'REFUNDED',
        credit_atoms: '50000000000',
        bonus_clawback_atoms: '0',
        referral_clawback_atoms: '0',
        invoice_voided: true,
      },
    }))
    adminServer.on(`POST /charges/${chargeId}/refund`, () => ({
      body: {
        applied: true,
        transaction_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        cash_refund_atoms: '1500000000',
        grant_refund_atoms: '0',
        refund_grant_id: null,
        balance_version: '9',
      },
    }))

    const { screen } = await renderApp('/orders')

    await expect.element(screen.getByText('$50.00').first()).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '退款 / 拒付' }))
    await userEvent.fill(screen.getByLabelText('原因说明'), '客户要求全额退款')
    await expect
      .element(screen.getByRole('button', { name: '确认执行' }))
      .toBeDisabled()
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: '确认按比例追回余额/赠金/返佣并提交不可逆退款流水。',
      })
    )
    await userEvent.click(screen.getByRole('button', { name: '确认执行' }))

    await expect
      .element(screen.getByText(/订单退款已完成（新状态：REFUNDED）/))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '单笔调用冲正' }))
    await userEvent.fill(
      screen.getByLabelText('调用账单 ID（charge_id UUID）'),
      chargeId
    )
    await userEvent.fill(screen.getByLabelText('退款金额（USD）'), '1.5')
    await userEvent.fill(screen.getByLabelText('退款原因'), '上游超时补偿')
    await expect
      .element(screen.getByRole('button', { name: '执行单笔调用退款' }))
      .toBeDisabled()
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: '确认执行单笔调用冲正并写入不可篡改账本，该操作不可逆。',
      })
    )
    await userEvent.click(
      screen.getByRole('button', { name: '执行单笔调用退款' })
    )

    await expect.element(screen.getByText('单笔费用退款成功')).toBeVisible()

    const orderRefundReqs = adminServer.requestsTo(
      `POST /orders/${orderId}/refund`
    )
    expect(orderRefundReqs).toHaveLength(1)
    const refundBody = orderRefundReqs[0]?.body as {
      fiat_cents: number
      kind: string
      reason: string
      idempotency_key: string
    }
    expect(refundBody).toMatchObject({
      fiat_cents: 5000,
      kind: 'REFUND',
      reason: '客户要求全额退款',
    })
    expect(refundBody.idempotency_key).toMatch(/^[0-9a-f-]{36}$/i)
    expect(
      adminServer.requestsTo(`POST /charges/${chargeId}/refund`)[0]?.body
    ).toMatchObject({
      amount_atoms: '1500000000',
      reason: '上游超时补偿',
    })
  })

  it('preserves refund idempotency_key across retries, resets on new dialog, supports PENDING status, and displays raw referral clawback atoms', async () => {
    const orderId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02'
    let attempts = 0
    adminServer.on('GET /orders', () => ({
      body: {
        items: [
          {
            id: orderId,
            organization_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            kind: 'TOPUP',
            plan_id: null,
            provider: 'wechat',
            external_id: 'wx_order_1',
            fiat_currency: 'USD',
            fiat_amount_cents: 5000,
            credit_currency: 'USD',
            credit_atoms: '50000000000',
            bonus_atoms: '0',
            refunded_fiat_cents: 0,
            refunded_credit_atoms: '0',
            status: 'PAID',
            checkout_url: null,
            paid_at: '2026-12-20T00:00:00.000Z',
            created_at: '2026-12-20T00:00:00.000Z',
          },
        ],
        next_cursor: null,
      },
    }))
    adminServer.on(`POST /orders/${orderId}/refund`, () => {
      attempts += 1
      if (attempts === 1) {
        return errorReply(502, 'psp_unavailable', 'Temporary PSP error')
      }
      return {
        body: {
          applied: true,
          refund_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd02',
          external_refund_id: 'wx_ref_pending_1',
          order_status: 'PARTIALLY_REFUNDED',
          refund_status: 'PENDING',
          credit_atoms: '10000000000',
          bonus_clawback_atoms: '0',
          referral_clawback_atoms: '1000000',
          invoice_voided: false,
        },
      }
    })

    const { screen } = await renderApp('/orders')

    await userEvent.click(screen.getByRole('button', { name: '退款 / 拒付' }))
    await userEvent.fill(screen.getByLabelText('原因说明'), '重试测试退款')
    await expect
      .element(screen.getByRole('button', { name: '确认执行' }))
      .toBeDisabled()
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: '确认按比例追回余额/赠金/返佣并提交不可逆退款流水。',
      })
    )
    await userEvent.click(screen.getByRole('button', { name: '确认执行' }))
    await expect.element(screen.getByText('Temporary PSP error')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '确认执行' }))
    await expect
      .element(screen.getByText(/订单退款处理中（新状态：PARTIALLY_REFUNDED）/))
      .toBeVisible()
    await expect
      .element(screen.getByText('退款处理中', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText(/1000000 atoms（按推荐人组织结算币种计）/))
      .toBeVisible()
    expect(screen.getByText(/\$0\.001/).query()).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: '退款 / 拒付' }))
    await userEvent.fill(screen.getByLabelText('原因说明'), '新对话框退款')
    await expect
      .element(screen.getByRole('button', { name: '确认执行' }))
      .toBeDisabled()
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: '确认按比例追回余额/赠金/返佣并提交不可逆退款流水。',
      })
    )
    await userEvent.click(screen.getByRole('button', { name: '确认执行' }))

    const reqs = adminServer.requestsTo(`POST /orders/${orderId}/refund`)
    expect(reqs).toHaveLength(3)
    const key1 = (reqs[0]?.body as { idempotency_key: string }).idempotency_key
    const key2 = (reqs[1]?.body as { idempotency_key: string }).idempotency_key
    const key3 = (reqs[2]?.body as { idempotency_key: string }).idempotency_key
    expect(key1).toBe(key2)
    expect(key3).not.toBe(key1)
  })

  it('preserves redirect query and hash parameters after admin sign-in', async () => {
    useAuthStore.getState().clear()
    adminServer.on('GET /auth/me', () =>
      errorReply(401, 'unauthorized', 'Not logged in')
    )
    adminServer.on('GET /quickstart/status', () => ({
      body: {
        initialized: true,
        has_super_admin: true,
        has_channel: true,
        has_model: true,
      },
    }))
    adminServer.on('POST /auth/login', () => ({
      body: { user: testSession.user, session: testSession.session },
    }))
    adminServer.on('GET /orders', () => ({
      body: { items: [], next_cursor: null },
    }))

    const { screen, router } = await renderApp(
      '/sign-in?redirect=%2Forders%3Fstatus%3DPAID%23latest'
    )
    await userEvent.fill(
      screen.getByLabelText('管理员邮箱'),
      'admin@example.test'
    )
    await userEvent.fill(screen.getByLabelText('密码'), 'password123')
    await userEvent.click(screen.getByRole('button', { name: '登录管理后台' }))

    await vi.waitFor(() =>
      expect(router.state.location.href).toBe('/orders?status=PAID#latest')
    )
  })

  it('executes org wallet adjust and grant dialogs from /orgs', async () => {
    const orgId = '99999999-9999-4999-8999-999999999999'

    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: orgId,
            name: 'Acme AI Team',
            slug: 'acme-ai',
            kind: 'TEAM',
            settlement_currency: 'POINTS',
            referral_code: 'ACME2026',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 50,
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
            cash_atoms: '-500000',
            balance_version: '4',
            frozen_debt: true,
          },
        ],
      },
    }))
    adminServer.on(`POST /orgs/${orgId}/wallet/adjust`, () => ({
      body: {
        applied: true,
        transaction_id: '10101010-1010-4010-8010-101010101010',
        audit_log_id: '20202020-2020-4020-8020-202020202020',
        balance_version: '5',
        cash_atoms: '99500000',
        available_atoms: '99500000',
        frozen_debt: false,
      },
    }))
    adminServer.on(`POST /orgs/${orgId}/wallet/grant`, () => ({
      body: {
        applied: true,
        transaction_id: '30303030-3030-4030-8030-303030303030',
        grant_id: '40404040-4040-4040-8040-404040404040',
        balance_version: '6',
        available_atoms: '149500000',
      },
    }))

    const { screen } = await renderApp('/orgs')

    await expect.element(screen.getByText('Acme AI Team')).toBeVisible()
    await expect.element(screen.getByText('欠费冻结').first()).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '调账' }))
    await expect
      .element(
        screen.getByRole('heading', { name: '钱包现金调账 · Acme AI Team' })
      )
      .toBeVisible()
    expect(screen.getByText('操作类型').query()).toBeNull()
    expect(
      screen.getByRole('button', { name: '发放赠金 Grant' }).query()
    ).toBeNull()
    await userEvent.fill(
      screen.getByLabelText('现金变动额（pts，支持负值）'),
      '100'
    )
    await userEvent.fill(screen.getByLabelText('调账原因'), '线下打款核销欠费')
    await expect
      .element(screen.getByRole('button', { name: '确认调账' }))
      .toBeDisabled()
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: '确认向 Acme AI Team 写入不可撤销的现金账本调账流水。',
      })
    )
    await userEvent.click(screen.getByRole('button', { name: '确认调账' }))

    const adjustReqs = adminServer.requestsTo(
      `POST /orgs/${orgId}/wallet/adjust`
    )
    expect(adjustReqs).toHaveLength(1)
    expect(adjustReqs[0]?.body).toMatchObject({
      cash_delta_atoms: '100000000',
      reason: '线下打款核销欠费',
    })

    await userEvent.click(screen.getByRole('button', { name: '赠金' }))
    await expect
      .element(screen.getByRole('heading', { name: '发放赠金 · Acme AI Team' }))
      .toBeVisible()
    expect(screen.getByText('操作类型').query()).toBeNull()
    expect(
      screen.getByRole('button', { name: '现金调账 Adjust' }).query()
    ).toBeNull()
    await userEvent.fill(screen.getByLabelText('赠金额度（pts）'), '50')
    await userEvent.fill(screen.getByLabelText('发放原因'), '大客户试点赠送')
    await userEvent.click(screen.getByRole('button', { name: '确认发放' }))

    const grantReqs = adminServer.requestsTo(`POST /orgs/${orgId}/wallet/grant`)
    expect(grantReqs).toHaveLength(1)
    expect(grantReqs[0]?.body).toMatchObject({
      amount_atoms: '50000000',
      reason: '大客户试点赠送',
    })
  })

  it('renders admin_audit_logs and inspects JSON payload in drawer', async () => {
    adminServer.on('GET /audit-logs', () => ({
      body: {
        items: [
          {
            id: '50505050-5050-4050-8050-505050505050',
            actor_user_id: testSession.user.id,
            action: 'wallet.admin_grant',
            target_type: 'organization',
            target_id: '99999999-9999-4999-8999-999999999999',
            payload: { amount_atoms: '50000000', reason: '大客户试点赠送' },
            ip: '127.0.0.1',
            created_at: '2026-12-21T08:00:00.000Z',
          },
        ],
        next_cursor: null,
      },
    }))

    const { screen } = await renderApp('/audit-logs')

    await expect.element(screen.getByText('wallet.admin_grant')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '查看负载' }))
    await expect
      .element(screen.getByText(/"amount_atoms": "50000000"/))
      .toBeVisible()

    await userEvent.keyboard('{Escape}')
    const auditReqCount = adminServer.requestsTo('GET /audit-logs').length
    await userEvent.fill(screen.getByPlaceholder('操作人 UUID'), 'invalid-uuid')
    await expect
      .element(screen.getByText('请输入完整有效的操作人 UUID'))
      .toBeVisible()
    expect(adminServer.requestsTo('GET /audit-logs')).toHaveLength(
      auditReqCount
    )
  })

  it('requires confirmation before toggling org disabled status and resets OrgAllocationsSheet state across orgs', async () => {
    const orgAId = '99999999-9999-4999-8999-99999999990a'
    const orgBId = '99999999-9999-4999-8999-99999999990b'
    const memberAId = '77777777-7777-4777-8777-77777777770a'
    const memberBId = '77777777-7777-4777-8777-77777777770b'
    let orgADisabled = false

    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: orgAId,
            name: 'Org Alpha',
            slug: 'org-alpha',
            kind: 'TEAM',
            settlement_currency: 'USD',
            referral_code: 'ALPHA',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 50,
            disabled: orgADisabled,
            created_at: '2026-12-01T00:00:00.000Z',
            cash_atoms: '10000000000',
            balance_version: '1',
            frozen_debt: false,
          },
          {
            id: orgBId,
            name: 'Org Beta',
            slug: 'org-beta',
            kind: 'TEAM',
            settlement_currency: 'USD',
            referral_code: 'BETA',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 50,
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
            cash_atoms: '20000000000',
            balance_version: '1',
            frozen_debt: false,
          },
        ],
        next_cursor: null,
        total: 2,
      },
    }))
    adminServer.on(`PATCH /orgs/${orgAId}`, ({ body }) => {
      orgADisabled = Boolean((body as { disabled?: boolean }).disabled)
      return { body: { organization: { id: orgAId, disabled: orgADisabled } } }
    })
    adminServer.on(`GET /orgs/${orgAId}/members`, () => ({
      body: {
        items: [
          {
            organization_id: orgAId,
            user_id: memberAId,
            role: 'OWNER',
            suspended: false,
            email: 'alpha@example.com',
            name: 'Alpha Member',
            created_at: '2026-12-01T00:00:00.000Z',
            api_key_count: 0,
            allocation_id: null,
            allocated_atoms: null,
            spent_atoms: null,
            remaining_atoms: null,
            allocation_expires_at: null,
          },
        ],
      },
    }))
    adminServer.on(`GET /orgs/${orgBId}/members`, () => ({
      body: {
        items: [
          {
            organization_id: orgBId,
            user_id: memberBId,
            role: 'OWNER',
            suspended: false,
            email: 'beta@example.com',
            name: 'Beta Member',
            created_at: '2026-12-01T00:00:00.000Z',
            api_key_count: 0,
            allocation_id: null,
            allocated_atoms: null,
            spent_atoms: null,
            remaining_atoms: null,
            allocation_expires_at: null,
          },
        ],
      },
    }))
    adminServer.on(`GET /orgs/${orgAId}/allocations`, () => ({
      body: { items: [] },
    }))
    adminServer.on(`GET /orgs/${orgBId}/allocations`, () => ({
      body: { items: [] },
    }))

    const { screen } = await renderApp('/orgs')
    await expect.element(screen.getByText('Org Alpha')).toBeVisible()
    await expect.element(screen.getByText('共 2 条')).toBeVisible()

    await userEvent.click(
      screen.getByRole('switch', { name: '切换组织 Org Alpha 启用状态' })
    )
    expect(adminServer.requestsTo(`PATCH /orgs/${orgAId}`)).toHaveLength(0)
    await expect
      .element(screen.getByRole('heading', { name: '确认停用组织' }))
      .toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '确认停用' }))
    expect(adminServer.requestsTo(`PATCH /orgs/${orgAId}`)).toHaveLength(1)
    expect(adminServer.requestsTo(`PATCH /orgs/${orgAId}`)[0]?.body).toEqual({
      disabled: true,
    })

    const allocButtons = screen.getByRole('button', { name: '成员配额' })
    await userEvent.click(allocButtons.nth(0))
    await expect.element(screen.getByText('组织管理：Org Alpha')).toBeVisible()
    await userEvent.fill(screen.getByLabelText(/配额上限/), '75.00')
    await userEvent.fill(
      screen.getByLabelText('分配原因（可选）'),
      'Org A note'
    )
    await userEvent.keyboard('{Escape}')

    await userEvent.click(allocButtons.nth(1))
    await expect.element(screen.getByText('组织管理：Org Beta')).toBeVisible()
    await expect.element(screen.getByLabelText(/配额上限/)).toHaveValue('')
    await expect
      .element(screen.getByLabelText('分配原因（可选）'))
      .toHaveValue('')
  })
})

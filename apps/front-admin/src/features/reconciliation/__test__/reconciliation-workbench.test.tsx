import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const reqId = 'aaaaaaaa-1111-4111-8111-111111111111'
const attId1 = 'aaaaaaaa-2222-4222-8222-222222222221'
const attId2 = 'aaaaaaaa-2222-4222-8222-222222222222'
const accId1 = 'aaaaaaaa-3333-4333-8333-333333333331'
const accId2 = 'aaaaaaaa-3333-4333-8333-333333333332'
const chId1 = 'aaaaaaaa-4444-4444-8444-444444444441'
const chId2 = 'aaaaaaaa-4444-4444-8444-444444444442'
const baId = 'aaaaaaaa-5555-4555-8555-555555555555'

function stubCommonAdminLists() {
  for (const path of [
    '/billing-accounts',
    '/upstream-accounts',
    '/channels',
    '/currencies',
    '/finance/reconciliation/budgets',
    '/finance/reconciliation/policies',
  ]) {
    adminServer.on(`GET ${path}`, () => ({
      body: { items: [], total: 0, limit: 20, offset: 0 },
    }))
  }
}

describe('financial reconciliation workbench upgrades', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    stubCommonAdminLists()
  })

  it('symptom: REVIEW receipts never showed row review action; supports multi-attempt selection without manual UUID entry', async () => {
    adminServer.on('GET /finance/reconciliation/cases', () => ({
      body: {
        data: [
          {
            request_id: reqId,
            billing_account_id: baId,
            billing_account_name: '企业美元主账户',
            currency: 'USD',
            model: 'gpt-5',
            operation: 'chat',
            state: 'UNKNOWN',
            created_at: '2026-12-08T00:00:00.000Z',
            reconciliation_reason: 'usage_missing',
            held_atoms: '2000000000000000000',
            supplier_holds: [
              {
                attempt_id: attId1,
                account_id: accId1,
                account_name: 'OpenAI 备选账户',
                channel_id: chId1,
                channel_name: 'OpenAI 渠道 A',
                currency: 'USD',
                held_atoms: '1000000000000000000',
                state: 'RELEASED',
                provider_request_id: 'req_a',
              },
              {
                attempt_id: attId2,
                account_id: accId2,
                account_name: 'Anthropic 主账户',
                channel_id: chId2,
                channel_name: 'Anthropic 渠道 B',
                currency: 'USD',
                held_atoms: '1500000000000000000',
                state: 'UNKNOWN',
                provider_request_id: 'req_b',
              },
            ],
            waived_at: null,
            receipts: [
              {
                attempt_id: attId2,
                state: 'REVIEW',
                result: 'incomplete_customer_usage',
                evidence_ref: 'bill-review-99',
              },
            ],
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
        counts: { total: 1, unknown: 1, overrun: 0, review: 1, released: 0 },
      },
    }))
    adminServer.on('POST /finance/reconciliation/receipts', () => ({
      body: { results: [{ attempt_id: attId2, status: 'accepted' }] },
    }))
    adminServer.on(
      `POST /finance/reconciliation/receipts/${attId2}/review`,
      () => ({ body: { attempt_id: attId2, state: 'PENDING' } })
    )

    const { screen } = await renderApp('/finance/reconciliation')
    await expect.element(screen.getByText('缺少上游用量')).toBeVisible()
    await expect.element(screen.getByText('Anthropic 主账户')).toBeVisible()
    await expect
      .element(screen.getByText('待复核', { exact: true }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '操作' }))
    await expect
      .element(screen.getByRole('menuitem', { name: '复核凭证' }))
      .toBeVisible()
    await userEvent.click(screen.getByRole('menuitem', { name: '登记凭证' }))

    await expect
      .element(screen.getByLabelText('选择要对账的上游调用（共 2 次尝试）'))
      .toBeVisible()
    await userEvent.fill(screen.getByLabelText('凭证编号'), 'vendor-inv-2026')
    await userEvent.fill(screen.getByLabelText('上游成本金额'), '1.25')
    await userEvent.click(screen.getByRole('button', { name: '提交凭证' }))

    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo('POST /finance/reconciliation/receipts')
      ).toHaveLength(1)
    )
    const submitted = (
      adminServer.requestsTo('POST /finance/reconciliation/receipts')[0]
        ?.body as { receipts: Record<string, unknown>[] }
    ).receipts[0]
    expect(submitted?.attempt_id).toBe(attId2)
    expect(submitted?.account_id).toBe(accId2)
    expect(submitted?.channel_id).toBe(chId2)
    expect(submitted?.supplier_cost_atoms).toBe('1250000000000000000')

    await userEvent.click(screen.getByRole('button', { name: '操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '复核凭证' }))
    await expect
      .element(screen.getByText('incomplete_customer_usage'))
      .toBeVisible()
    await userEvent.fill(screen.getByLabelText('复核凭证编号'), 'review-ok-1')
    await userEvent.fill(screen.getByLabelText('复核原因'), '已核对用量并放行')
    await userEvent.click(screen.getByRole('button', { name: '提交复核' }))

    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(
          `POST /finance/reconciliation/receipts/${attId2}/review`
        )
      ).toHaveLength(1)
    )
  })

  it('auto-adjusts supplier balance discrepancy and confirms overrun directly from the reconciliation list', async () => {
    adminServer.on('GET /finance/reconciliation/cases', () => ({
      body: {
        data: [
          {
            request_id: reqId,
            billing_account_id: baId,
            billing_account_name: '企业美元主账户',
            currency: 'USD',
            model: 'gpt-5',
            operation: 'chat',
            state: 'SETTLED',
            created_at: '2026-12-08T00:00:00.000Z',
            held_atoms: '1000000000000000000',
            supplier_holds: [
              {
                attempt_id: attId1,
                account_id: accId1,
                account_name: 'OpenAI 主账户',
                channel_id: chId1,
                channel_name: 'OpenAI 直连',
                currency: 'USD',
                held_atoms: '1000000000000000000',
                state: 'SETTLED',
                overrun: {
                  state: 'PENDING',
                  supplier_cost_atoms: '4000000000000000000',
                  excess_atoms: '3000000000000000000',
                },
              },
            ],
            waived_at: null,
            receipts: [],
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
        counts: { total: 1, unknown: 0, overrun: 1, review: 0, released: 0 },
      },
    }))
    adminServer.on('GET /finance/transactions', () => ({
      body: { items: [], total: 0, limit: 200, offset: 0 },
    }))
    adminServer.on(`POST /upstream-accounts/${accId1}/adjustments`, () => ({
      body: { operation_id: 'op-1' },
    }))
    adminServer.on(
      `POST /finance/requests/${reqId}/attempts/${attId1}/resolve`,
      () => ({ body: { replayed: false, state: 'SETTLED' } })
    )

    const { screen } = await renderApp('/finance/reconciliation')
    await expect.element(screen.getByText('上游预扣：')).toBeVisible()
    await expect.element(screen.getByText('上游入账：')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '复核超额' }))

    const costInput = screen.getByLabelText('账单金额')
    await userEvent.clear(costInput)
    await userEvent.fill(costInput, '3.5')
    await expect
      .element(screen.getByText('检测到账单差额，需要同步登记上游调账'))
      .toBeVisible()
    await userEvent.fill(screen.getByLabelText('凭证编号'), 'openai-inv-1209')
    await userEvent.fill(
      screen.getByLabelText('原因'),
      '供应商月结账单实收 3.5 USD'
    )
    await userEvent.click(screen.getByRole('button', { name: '确认复核' }))

    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(
          `POST /finance/requests/${reqId}/attempts/${attId1}/resolve`
        )
      ).toHaveLength(1)
    )
    expect(
      adminServer.requestsTo(`POST /upstream-accounts/${accId1}/adjustments`)
    ).toHaveLength(0)
    expect(
      adminServer.requestsTo(
        `POST /finance/requests/${reqId}/attempts/${attId1}/resolve`
      )[0]?.body
    ).toMatchObject({
      action: 'CONFIRM_OVERRUN',
      supplier_cost_atoms: '3500000000000000000',
      auto_adjust: true,
      evidence_ref: 'openai-inv-1209',
    })
  })

  it('renders supplier and customer period statements and triggers full CSV export', async () => {
    adminServer.on('GET /finance/reconciliation/cases', () => ({
      body: {
        data: [],
        total: 0,
        limit: 20,
        offset: 0,
        counts: { total: 0, unknown: 0, overrun: 0, review: 0, released: 0 },
      },
    }))
    adminServer.on('GET /finance/statements/suppliers', () => ({
      body: {
        from: null,
        to: null,
        account_id: null,
        currency: null,
        items: [
          {
            account_id: accId1,
            account_name: 'OpenAI 生产账户',
            account_state: 'ACTIVE',
            currency: 'USD',
            opening_balance_atoms: '10000000000000000000',
            period_recharge_atoms: '5000000000000000000',
            period_cost_atoms: '3000000000000000000',
            period_adjustment_net_atoms: '0',
            closing_balance_atoms: '12000000000000000000',
            live_balance_atoms: '12000000000000000000',
            live_reserved_atoms: '0',
            unknown_reserved_atoms: '0',
            unknown_attempt_count: 0,
            pending_overrun_count: 0,
            pending_overrun_excess_atoms: '0',
            reconciled: true,
          },
        ],
        totals_by_currency: [
          {
            currency: 'USD',
            account_count: 1,
            opening_balance_atoms: '10000000000000000000',
            period_recharge_atoms: '5000000000000000000',
            period_cost_atoms: '3000000000000000000',
            period_adjustment_net_atoms: '0',
            closing_balance_atoms: '12000000000000000000',
            live_balance_atoms: '12000000000000000000',
            live_reserved_atoms: '0',
            unknown_reserved_atoms: '0',
            unknown_attempt_count: 0,
            pending_overrun_count: 0,
            pending_overrun_excess_atoms: '0',
            reconciled: true,
          },
        ],
      },
    }))
    adminServer.on('GET /finance/statements/customers', () => ({
      body: {
        from: null,
        to: null,
        billing_account_id: null,
        currency: null,
        items: [
          {
            wallet_id: 'w-1',
            billing_account_id: baId,
            billing_account_name: '星河企业主账户',
            org_name: '星河科技',
            currency: 'USD',
            opening_balance_atoms: '20000000000000000000',
            opening_debt_atoms: '0',
            opening_net_atoms: '20000000000000000000',
            period_credit_atoms: '10000000000000000000',
            period_cash_topup_atoms: '10000000000000000000',
            period_grant_atoms: '0',
            period_consumed_atoms: '4000000000000000000',
            period_refunded_atoms: '1000000000000000000',
            period_expired_atoms: '0',
            period_transfer_net_atoms: '0',
            period_adjustment_net_atoms: '0',
            closing_balance_atoms: '27000000000000000000',
            closing_debt_atoms: '0',
            closing_net_atoms: '27000000000000000000',
            live_available_atoms: '27000000000000000000',
            live_reserved_atoms: '0',
            live_debt_atoms: '0',
            manual_frozen: false,
            evidence_disputed: false,
            reconciled: true,
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
        totals_by_currency: [],
      },
    }))
    adminServer.on('GET /finance/export', () => ({
      body: 'account_name,currency\nOpenAI 生产账户,USD\n',
    }))

    const { screen } = await renderApp(
      '/finance/reconciliation?tab=supplier-statements'
    )
    await expect.element(screen.getByText('OpenAI 生产账户')).toBeVisible()
    await expect.element(screen.getByText('账平').first()).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '导出 CSV' }))
    await vi.waitFor(() =>
      expect(adminServer.requestsTo('GET /finance/export')).toHaveLength(1)
    )
    expect(adminServer.requestsTo('GET /finance/export')[0]?.params.type).toBe(
      'supplier_statement'
    )

    await userEvent.click(screen.getByRole('tab', { name: '客户对账单' }))
    await expect
      .element(screen.getByText('星河企业主账户（USD）'))
      .toBeVisible()
    await expect.element(screen.getByText('星河科技')).toBeVisible()
  })

  it('shows currency on HoldsPage and contextual back link on RequestPage', async () => {
    adminServer.on('GET /finance/holds', () => ({
      body: {
        items: [
          {
            currency: 'USD',
            requestId: reqId,
            billing_account_id: baId,
            walletId: 'w-1',
            apiKeyId: null,
            enterpriseMemberId: null,
            operation: 'chat',
            model: 'gpt-5',
            heldAtoms: '500000000000000000',
            creditAtoms: '0',
            supplierLeaseId: null,
            supplierHolds: [],
            state: 'UNKNOWN',
            expiresAt: '2026-12-09T01:00:00.000Z',
            createdAt: '2026-12-09T00:00:00.000Z',
            closedAt: null,
            reconciliationStartedAt: null,
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
      },
    }))
    adminServer.on(`GET /finance/requests/${reqId}`, () => ({
      body: { hold: null, charge: null, entries: [], diagnostics: null },
    }))

    const { screen, router } = await renderApp('/finance/ledger')
    await expect.element(screen.getByText(/0\.50\s*USD/)).toBeVisible()

    await router.navigate({
      to: '/requests/$requestId',
      params: { requestId: reqId },
      search: { from: 'reconciliation' },
    })
    await expect
      .element(screen.getByRole('link', { name: '返回财务对账工作台' }))
      .toBeVisible()
  })
})

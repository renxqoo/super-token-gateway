import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('Global Request Logs, Charges CSV/Refund & Async Tasks Manual Review', () => {
  const requestId = '33333333-3333-4333-8333-333333333301'
  const chargeId = '44444444-4444-4444-8444-444444444401'
  const taskId = '55555555-5555-4555-8555-555555555501'
  const orgId = '66666666-6666-4666-8666-666666666601'
  const channelId = '77777777-7777-4777-8777-777777777701'

  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('inspects request log failover attempts & triggers single-charge refund + CSV export', async () => {
    const sampleLog = {
      request_id: requestId,
      started_at: '2026-12-22T08:30:00.000Z',
      charge_id: chargeId,
      organization_id: orgId,
      organization_name: 'Acme Lab',
      api_key_id: '88888888-8888-4888-8888-888888888801',
      api_key_name: 'prod-key',
      api_key_prefix: 'sk_live_abc',
      operation: 'chat',
      model_public_id: 'openai/gpt-4o',
      channel_id: channelId,
      channel_name: 'OpenAI Primary',
      http_status: 200,
      duration_ms: 950,
      ttft_ms: 240,
      error_code: null,
      error_message: null,
      response_id: 'chatcmpl-123',
      app_referer: null,
      app_title: null,
      tags: ['prod'],
      attempts: [
        {
          channel_id: channelId,
          channel_key_hint: 'sk-...1111',
          upstream_model: 'gpt-4o-backup',
          status: 503,
          latency_ms: 180,
          retry_kind: 'retryable',
          error_code: 'upstream_503',
        },
        {
          channel_id: channelId,
          channel_key_hint: 'sk-...2222',
          upstream_model: 'gpt-4o',
          status: 200,
          latency_ms: 770,
          ttft_ms: 240,
        },
      ],
    }

    const sampleCharge = {
      id: chargeId,
      request_id: requestId,
      created_at: '2026-12-22T08:30:01.000Z',
      organization_id: orgId,
      organization_name: 'Acme Lab',
      api_key_id: '88888888-8888-4888-8888-888888888801',
      model_id: '99999999-9999-4999-8999-999999999901',
      model_public_id: 'openai/gpt-4o',
      channel_id: channelId,
      channel_name: 'OpenAI Primary',
      channel_key_id: null,
      operation: 'chat',
      status: 'SETTLED' as const,
      input_tokens: '1200',
      output_tokens: '350',
      cache_read_tokens: '0',
      cache_write_5m_tokens: '0',
      cache_write_1h_tokens: '0',
      reasoning_tokens: '0',
      media_units: '0',
      customer_currency: 'USD',
      customer_cost_atoms: '2500000000',
      sub_deducted_atoms: '0',
      grant_deducted_atoms: '0',
      cash_deducted_atoms: '2500000000',
      refunded_atoms: '0',
      supplier_currency: 'USD',
      supplier_cost_atoms: '1500000000',
      supplier_cost_usd_atoms: '1500000000',
      subsidy_atoms: '0',
      fx_rate_snapshot: null,
      pricing_snapshot: { version_id: 'pv-1', matched_modifier: 'off_peak' },
      member_user_id: null,
      response_id: 'chatcmpl-123',
      latency_ms: 950,
      ttft_ms: 240,
      error_code: null,
    }

    adminServer.on('GET /channels', () => ({ body: { items: [] } }))
    adminServer.on('GET /request-logs', () => ({
      body: { items: [sampleLog], next_cursor: null },
    }))
    adminServer.on(`GET /request-logs/${requestId}`, () => ({
      body: { request_log: sampleLog, charge: sampleCharge },
    }))
    adminServer.on(`POST /charges/${chargeId}/refund`, () => ({
      body: {
        applied: true,
        transaction_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01',
        cash_refund_atoms: '2500000000',
        grant_refund_atoms: '0',
        refund_grant_id: null,
        balance_version: '3',
      },
    }))
    adminServer.on('GET /charges', () => ({
      body: { items: [sampleCharge], next_cursor: null },
    }))
    adminServer.on('GET /charges/export.csv', () => ({
      body: 'id,request_id\n4444,3333\n',
      headers: { 'content-type': 'text/csv; charset=utf-8' },
    }))

    const { screen } = await renderApp('/request-logs')

    await expect.element(screen.getByText('openai/gpt-4o')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '诊断详情' }))
    await expect.element(screen.getByText('gpt-4o-backup')).toBeVisible()
    await expect
      .element(screen.getByText(/"matched_modifier": "off_peak"/))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '单笔退款' }))
    await userEvent.fill(screen.getByLabelText('退款原因'), '故障切换异常补偿')
    const confirmRefundButton = screen.getByRole('button', { name: '确认退款' })
    await expect.element(confirmRefundButton).toBeDisabled()
    await userEvent.click(
      screen.getByRole('checkbox', {
        name: '确认执行消费退款并写入不可篡改账本，该操作不可逆。',
      })
    )
    await expect.element(confirmRefundButton).toBeEnabled()
    await userEvent.click(confirmRefundButton)

    const refundReqs = adminServer.requestsTo(
      `POST /charges/${chargeId}/refund`
    )
    expect(refundReqs).toHaveLength(1)
    expect(refundReqs[0]?.body).toMatchObject({
      amount_atoms: '2500000000',
      reason: '故障切换异常补偿',
    })

    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('tab', { name: '全局账单明细' }))
    await expect.element(screen.getByText('$2.50').first()).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '导出 CSV' }))
    expect(adminServer.requestsTo('GET /charges/export.csv')).toHaveLength(1)
  })

  it('resolves MANUAL_REVIEW async task refund from /async-tasks', async () => {
    let resolved = false

    adminServer.on('GET /async-tasks', () => ({
      body: {
        items: [
          {
            id: taskId,
            public_id: `task_${taskId}`,
            request_id: requestId,
            charge_id: chargeId,
            organization_id: orgId,
            organization_name: 'Video Studio',
            api_key_id: null,
            channel_id: channelId,
            channel_key_id: null,
            model_public_id: 'openai/sora-2',
            operation: 'videos',
            upstream_task_id: 'vid_999',
            status: 'FAILED',
            user_cancelled: false,
            upstream_billed: false,
            failure_category: 'UNKNOWN',
            refund_eligibility: resolved ? 'AUTO_REFUNDED' : 'MANUAL_REVIEW',
            refund_tx_id: null,
            result_json: { error: 'timeout' },
            charge_currency: 'USD',
            charge_cost_atoms: '5000000000',
            charge_refunded_atoms: resolved ? '5000000000' : '0',
            created_at: '2026-12-22T07:00:00.000Z',
            updated_at: '2026-12-22T07:10:00.000Z',
            completed_at: '2026-12-22T07:10:00.000Z',
          },
        ],
        next_cursor: null,
      },
    }))
    adminServer.on(`POST /async-tasks/${taskId}/resolve`, () => {
      resolved = true
      return {
        body: {
          task: {
            id: taskId,
            public_id: `task_${taskId}`,
            refund_eligibility: 'AUTO_REFUNDED',
          },
          action: 'REFUND',
          refunded: true,
          refunded_atoms: '5000000000',
          transaction_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01',
        },
      }
    })

    const { screen } = await renderApp('/async-tasks')

    await expect.element(screen.getByText('Video Studio')).toBeVisible()
    await expect
      .element(screen.getByText('待人工复核', { exact: true }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '复核处理' }))
    await userEvent.fill(
      screen.getByLabelText('复核说明'),
      '确认上游未计费且生成失败'
    )
    await userEvent.click(screen.getByRole('button', { name: '批准退款' }))

    const resolveReqs = adminServer.requestsTo(
      `POST /async-tasks/${taskId}/resolve`
    )
    expect(resolveReqs).toHaveLength(1)
    expect(resolveReqs[0]?.body).toEqual({
      action: 'APPROVE_REFUND',
      reason: '确认上游未计费且生成失败',
    })
    await expect.element(screen.getByText('已自动退款')).toBeVisible()
  })

  it('renders archived usage charge months on /request-logs and redeem code claims on /growth', async () => {
    const codeId = 'cccccccc-cccc-4ccc-8ccc-cccccccccc01'
    adminServer.on('GET /request-logs', () => ({
      body: { items: [], next_cursor: null },
    }))
    adminServer.on('GET /archives/usage-charges', () => ({
      body: {
        items: [
          {
            month_start: '2025-01-01',
            month_end: '2025-02-01T00:00:00.000Z',
            currency: 'USD',
            charge_rows: '1200',
            total_customer_cost_atoms: '9500000000',
            total_sub_deducted_atoms: '0',
            total_grant_deducted_atoms: '500000000',
            total_cash_deducted_atoms: '9000000000',
            total_refunded_atoms: '0',
            total_supplier_cost_usd_atoms: '4200000000',
            manifest_sha256: 'a'.repeat(64),
            dropped_at: '2025-02-03T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on('GET /redeem-codes', () => ({
      body: {
        items: [
          {
            id: codeId,
            code_prefix: 'LAUNCH',
            currency: 'USD',
            grant_atoms: '5000000000',
            expires_at: null,
            max_uses: 10,
            used_count: 1,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on('GET /referrals', () => ({ body: { items: [] } }))
    adminServer.on(`GET /redeem-codes/${codeId}/claims`, () => ({
      body: {
        items: [
          {
            code_id: codeId,
            organization_id: orgId,
            organization_name: 'Acme Studio',
            organization_slug: 'acme-studio',
            wallet_grant_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd01',
            currency: 'USD',
            grant_atoms: '5000000000',
            remaining_atoms: '3000000000',
            claimed_at: '2026-12-10T08:00:00.000Z',
          },
        ],
      },
    }))

    const { screen } = await renderApp('/request-logs')
    await userEvent.click(screen.getByRole('tab', { name: '冷月归档' }))
    await expect.element(screen.getByText('2025-01')).toBeVisible()
    await expect.element(screen.getByText('1,200')).toBeVisible()

    const { screen: growthScreen } = await renderApp('/growth')
    await userEvent.click(
      growthScreen.getByRole('button', { name: '领取明细' })
    )
    await expect.element(growthScreen.getByText('Acme Studio')).toBeVisible()
    await expect.element(growthScreen.getByText('$3.00')).toBeVisible()
  })

  it('pauses queries and shows inline validation error when an invalid UUID is typed on /request-logs and /async-tasks', async () => {
    adminServer.on('GET /channels', () => ({ body: { items: [] } }))
    adminServer.on('GET /orgs', () => ({
      body: { items: [], next_cursor: null, total: 0 },
    }))
    adminServer.on('GET /request-logs', () => ({
      body: { items: [], next_cursor: null },
    }))
    adminServer.on('GET /async-tasks', () => ({
      body: { items: [], next_cursor: null },
    }))

    const { screen: logsScreen } = await renderApp('/request-logs')
    await expect
      .element(logsScreen.getByText('暂无匹配的请求日志。'))
      .toBeVisible()
    const logsCountBefore = adminServer.requestsTo('GET /request-logs').length
    await userEvent.fill(
      logsScreen.getByPlaceholder('Request ID (UUID)'),
      'bad-uuid-value'
    )
    await expect
      .element(
        logsScreen.getByText('请检查 UUID 或 HTTP 状态码（100–599）格式。')
      )
      .toBeVisible()
    expect(adminServer.requestsTo('GET /request-logs')).toHaveLength(
      logsCountBefore
    )

    const { screen: tasksScreen } = await renderApp('/async-tasks')
    await expect
      .element(tasksScreen.getByText('暂无匹配的异步任务记录。'))
      .toBeVisible()
    const tasksCountBefore = adminServer.requestsTo('GET /async-tasks').length
    await userEvent.fill(
      tasksScreen.getByPlaceholder('按组织 UUID 筛选…'),
      'bad-org-uuid'
    )
    await expect
      .element(tasksScreen.getByText('请输入完整有效的组织 UUID'))
      .toBeVisible()
    expect(adminServer.requestsTo('GET /async-tasks')).toHaveLength(
      tasksCountBefore
    )
  })

  it('supports searchable customer selector and organization_id URL deep link across request logs and charges tabs', async () => {
    adminServer.on('GET /channels', () => ({ body: { items: [] } }))
    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: orgId,
            name: 'Acme Lab',
            slug: 'acme-lab',
            kind: 'TEAM',
            settlement_currency: 'USD',
            referral_code: 'ACME',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 50,
            is_internal: false,
            disabled: false,
            created_at: '2026-12-20T00:00:00.000Z',
            cash_atoms: '10000000000',
            balance_version: '1',
            frozen_debt: false,
          },
        ],
        next_cursor: null,
        total: 1,
      },
    }))
    adminServer.on('GET /request-logs', () => ({
      body: { items: [], next_cursor: null },
    }))
    adminServer.on('GET /charges', () => ({
      body: { items: [], next_cursor: null },
    }))

    const { screen } = await renderApp(`/request-logs?organization_id=${orgId}`)

    await expect
      .element(screen.getByRole('combobox', { name: '按客户筛选请求日志' }))
      .toHaveTextContent('Acme Lab (USD)')
    await vi.waitFor(() =>
      expect(
        adminServer
          .requestsTo('GET /request-logs')
          .some((req) => req.params.organization_id === orgId)
      ).toBe(true)
    )

    await userEvent.click(screen.getByRole('tab', { name: '全局账单明细' }))
    await expect
      .element(screen.getByRole('combobox', { name: '按客户筛选账单明细' }))
      .toHaveTextContent('Acme Lab (USD)')
    await vi.waitFor(() =>
      expect(
        adminServer
          .requestsTo('GET /charges')
          .some((req) => req.params.organization_id === orgId)
      ).toBe(true)
    )
  })

  it('symptom: P1-6 displays diagnostic scope banner on 全局请求日志 and switches directly to 全局账单明细 tab', async () => {
    adminServer.on('GET /channels', () => ({ body: { items: [] } }))
    adminServer.on('GET /orgs', () => ({
      body: { items: [], next_cursor: null, total: 0 },
    }))
    adminServer.on('GET /request-logs', () => ({
      body: { items: [], next_cursor: null },
    }))
    adminServer.on('GET /charges', () => ({
      body: { items: [], next_cursor: null },
    }))

    const { screen, router } = await renderApp(
      `/request-logs?organization_id=${orgId}`
    )

    await expect
      .element(
        screen.getByText(
          '网关默认仅记录异常/失败请求的排障诊断日志（4xx/5xx），全部成功调用与计费明细请查看「全局账单明细」。'
        )
      )
      .toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: '查看全局账单明细' })
    )

    await vi.waitFor(() =>
      expect(router.state.location.search).toMatchObject({
        tab: 'charges',
        organization_id: orgId,
      })
    )
    await vi.waitFor(() =>
      expect(
        adminServer
          .requestsTo('GET /charges')
          .some((req) => req.params.organization_id === orgId)
      ).toBe(true)
    )
  })
})

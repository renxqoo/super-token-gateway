import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { expect, it, vi } from 'vitest'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

function emptyHealthSummary(totalChannels = 0, degraded = 0) {
  const healthy = Math.max(0, totalChannels - degraded)
  return {
    window: '1h',
    since: '2026-12-08T13:40:00.000Z',
    total_channels: totalChannels,
    overall: {
      attempts_total: 0,
      success_total: 0,
      complete_deliveries: 0,
      success_rate: null,
      complete_rate: null,
      ttft_p50_ms: null,
      ttft_p95_ms: null,
      ttft_p99_ms: null,
      avg_tps: null,
      failover_out_total: 0,
      failover_in_success_total: 0,
      in_place_cache_retries: 0,
      ambiguous_retry_blocked: 0,
      margin_guard_blocked: 0,
      subsidy_loss_atoms: '0',
      subsidy_loss_by_currency: {},
      failures: {
        connect_error: 0,
        supplier_funding_failed: 0,
        upstream_quota_depleted: 0,
        auth_error: 0,
        rate_limited_429: 0,
        channel_saturated: 0,
        upstream_5xx: 0,
        logical_stream_error: 0,
        first_content_timeout: 0,
        stream_interrupted: 0,
        client_error: 0,
        client_aborted: 0,
      },
    },
    summary_counts: {
      healthy,
      degraded,
      open: 0,
      cooldown: 0,
      slow_start: 0,
      drained: 0,
      deweighted: 0,
      disabled: 0,
    },
    channels: Array.from({ length: totalChannels }, (_, index) => ({
      channel_id: `ch-${index + 1}`,
      effective_status: index < degraded ? 'DEGRADED' : 'HEALTHY',
    })),
    nodes: [],
  }
}

it('symptom: the overview shows zero configured channels when the router has no observations', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  adminServer.on('GET /channels/health/summary', () => ({
    body: emptyHealthSummary(10, 0),
  }))
  adminServer.on('GET /gateway/health', () => ({ body: { ok: true } }))
  adminServer.on('GET /sync/organizations', () => ({ body: { pending: 0 } }))
  adminServer.on('GET /analytics/timeseries', () => ({ body: { items: [] } }))
  adminServer.on('GET /finance/summary', () => ({ body: { by_currency: [] } }))
  adminServer.on('GET /billing-accounts', () => ({ body: { items: [] } }))
  adminServer.on('GET /channels', () => ({ body: { items: [] } }))

  const { screen } = await renderApp('/')
  const detailLink = screen.getByRole('link', {
    name: /共 \d+ 个渠道，查看详情/,
  })
  await expect
    .element(detailLink, { timeout: 2500 })
    .toHaveTextContent('共 10 个渠道，查看详情')
})

it.each([{ currencies: ['EUR'] }, { currencies: ['EUR', 'USD'] }])(
  'marks cost and margin as pending without conversion rates for $currencies',
  async ({ currencies }) => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /finance/summary', () => ({
      body: {
        by_currency: [
          {
            currency: 'PTS',
            customer_billed_atoms: '0',
            net_customer_revenue_atoms: '0',
            supplier_cost_atoms: null,
            gross_margin_atoms: null,
            unconverted_supplier_currencies: currencies,
            charge_count: 1,
            moderation_absorbed_count: 0,
          },
        ],
        by_billing_account: [],
        by_model: [],
        by_channel: [],
      },
    }))
    for (const path of [
      '/billing-accounts',
      '/channels',
      '/analytics/timeseries',
    ]) {
      adminServer.on('GET ' + path, () => ({ body: { items: [] } }))
    }
    adminServer.on('GET /channels/health/summary', () => ({
      body: emptyHealthSummary(0, 0),
    }))
    adminServer.on('GET /gateway/health', () => ({ body: { ok: true } }))
    adminServer.on('GET /sync/organizations', () => ({ body: { pending: 0 } }))
    const { screen } = await renderApp('/')
    await expect
      .element(screen.getByText('待折算', { exact: true }).nth(1), {
        timeout: 1500,
      })
      .toBeVisible()
    await expect
      .element(
        screen.getByText('缺少汇率（' + currencies.join('、') + '）', {
          exact: true,
        })
      )
      .toBeVisible()
  }
)

it('symptom: the overview reports zero unhealthy channels while channel health summary marks a channel degraded', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  let requestedWindow: unknown
  adminServer.on('GET /channels/health/summary', ({ params }) => {
    requestedWindow = params.window
    return { body: emptyHealthSummary(14, 1) }
  })
  adminServer.on('GET /gateway/health', () => ({ body: { ok: true } }))
  adminServer.on('GET /sync/organizations', () => ({ body: { pending: 0 } }))
  adminServer.on('GET /analytics/timeseries', () => ({ body: { items: [] } }))
  adminServer.on('GET /finance/summary', () => ({ body: { by_currency: [] } }))
  adminServer.on('GET /billing-accounts', () => ({ body: { items: [] } }))
  adminServer.on('GET /channels', () => ({ body: { items: [] } }))

  const { screen } = await renderApp('/')
  const label = screen.getByText('未正常运行的渠道')
  await expect.element(label, { timeout: 2500 }).toBeVisible()
  const card = label.element().closest('[data-slot="card"]') as HTMLElement
  expect(requestedWindow).toBe('1h')
  await expect
    .poll(() => card.querySelector('.text-xl')?.textContent?.trim())
    .toBe('1')
  await expect.poll(() => card.textContent).toContain('降级 1')
  await expect.poll(() => card.textContent).toContain('共 14 个渠道，查看详情')
})

it('renders overview action items bar with live pending counts and usage projection timestamp', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  adminServer.on('GET /overview/action-items', () => ({
    body: {
      pending_enterprise_apps: 3,
      point_orders_attention: 2,
      reconciliation_pending: 4,
      supplier_overruns_pending: 1,
      sync_failures: 2,
      sync_pending: 1,
      usage_projection_latest_at: '2026-12-08T12:30:00.000Z',
    },
  }))
  adminServer.on('GET /channels/health/summary', () => ({
    body: emptyHealthSummary(5, 0),
  }))
  adminServer.on('GET /gateway/health', () => ({ body: { ok: true } }))
  adminServer.on('GET /sync/organizations', () => ({ body: { pending: 0 } }))
  adminServer.on('GET /analytics/timeseries', () => ({ body: { items: [] } }))
  adminServer.on('GET /finance/summary', () => ({ body: { by_currency: [] } }))
  adminServer.on('GET /billing-accounts', () => ({ body: { items: [] } }))
  adminServer.on('GET /channels', () => ({ body: { items: [] } }))

  const { screen } = await renderApp('/')
  await expect
    .element(screen.getByText('待办与风险提醒'), { timeout: 2500 })
    .toBeVisible()
  await expect
    .element(screen.getByRole('link', { name: /待审批企业\s*3/ }))
    .toBeVisible()
  await expect
    .element(screen.getByRole('link', { name: /异常积分订单\s*2/ }))
    .toBeVisible()
  await expect
    .element(screen.getByRole('link', { name: /待对账请求\s*4/ }))
    .toBeVisible()
  await expect
    .element(screen.getByRole('link', { name: /配置同步异常\s*3/ }))
    .toBeVisible()
  await expect.element(screen.getByText(/用量趋势最近同步/)).toBeVisible()
})

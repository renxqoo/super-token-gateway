import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('ChannelHealthPage URL sync, lazy events & GlobalTodoDrawer localization', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('symptom: GlobalTodoDrawer leaks raw enum codes and /channel-health ignores channel_id URL changes', async () => {
    const channelAId = '11111111-1111-4111-8111-1111111111e1'
    const channelBId = '11111111-1111-4111-8111-1111111111e2'

    adminServer.on('GET /overview/action-items', () => ({
      body: {
        total_count: 3,
        counts: {
          unhealthy_channels: 1,
          manual_review_async_tasks: 1,
          open_usage_monitor_findings: 1,
          frozen_debt_organizations: 0,
          pending_enterprise_applications: 0,
        },
        unhealthy_channels: [
          {
            channel_id: channelBId,
            channel_name: 'Broken East Channel',
            provider_preset: 'openai',
            issue: 'auto_disabled',
            healthy_keys: 0,
            enabled_keys: 1,
            cooled_keys: 1,
          },
        ],
        manual_review_async_tasks: [
          {
            id: '77777777-7777-4777-8777-777777777701',
            public_id: 'task_vid_01',
            model_public_id: 'veo-2',
            operation: 'videos',
            status: 'FAILED',
            failure_category: null,
          },
        ],
        open_usage_monitor_findings: [
          {
            id: '88888888-8888-4888-8888-888888888801',
            organization_id: '99999999-9999-4999-8999-999999999901',
            organization_name: 'Acme AI',
            rule_code: 'SPEND_SPIKE',
            severity: 'CRITICAL',
            status: 'OPEN',
          },
        ],
        frozen_debt_organizations: [],
        pending_enterprise_applications: [],
      },
    }))
    adminServer.on('GET /channels/health/summary', () => ({
      body: {
        window: '1h',
        generated_at_ms: 1797926400000,
        summary_counts: {
          healthy: 1,
          degraded: 0,
          open: 1,
          draining: 0,
          deweighted: 0,
          disabled: 0,
          auto_disabled: 0,
        },
        overall: {
          total_routes: 0,
          sampled_routes: 0,
          attempts_total: 0,
          complete_deliveries: 0,
          channel_failures_total: 0,
          rate_limited_429: 0,
          failover_out_total: 0,
          complete_rate: null,
          subsidy_loss_by_currency: {},
        },
        routes: [],
        items: [
          {
            channel_id: channelAId,
            channel_name: 'Healthy West Channel',
            provider_preset: 'openai',
            enabled: true,
            status: 'healthy',
            priority: 100,
            weight: 100,
            auto_disabled_reason: null,
            soft_budget_usd_atoms: null,
            soft_budget_currency: 'USD',
            soft_budget_window: null,
            upstream_balance_snapshot: null,
            keys: { total: 1, enabled: 1, healthy: 1, cooled: 0 },
            key_details: [],
            runtime_override: null,
            metrics: {
              request_count: 10,
              error_count: 0,
              error_rate: 0,
              avg_latency_ms: 120,
              avg_ttft_ms: 40,
              supplier_cost_usd_atoms: '0',
            },
            metrics_24h: {
              request_count: 10,
              error_count: 0,
              error_rate: 0,
              avg_latency_ms: 120,
              avg_ttft_ms: 40,
              supplier_cost_usd_atoms: '0',
            },
            attempts_total: 10,
            complete_deliveries: 10,
            channel_failures_total: 0,
            rate_limited_429: 0,
            complete_rate: 1,
            p99_latency_ms: 180,
            timeline: [],
            last_event: null,
          },
          {
            channel_id: channelBId,
            channel_name: 'Broken East Channel',
            provider_preset: 'openai',
            enabled: true,
            status: 'open',
            priority: 100,
            weight: 100,
            auto_disabled_reason: null,
            soft_budget_usd_atoms: null,
            soft_budget_currency: 'USD',
            soft_budget_window: null,
            upstream_balance_snapshot: null,
            keys: { total: 1, enabled: 1, healthy: 0, cooled: 1 },
            key_details: [],
            runtime_override: null,
            metrics: {
              request_count: 10,
              error_count: 10,
              error_rate: 1,
              avg_latency_ms: 120,
              avg_ttft_ms: 40,
              supplier_cost_usd_atoms: '0',
            },
            metrics_24h: {
              request_count: 10,
              error_count: 10,
              error_rate: 1,
              avg_latency_ms: 120,
              avg_ttft_ms: 40,
              supplier_cost_usd_atoms: '0',
            },
            attempts_total: 10,
            complete_deliveries: 0,
            channel_failures_total: 10,
            rate_limited_429: 0,
            complete_rate: 0,
            p99_latency_ms: 500,
            timeline: [],
            last_event: null,
          },
        ],
      },
    }))
    adminServer.on('GET /channels/health/timeseries', () => ({
      body: {
        channel_id: channelBId,
        from: '2026-12-22T07:00:00.000Z',
        to: '2026-12-22T08:00:00.000Z',
        bucket: 'minute',
        granularity: 'minute',
        items: [],
      },
    }))
    adminServer.on('GET /channels/health/events', () => ({
      body: {
        items: [
          {
            id: '22222222-2222-4222-8222-2222222222e1',
            channel_id: channelAId,
            channel_key_id: null,
            channel_name: 'Healthy West Channel',
            channel_key_label: null,
            event_type: 'PROBE_OK',
            http_status: 200,
            latency_ms: 90,
            error_code: null,
            detail: {},
            created_at: '2026-12-22T07:55:00.000Z',
          },
        ],
        next_cursor: null,
      },
    }))

    const { screen } = await renderApp(
      `/channel-health?channel_id=${channelAId}`
    )
    await expect
      .element(screen.getByText('渠道健康详情：Healthy West Channel'))
      .toBeVisible()
    expect(
      adminServer
        .requestsTo('GET /channels/health/events')
        .filter((req) => !req.params.channel_id)
    ).toHaveLength(0)

    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: '系统告警' }))
    await expect.element(screen.getByText('全局待办与异常处置')).toBeVisible()
    await expect.element(screen.getByText('视频生成 (videos)')).toBeVisible()
    await expect.element(screen.getByText('费用突增')).toBeVisible()
    await expect
      .element(screen.getByText('等级 严重 · 状态 待处理'))
      .toBeVisible()
    expect(screen.getByText('SPEND_SPIKE', { exact: true }).query()).toBeNull()

    await userEvent.click(screen.getByRole('link', { name: '处理' }))
    await expect
      .element(screen.getByText('渠道健康详情：Broken East Channel'))
      .toBeVisible()
  })
})

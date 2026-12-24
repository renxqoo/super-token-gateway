import { adminServer, errorReply, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('Channel Health, Channel Test/Balance & Model Onboarding', () => {
  const channelId = '11111111-1111-4111-8111-111111111101'

  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('renders /channel-health SLA card wall, drawer tabs, live probe, and table circuit/override controls', async () => {
    let hasOverride = false

    const makeTimeline = () => [
      {
        bucket_start: '2026-12-22T07:56:00.000Z',
        bucket_end: '2026-12-22T07:58:00.000Z',
        attempts: 60,
        complete_deliveries: 54,
        channel_failures: 6,
        rate_limited_429: 2,
        complete_rate: 0.9,
        status: 'degraded' as const,
      },
      {
        bucket_start: '2026-12-22T07:58:00.000Z',
        bucket_end: '2026-12-22T08:00:00.000Z',
        attempts: 60,
        complete_deliveries: 54,
        channel_failures: 6,
        rate_limited_429: 2,
        complete_rate: 0.9,
        status: 'degraded' as const,
      },
    ]

    adminServer.on('GET /channels/health/summary', () => {
      const timeline = makeTimeline()
      const currentStatus = hasOverride ? 'draining' : 'open'
      const currentOverride = hasOverride
        ? {
            channel_id: channelId,
            forced_status: 'DRAINING',
            weight_override: 10,
            priority_override: 50,
            reason: '上游延迟升高',
            expires_at: null,
            updated_by_user_id: testSession.user.id,
            updated_at: '2026-12-22T08:00:00.000Z',
          }
        : null
      return {
        body: {
          window: '1h',
          generated_at_ms: 1797926400000,
          summary_counts: {
            healthy: 0,
            degraded: 0,
            open: hasOverride ? 0 : 1,
            draining: hasOverride ? 1 : 0,
            deweighted: 0,
            disabled: 0,
            auto_disabled: 0,
          },
          overall: {
            total_routes: 1,
            sampled_routes: 1,
            attempts_total: 120,
            complete_deliveries: 108,
            channel_failures_total: 12,
            rate_limited_429: 4,
            failover_out_total: 3,
            complete_rate: 0.9,
            subsidy_loss_by_currency: { CNY: '2500000000' },
          },
          routes: [
            {
              route_id: '33333333-3333-4333-8333-333333333301',
              model_id: '44444444-4444-4444-8444-444444444401',
              model: 'deepseek-flash',
              upstream_model: 'deepseek-chat',
              channel_id: channelId,
              channel_name: 'DeepSeek CN',
              provider_preset: 'deepseek',
              priority: 100,
              weight: 100,
              enabled: true,
              status: currentStatus,
              runtime_override: currentOverride,
              keys: { total: 2, enabled: 2, healthy: 0, cooled: 2 },
              upstream_balance_snapshot: {
                status: 'ok',
                balances: [{ currency: 'CNY', total: '99.80' }],
                currency: 'CNY',
                balance: '99.80',
                checked_at: '2026-12-22T07:59:00.000Z',
              },
              attempts_total: 120,
              complete_deliveries: 108,
              channel_failures_total: 12,
              rate_limited_429: 4,
              complete_rate: 0.9,
              p50_ttft_ms: 280,
              p95_ttft_ms: 610,
              p99_latency_ms: 1420,
              cache_hit_rate: 0.35,
              failover_out_total: 3,
              subsidy_loss_by_currency: { CNY: '2500000000' },
              timeline,
            },
          ],
          items: [
            {
              channel_id: channelId,
              channel_name: 'DeepSeek CN',
              provider_preset: 'deepseek',
              enabled: true,
              status: currentStatus,
              priority: 100,
              weight: 100,
              auto_disabled_reason: null,
              soft_budget_usd_atoms: null,
              soft_budget_currency: 'CNY',
              soft_budget_window: null,
              upstream_balance_snapshot: {
                status: 'ok',
                balances: [{ currency: 'CNY', total: '99.80' }],
                currency: 'CNY',
                balance: '99.80',
                checked_at: '2026-12-22T07:59:00.000Z',
              },
              keys: { total: 2, enabled: 2, healthy: 0, cooled: 2 },
              key_details: [
                {
                  id: '55555555-5555-4555-8555-555555555501',
                  label: 'ds-key-primary',
                  secret_hint: 'sk-cc8e...a41a',
                  enabled: true,
                  weight: 100,
                  cooldown_until: '2026-12-22T08:05:00.000Z',
                  cooldown_remaining_ms: 180_000,
                  consecutive_failures: 5,
                  last_error_code: 'rate_limit_429',
                },
              ],
              runtime_override: currentOverride,
              metrics: {
                request_count: 120,
                error_count: 12,
                error_rate: 0.1,
                avg_latency_ms: 820,
                avg_ttft_ms: 310,
                supplier_cost_usd_atoms: '5000000000',
              },
              metrics_24h: {
                request_count: 120,
                error_count: 12,
                error_rate: 0.1,
                avg_latency_ms: 820,
                avg_ttft_ms: 310,
                supplier_cost_usd_atoms: '5000000000',
              },
              attempts_total: 120,
              complete_deliveries: 108,
              channel_failures_total: 12,
              rate_limited_429: 4,
              complete_rate: 0.9,
              p50_ttft_ms: 280,
              p95_ttft_ms: 610,
              p50_latency_ms: 720,
              p95_latency_ms: 1180,
              p99_latency_ms: 1420,
              cache_hit_rate: 0.35,
              failover_out_total: 3,
              subsidy_loss_by_currency: { CNY: '2500000000' },
              failures: {
                rate_limited_429: 4,
                upstream_5xx: 5,
                timeout: 3,
                connect_error: 0,
                auth_error: 0,
                stream_interrupted: 0,
                client_error: 1,
                other_error: 0,
              },
              timeline,
              last_event: null,
            },
          ],
        },
      }
    })
    adminServer.on('GET /channels/health/timeseries', () => ({
      body: {
        channel_id: channelId,
        from: '2026-12-22T07:00:00.000Z',
        to: '2026-12-22T08:00:00.000Z',
        bucket: 'minute',
        granularity: 'minute',
        items: [
          {
            bucket_start: '2026-12-22T07:56:00.000Z',
            request_count: 60,
            error_count: 6,
            error_rate: 0.1,
            avg_latency_ms: 790,
            p95_latency_ms: 1150,
            avg_ttft_ms: 295,
            p95_ttft_ms: 600,
            attempts_total: 60,
            complete_deliveries: 54,
            channel_failures_total: 6,
            rate_limited_429: 2,
            complete_rate: 0.9,
            p50_latency_ms: 710,
            p50_ttft_ms: 280,
            cache_hit_rate: 0.35,
          },
          {
            bucket_start: '2026-12-22T07:58:00.000Z',
            request_count: 60,
            error_count: 6,
            error_rate: 0.1,
            avg_latency_ms: 850,
            p95_latency_ms: 1210,
            avg_ttft_ms: 325,
            p95_ttft_ms: 620,
            attempts_total: 60,
            complete_deliveries: 54,
            channel_failures_total: 6,
            rate_limited_429: 2,
            complete_rate: 0.9,
            p50_latency_ms: 730,
            p50_ttft_ms: 290,
            cache_hit_rate: 0.35,
          },
        ],
      },
    }))
    adminServer.on('GET /channels/health/events', () => ({
      body: {
        items: [
          {
            id: '22222222-2222-4222-8222-222222222201',
            channel_id: channelId,
            channel_key_id: null,
            channel_name: 'DeepSeek CN',
            channel_key_label: 'primary',
            event_type: 'CIRCUIT_OPEN',
            http_status: 429,
            latency_ms: 412,
            error_code: 'rate_limit',
            detail: { consecutive_failures: 5 },
            created_at: '2026-12-22T07:55:00.000Z',
          },
        ],
        next_cursor: null,
      },
    }))
    adminServer.on(`POST /channels/${channelId}/test`, () => ({
      body: {
        ok: true,
        http_status: 200,
        latency_ms: 132,
        error_code: null,
        error_message: null,
        models_count: 4,
        tested_at: '2026-12-22T08:00:10.000Z',
      },
    }))
    adminServer.on(`POST /channels/${channelId}/circuit/reset`, () => ({
      body: {
        channel_id: channelId,
        reset_keys: 2,
        event_id: '22222222-2222-4222-8222-222222222202',
        config_epoch: 18,
      },
    }))
    adminServer.on(`PUT /channels/${channelId}/runtime-override`, () => {
      hasOverride = true
      return {
        body: {
          override: {
            channel_id: channelId,
            forced_status: 'DRAINING',
            weight_override: 10,
            priority_override: 50,
            reason: '上游延迟升高',
            expires_at: null,
            updated_by_user_id: testSession.user.id,
            updated_at: '2026-12-22T08:00:00.000Z',
          },
        },
      }
    })
    adminServer.on(`DELETE /channels/${channelId}/runtime-override`, () => {
      hasOverride = false
      return { body: { channel_id: channelId, deleted: true } }
    })

    const { screen } = await renderApp('/channel-health')

    await expect.element(screen.getByText('渠道 SLA 健康看板')).toBeVisible()
    await expect.element(screen.getByText('deepseek-flash')).toBeVisible()
    await expect.element(screen.getByText('DeepSeek CN').first()).toBeVisible()
    await expect.element(screen.getByText('已熔断')).toBeVisible()
    await expect.element(screen.getByText('触发熔断')).not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: 'DeepSeek 1' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('img', { name: '时间片 SLA 红绿状态条' }))
      .toBeVisible()

    await userEvent.click(screen.getByText('deepseek-flash'))
    await expect
      .element(screen.getByText('渠道健康详情：DeepSeek CN'))
      .toBeVisible()
    await expect.element(screen.getByText('上游限流 (429)')).toBeVisible()
    await expect.element(screen.getByText('上游服务异常 (5xx)')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '测活' }))
    expect(
      adminServer.requestsTo(`POST /channels/${channelId}/test`)
    ).toHaveLength(1)

    await userEvent.click(screen.getByRole('tab', { name: /密钥池明细/ }))
    await expect.element(screen.getByText('ds-key-primary')).toBeVisible()
    await expect.element(screen.getByText(/rate_limit_429/)).toBeVisible()

    await userEvent.keyboard('{Escape}')

    await userEvent.click(screen.getByRole('tab', { name: /实时健康矩阵/ }))
    await expect.element(screen.getByText('熔断中')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '解除熔断' }))
    expect(
      adminServer.requestsTo(`POST /channels/${channelId}/circuit/reset`)
    ).toHaveLength(0)
    await expect.element(screen.getByText('确认解除渠道熔断')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '确认解除熔断' }))
    expect(
      adminServer.requestsTo(`POST /channels/${channelId}/circuit/reset`)
    ).toHaveLength(1)

    await userEvent.click(screen.getByRole('button', { name: '运行时覆盖' }))
    await userEvent.fill(screen.getByLabelText('临时权重覆盖（可选）'), '10')
    await userEvent.fill(screen.getByLabelText('临时优先级覆盖（可选）'), '50')
    await userEvent.fill(screen.getByLabelText('操作原因'), '上游延迟升高')
    await userEvent.click(screen.getByRole('button', { name: '应用覆盖' }))

    const putReqs = adminServer.requestsTo(
      `PUT /channels/${channelId}/runtime-override`
    )
    expect(putReqs).toHaveLength(1)
    expect(putReqs[0]?.body).toMatchObject({
      forced_status: 'DRAINING',
      weight_override: 10,
      priority_override: 50,
      reason: '上游延迟升高',
    })

    await expect
      .element(screen.getByText('临时摘流', { exact: true }))
      .toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '运行时覆盖' }))
    await userEvent.click(screen.getByRole('button', { name: '清除覆盖' }))
    expect(
      adminServer.requestsTo(`DELETE /channels/${channelId}/runtime-override`)
    ).toHaveLength(1)

    await userEvent.click(screen.getByRole('tab', { name: /健康与探测事件/ }))
    await expect.element(screen.getByText('触发熔断')).toBeVisible()
  })

  it('runs channel test (OK & SSRF error) and upstream balance refresh from /channels', async () => {
    let balanceRefreshed = false
    let testAttempts = 0

    adminServer.on('GET /providers/presets', () => ({
      body: {
        items: [
          {
            key: 'deepseek',
            display_name: 'DeepSeek',
            category: 'cn_mainstream',
            default_base_url: 'https://api.deepseek.com',
            description: 'DeepSeek API',
          },
        ],
        total: 1,
      },
    }))
    adminServer.on('GET /channels', () => ({
      body: {
        items: [
          {
            id: channelId,
            name: 'DeepSeek Prod',
            provider_preset: 'deepseek',
            base_url: 'https://api.deepseek.com',
            routing_policy: {},
            cost_multiplier_bps: 10_000,
            soft_budget_usd_atoms: '500000000000',
            soft_budget_currency: 'CNY',
            soft_budget_window: 'DAILY',
            upstream_balance_snapshot: balanceRefreshed
              ? {
                  status: 'ok',
                  balances: [{ currency: 'CNY', total: '128.50' }],
                  currency: 'CNY',
                  balance: '128.50',
                  checked_at: '2026-12-22T09:00:00.000Z',
                }
              : null,
            priority: 100,
            weight: 100,
            enabled: true,
            auto_disabled_reason: null,
            created_at: '2026-12-20T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on(`POST /channels/${channelId}/test`, () => {
      testAttempts += 1
      if (testAttempts === 1) {
        return {
          body: {
            ok: true,
            http_status: 200,
            latency_ms: 145,
            error_code: null,
            error_message: null,
            models_count: 14,
            tested_at: '2026-12-22T09:00:00.000Z',
          },
        }
      }
      return errorReply(400, 'ssrf_blocked', 'Private IP blocked')
    })
    adminServer.on(`POST /channels/${channelId}/balance/refresh`, () => {
      balanceRefreshed = true
      return {
        body: {
          channel_id: channelId,
          upstream_balance_snapshot: {
            status: 'ok',
            balances: [{ currency: 'CNY', total: '128.50' }],
            currency: 'CNY',
            balance: '128.50',
            checked_at: '2026-12-22T09:00:00.000Z',
          },
        },
      }
    })

    const { screen } = await renderApp('/channels')

    await expect.element(screen.getByText('DeepSeek Prod')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '测活' }))
    await expect
      .element(screen.getByText(/测活通过 · HTTP 200 · 145ms · 14 模型/))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '测活' }))
    await expect.element(screen.getByText(/SSRF 安全策略拦截/)).toBeVisible()

    await userEvent.click(
      screen.getByRole('button', { name: '刷新余额 DeepSeek Prod' })
    )
    await expect.element(screen.getByText('128.50 CNY')).toBeVisible()
  })

  it('discovers, previews, and applies batch model onboarding from /models', async () => {
    adminServer.on('GET /models', () => ({ body: { items: [] } }))
    adminServer.on('GET /routes', () => ({ body: { items: [] } }))
    adminServer.on('GET /channels', () => ({
      body: {
        items: [
          {
            id: channelId,
            name: 'OpenAI Primary',
            provider_preset: 'openai',
            base_url: 'https://api.openai.com',
            routing_policy: {},
            cost_multiplier_bps: 10_000,
            soft_budget_usd_atoms: null,
            soft_budget_currency: 'USD',
            soft_budget_window: null,
            priority: 100,
            weight: 100,
            enabled: true,
            auto_disabled_reason: null,
            created_at: '2026-12-20T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on(`POST /channels/${channelId}/discover-models`, () => ({
      body: {
        channel_id: channelId,
        total: 1,
        models: [
          {
            upstream_model_id: 'gpt-4o-mini',
            suggested_public_id: 'openai/gpt-4o-mini',
            display_name: 'GPT-4o Mini',
            provider_family: 'openai',
            capabilities: ['text'],
            context_window: 128_000,
            max_output_tokens: 16_384,
            already_exists: false,
            route_exists: false,
          },
        ],
      },
    }))
    adminServer.on('POST /models/onboarding/preview', () => ({
      body: {
        channel_id: channelId,
        existing: 0,
        to_create: 1,
        summary: {
          total: 1,
          existing_models: 0,
          to_create_models: 1,
          existing_routes: 0,
          to_create_routes: 1,
        },
        items: [],
      },
    }))
    adminServer.on('POST /models/onboarding/apply', () => ({
      body: {
        channel_id: channelId,
        created_models: 1,
        created_routes: 1,
        skipped_models: 0,
        skipped_routes: 0,
        skipped_existing: 0,
        models: [],
        routes: [],
      },
    }))

    const { screen } = await renderApp('/models')
    await userEvent.click(
      screen.getByRole('button', { name: '一键发现批量上架' })
    )
    await userEvent.click(screen.getByRole('button', { name: '发现上游模型' }))
    await expect.element(screen.getByText('gpt-4o-mini')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '预览差异' }))
    await expect.element(screen.getByText(/将新建模型 1 个/)).toBeVisible()

    await userEvent.click(
      screen.getByRole('button', { name: '确认批量上架 (1)' })
    )
    await expect
      .element(screen.getByText(/新建模型 1 个 · 跳过已有模型 0 个/))
      .toBeVisible()
    expect(
      adminServer.requestsTo('POST /models/onboarding/apply')
    ).toHaveLength(1)
  })

  it('symptom: P1-9 distinguishes 无样本待命 standby channels from 有样本健康 verified healthy channels in summary, cards, and matrix', async () => {
    const sampledChannelId = '11111111-1111-4111-8111-111111111201'
    const standbyChannelId = '11111111-1111-4111-8111-111111111202'

    adminServer.on('GET /channels/health/summary', () => ({
      body: {
        window: '1h',
        generated_at_ms: 1797926400000,
        summary_counts: {
          healthy: 2,
          degraded: 0,
          open: 0,
          draining: 0,
          deweighted: 0,
          disabled: 0,
          auto_disabled: 0,
        },
        overall: {
          total_channels: 2,
          total_routes: 2,
          sampled_routes: 1,
          attempts_total: 42,
          complete_deliveries: 42,
          channel_failures_total: 0,
          rate_limited_429: 0,
          failover_out_total: 0,
          complete_rate: 1,
          subsidy_loss_by_currency: {},
        },
        routes: [
          {
            route_id: '33333333-3333-4333-8333-333333333201',
            model_id: '44444444-4444-4444-8444-444444444201',
            model: 'gpt-4o-mini',
            upstream_model: 'gpt-4o-mini',
            channel_id: sampledChannelId,
            channel_name: 'OpenAI Live',
            provider_preset: 'openai',
            priority: 100,
            weight: 100,
            enabled: true,
            status: 'healthy',
            runtime_override: null,
            keys: { total: 1, enabled: 1, healthy: 1, cooled: 0 },
            upstream_balance_snapshot: null,
            attempts_total: 42,
            complete_deliveries: 42,
            channel_failures_total: 0,
            rate_limited_429: 0,
            complete_rate: 1,
            p50_ttft_ms: 180,
            p95_ttft_ms: 320,
            p99_latency_ms: 540,
            cache_hit_rate: 0.2,
            failover_out_total: 0,
            subsidy_loss_by_currency: {},
            timeline: [],
          },
          {
            route_id: '33333333-3333-4333-8333-333333333202',
            model_id: '44444444-4444-4444-8444-444444444202',
            model: 'claude-3-7-sonnet',
            upstream_model: 'claude-3-7-sonnet',
            channel_id: standbyChannelId,
            channel_name: 'Anthropic Standby',
            provider_preset: 'anthropic',
            priority: 90,
            weight: 100,
            enabled: true,
            status: 'healthy',
            runtime_override: null,
            keys: { total: 1, enabled: 1, healthy: 1, cooled: 0 },
            upstream_balance_snapshot: null,
            attempts_total: 0,
            complete_deliveries: 0,
            channel_failures_total: 0,
            rate_limited_429: 0,
            complete_rate: null,
            p50_ttft_ms: null,
            p95_ttft_ms: null,
            p99_latency_ms: null,
            cache_hit_rate: null,
            failover_out_total: 0,
            subsidy_loss_by_currency: {},
            timeline: [],
          },
        ],
        items: [
          {
            channel_id: sampledChannelId,
            channel_name: 'OpenAI Live',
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
            runtime_override: null,
            metrics: {
              request_count: 42,
              error_count: 0,
              error_rate: 0,
              avg_latency_ms: 300,
              avg_ttft_ms: 180,
              supplier_cost_usd_atoms: '100000000',
            },
            metrics_24h: {
              request_count: 42,
              error_count: 0,
              error_rate: 0,
              avg_latency_ms: 300,
              avg_ttft_ms: 180,
              supplier_cost_usd_atoms: '100000000',
            },
            attempts_total: 42,
            complete_deliveries: 42,
            channel_failures_total: 0,
            rate_limited_429: 0,
            complete_rate: 1,
            p99_latency_ms: 540,
            timeline: [],
            last_event: null,
          },
          {
            channel_id: standbyChannelId,
            channel_name: 'Anthropic Standby',
            provider_preset: 'anthropic',
            enabled: true,
            status: 'healthy',
            priority: 90,
            weight: 100,
            auto_disabled_reason: null,
            soft_budget_usd_atoms: null,
            soft_budget_currency: 'USD',
            soft_budget_window: null,
            upstream_balance_snapshot: null,
            keys: { total: 1, enabled: 1, healthy: 1, cooled: 0 },
            runtime_override: null,
            metrics: {
              request_count: 0,
              error_count: 0,
              error_rate: 0,
              avg_latency_ms: null,
              avg_ttft_ms: null,
              supplier_cost_usd_atoms: '0',
            },
            metrics_24h: {
              request_count: 0,
              error_count: 0,
              error_rate: 0,
              avg_latency_ms: null,
              avg_ttft_ms: null,
              supplier_cost_usd_atoms: '0',
            },
            attempts_total: 0,
            complete_deliveries: 0,
            channel_failures_total: 0,
            rate_limited_429: 0,
            complete_rate: null,
            p99_latency_ms: null,
            timeline: [],
            last_event: null,
          },
        ],
      },
    }))
    adminServer.on('GET /channels/health/events', () => ({
      body: { items: [], next_cursor: null },
    }))

    const { screen } = await renderApp('/channel-health')

    await expect.element(screen.getByText('有样本健康').first()).toBeVisible()
    await expect.element(screen.getByText('无样本待命').first()).toBeVisible()
    await expect
      .element(screen.getByText('有样本健康 · P99 540 ms'))
      .toBeVisible()

    await userEvent.click(screen.getByRole('tab', { name: /实时健康矩阵/ }))
    const openAiRow = screen.getByRole('row', { name: /OpenAI Live/ })
    const anthropicRow = screen.getByRole('row', { name: /Anthropic Standby/ })
    await expect.element(openAiRow.getByText('有样本健康')).toBeVisible()
    await expect.element(anthropicRow.getByText('无样本待命')).toBeVisible()
  })
})

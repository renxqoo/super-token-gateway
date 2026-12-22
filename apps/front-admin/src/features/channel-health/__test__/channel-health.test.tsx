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

  it('renders /channel-health board, resets circuit, and upserts/deletes runtime override', async () => {
    let hasOverride = false

    adminServer.on('GET /channels/health/summary', () => ({
      body: {
        window: '24h',
        items: [
          {
            channel_id: channelId,
            channel_name: 'DeepSeek CN',
            provider_preset: 'deepseek',
            enabled: true,
            status: hasOverride ? 'draining' : 'open',
            priority: 100,
            weight: 100,
            auto_disabled_reason: null,
            soft_budget_usd_atoms: null,
            soft_budget_currency: 'CNY',
            soft_budget_window: null,
            upstream_balance_snapshot: null,
            keys: { total: 2, enabled: 2, healthy: 0, cooled: 2 },
            runtime_override: hasOverride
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
              : null,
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
            last_event: null,
          },
        ],
      },
    }))
    adminServer.on('GET /channels/health/timeseries', () => ({
      body: {
        channel_id: null,
        from: '2026-12-21T00:00:00.000Z',
        to: '2026-12-22T00:00:00.000Z',
        bucket: 'hour',
        items: [],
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

    await expect.element(screen.getByText('DeepSeek CN').first()).toBeVisible()
    await expect.element(screen.getByText('熔断中')).toBeVisible()
    await expect.element(screen.getByText('触发熔断')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '解除熔断' }))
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
    await userEvent.click(screen.getByRole('button', { name: '一键测试' }))
    await expect
      .element(screen.getByText(/测活通过 · HTTP 200 · 145ms · 14 模型/))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '一键测试' }))
    await expect
      .element(screen.getByText(/SSRF 安全策略拦截/))
      .toBeVisible()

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
    await expect
      .element(screen.getByText(/将新建模型 1 个/))
      .toBeVisible()

    await userEvent.click(
      screen.getByRole('button', { name: '确认批量上架 (1)' })
    )
    await expect
      .element(screen.getByText(/新建模型 1 个 · 跳过已有模型 0 个/))
      .toBeVisible()
    expect(adminServer.requestsTo('POST /models/onboarding/apply')).toHaveLength(
      1
    )
  })
})

import {
  adminServer,
  errorReply,
  http,
  testSession,
} from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http: mockedHttp } = await import('@/test-utils/admin-server')
  return { http: mockedHttp }
})

const SAMPLE_PRESETS = [
  {
    key: 'openai',
    display_name: 'OpenAI',
    category: 'global_frontier',
    default_base_url: 'https://api.openai.com',
    description: 'OpenAI API',
  },
  {
    key: 'deepseek',
    display_name: 'DeepSeek',
    category: 'china_frontier',
    default_base_url: 'https://api.deepseek.com',
    description: 'DeepSeek API',
  },
]

function makeBootstrapResponse(payload: {
  channel_name: string
  provider_preset: string
  base_url?: string
  models: { public_id: string; upstream_model_id: string }[]
}) {
  return {
    status: 201,
    body: {
      channel: {
        id: '11111111-1111-4111-8111-111111111111',
        name: payload.channel_name,
        provider_preset: payload.provider_preset,
        base_url: payload.base_url ?? 'https://api.openai.com',
        routing_policy: {},
        cost_multiplier_bps: 10000,
        soft_budget_usd_atoms: null,
        soft_budget_window: null,
        priority: 100,
        weight: 100,
        enabled: true,
        auto_disabled_reason: null,
        created_at: '2026-12-21T00:00:00.000Z',
      },
      channel_key: {
        id: '22222222-2222-4222-8222-222222222222',
        channel_id: '11111111-1111-4111-8111-111111111111',
        label: 'primary',
        secret_hint: 'sk-d...9999',
        weight: 100,
        enabled: true,
        cooldown_until: null,
        consecutive_failures: 0,
        last_error_code: null,
        created_at: '2026-12-21T00:00:00.000Z',
      },
      models: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          public_id: payload.models[0]!.public_id,
          display_name: payload.models[0]!.public_id,
          provider_family: payload.provider_preset,
          capabilities: ['text'],
          context_window: 128000,
          max_output_tokens: 8192,
          enabled: true,
          created_at: '2026-12-21T00:00:00.000Z',
        },
      ],
      routes: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          model_id: '33333333-3333-4333-8333-333333333333',
          channel_id: '11111111-1111-4111-8111-111111111111',
          upstream_model_id: payload.models[0]!.upstream_model_id,
          priority: 100,
          weight: 100,
          enabled: true,
        },
      ],
      demo_api_key: {
        id: '55555555-5555-4555-8555-555555555555',
        key_prefix: 'sk_live_demo',
        secret_key: 'sk_live_demo_secret_token_xyz',
      },
      organization_id: '66666666-6666-4666-8666-666666666666',
      admin_user: testSession.user,
    },
  }
}

describe('60-second Quickstart Wizard', () => {
  beforeEach(() => {
    adminServer.reset()
  })

  it('renders presets, bootstraps first install, and reveals one-time API key and curl snippet', async () => {
    adminServer.on('GET /quickstart/status', () => ({
      body: {
        initialized: false,
        has_super_admin: false,
        has_active_super_admin: false,
        requires_bootstrap_token: false,
        has_channel: false,
        has_model: false,
      },
    }))
    adminServer.on('GET /providers/presets', () => ({
      body: { items: SAMPLE_PRESETS, total: SAMPLE_PRESETS.length },
    }))
    adminServer.on('GET /auth/me', () => ({
      body: { user: testSession.user, session: testSession.session },
    }))
    adminServer.on('POST /quickstart/bootstrap', ({ body }) =>
      makeBootstrapResponse(
        body as {
          channel_name: string
          provider_preset: string
          base_url: string
          models: { public_id: string; upstream_model_id: string }[]
        }
      )
    )

    const { screen } = await renderApp('/quickstart')

    await expect.element(screen.getByText('60 秒快速启动向导')).toBeVisible()
    expect(document.title).toBe('60 秒快速向导 · Super Token Gateway 管理后台')
    await userEvent.fill(
      screen.getByLabelText('管理员邮箱'),
      'founder@example.test'
    )
    await userEvent.fill(
      screen.getByLabelText('管理员密码（至少 8 位）'),
      'super-secret-pass'
    )

    await userEvent.click(screen.getByRole('combobox', { name: '供应商预设' }))
    await userEvent.click(screen.getByRole('option', { name: /DeepSeek/ }))

    await expect
      .element(screen.getByLabelText('上游 Base URL'))
      .toHaveValue('https://api.deepseek.com')

    await userEvent.fill(
      screen.getByLabelText('上游 API Key（AES-256-GCM 加密存储）'),
      'sk-deepseek-9999'
    )
    await userEvent.clear(screen.getByLabelText('对外公开模型 ID'))
    await userEvent.fill(
      screen.getByLabelText('对外公开模型 ID'),
      'deepseek-chat'
    )
    await userEvent.clear(screen.getByLabelText('上游实际模型 ID'))
    await userEvent.fill(
      screen.getByLabelText('上游实际模型 ID'),
      'deepseek-chat'
    )

    await userEvent.click(
      screen.getByRole('button', { name: /一键部署并生成 API Key/ })
    )

    await expect
      .element(
        screen.getByText('sk_live_demo_secret_token_xyz', { exact: true })
      )
      .toBeVisible()
    await expect
      .element(screen.getByText(/curl .*\/v1\/chat\/completions/))
      .toBeVisible()

    const bootstrapReqs = adminServer.requestsTo('POST /quickstart/bootstrap')
    expect(bootstrapReqs).toHaveLength(1)
    expect(bootstrapReqs[0]?.body).toMatchObject({
      admin_email: 'founder@example.test',
      default_settlement_currency: 'USD',
      provider_preset: 'deepseek',
      base_url: 'https://api.deepseek.com',
      api_key: 'sk-deepseek-9999',
      create_demo_api_key: true,
      models: [
        {
          public_id: 'deepseek-chat',
          upstream_model_id: 'deepseek-chat',
        },
      ],
    })
  })

  it('symptom: re-running quickstart when already initialized omits default_settlement_currency and hydrates session in beforeLoad', async () => {
    adminServer.on('GET /auth/me', () => ({
      body: { user: testSession.user, session: testSession.session },
    }))
    adminServer.on('GET /quickstart/status', () => ({
      body: {
        initialized: true,
        has_super_admin: true,
        has_active_super_admin: true,
        requires_bootstrap_token: false,
        has_channel: true,
        has_model: true,
      },
    }))
    adminServer.on('GET /providers/presets', () => ({
      body: { items: SAMPLE_PRESETS, total: SAMPLE_PRESETS.length },
    }))
    adminServer.on('POST /quickstart/bootstrap', ({ body }) =>
      makeBootstrapResponse(
        body as {
          channel_name: string
          provider_preset: string
          base_url: string
          models: { public_id: string; upstream_model_id: string }[]
        }
      )
    )

    const { screen } = await renderApp('/quickstart')

    await expect.element(screen.getByText('返回控制台')).toBeVisible()
    expect(screen.getByText('已有账号？去登录').query()).toBeNull()
    await expect
      .element(
        screen.getByText(
          '当前平台已完成初始化，提交后将追加新的上游渠道、模型与定价，不会覆盖现有配置。'
        )
      )
      .toBeVisible()
    await expect
      .element(screen.getByRole('heading', { name: '1. 管理员与结算币种' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('heading', { name: '2. 配置上游供应商与密钥' }))
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('heading', {
          name: '3. 首个模型与每百万 Token 定价（USD）',
        })
      )
      .toBeVisible()

    await userEvent.fill(
      screen.getByLabelText('上游 API Key（AES-256-GCM 加密存储）'),
      'sk-second-channel-key'
    )
    await userEvent.click(
      screen.getByRole('button', { name: /一键部署并生成 API Key/ })
    )

    await expect
      .element(screen.getByText('网关已就绪，立即开始调用'))
      .toBeVisible()

    const bootstrapReqs = adminServer.requestsTo('POST /quickstart/bootstrap')
    expect(bootstrapReqs).toHaveLength(1)
    const sentBody = bootstrapReqs[0]?.body as Record<string, unknown>
    expect(Object.hasOwn(sentBody, 'default_settlement_currency')).toBe(false)
    expect(Object.hasOwn(sentBody, 'admin_email')).toBe(false)
  })

  it('symptom: logged-out visitor on initialized /quickstart sees initialized gate and disabled super admin recovery guidance', async () => {
    adminServer.on('GET /auth/me', () =>
      errorReply(401, 'unauthorized', 'Not logged in')
    )
    adminServer.on('GET /quickstart/status', () => ({
      body: {
        initialized: true,
        has_super_admin: true,
        has_active_super_admin: false,
        requires_bootstrap_token: false,
        has_channel: true,
        has_model: true,
      },
    }))
    adminServer.on('GET /providers/presets', () => ({
      body: { items: SAMPLE_PRESETS, total: SAMPLE_PRESETS.length },
    }))

    const { screen } = await renderApp('/quickstart')

    await expect.element(screen.getByText('平台已完成初始化')).toBeVisible()
    await expect
      .element(screen.getByText('console:reset-password'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: '前往管理员登录' }))
      .toBeVisible()
    expect(screen.getByLabelText('渠道名称').query()).toBeNull()
  })

  it('sends x-admin-bootstrap-token header when requires_bootstrap_token is enabled', async () => {
    const postSpy = vi.spyOn(http, 'post')
    adminServer.on('GET /auth/me', () =>
      errorReply(401, 'unauthorized', 'Not logged in')
    )
    adminServer.on('GET /quickstart/status', () => ({
      body: {
        initialized: false,
        has_super_admin: false,
        has_active_super_admin: false,
        requires_bootstrap_token: true,
        has_channel: false,
        has_model: false,
      },
    }))
    adminServer.on('GET /providers/presets', () => ({
      body: { items: SAMPLE_PRESETS, total: SAMPLE_PRESETS.length },
    }))
    adminServer.on('POST /quickstart/bootstrap', ({ body }) =>
      makeBootstrapResponse(
        body as {
          channel_name: string
          provider_preset: string
          base_url: string
          models: { public_id: string; upstream_model_id: string }[]
        }
      )
    )

    try {
      const { screen } = await renderApp('/quickstart')

      await userEvent.fill(
        screen.getByLabelText('管理员邮箱'),
        'boot@example.test'
      )
      await userEvent.fill(
        screen.getByLabelText('管理员密码（至少 8 位）'),
        'super-secret-pass'
      )
      await userEvent.fill(
        screen.getByLabelText('初始化令牌（ADMIN_BOOTSTRAP_TOKEN）'),
        'boot-token-secret-42'
      )
      await userEvent.fill(
        screen.getByLabelText('上游 API Key（AES-256-GCM 加密存储）'),
        'sk-openai-token'
      )
      await userEvent.click(
        screen.getByRole('button', { name: /一键部署并生成 API Key/ })
      )

      await expect
        .element(screen.getByText('网关已就绪，立即开始调用'))
        .toBeVisible()

      const bootstrapCall = postSpy.mock.calls.find(
        (call) => call[0] === '/quickstart/bootstrap'
      )
      expect(bootstrapCall?.[2]).toEqual({
        headers: { 'x-admin-bootstrap-token': 'boot-token-secret-42' },
      })
    } finally {
      postSpy.mockRestore()
    }
  })

  it('hides quickstart link on /sign-in and hides /quickstart in sidebar once initialized', async () => {
    adminServer.on('GET /auth/me', () =>
      errorReply(401, 'unauthorized', 'Not logged in')
    )
    adminServer.on('GET /quickstart/status', () => ({
      body: {
        initialized: true,
        has_super_admin: true,
        has_active_super_admin: true,
        requires_bootstrap_token: false,
        has_channel: true,
        has_model: true,
      },
    }))

    const { screen: signInScreen } = await renderApp('/sign-in')
    await expect.element(signInScreen.getByText('管理员登录')).toBeVisible()
    expect(document.title).toBe('管理员登录 · Super Token Gateway 管理后台')
    expect(signInScreen.getByText(/快速.*向导/).query()).toBeNull()

    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /audit-logs', () => ({
      body: { items: [], next_cursor: null },
    }))
    const { screen: authedScreen } = await renderApp('/audit-logs')
    await expect.element(authedScreen.getByText('管理审计日志')).toBeVisible()
    expect(document.title).toBe('审计日志 · Super Token Gateway 管理后台')
    await vi.waitFor(() => {
      expect(authedScreen.getByText('60秒快速向导').query()).toBeNull()
    })
  })
})

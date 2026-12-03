import { authApi } from '@/api'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000001'
const acctId = '30000000-0000-4000-8000-000000000001'

function seedWorkspace() {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(orgId, acctId)
  clientServer.on('GET /orgs', () => ({
    body: {
      items: [
        {
          id: orgId,
          slug: 'personal-alice',
          name: 'Alice Personal',
          kind: 'PERSONAL',
          status: 'ACTIVE',
          role: 'OWNER',
          default_billing_account_id: acctId,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${orgId}/billing-accounts`, () => ({
    body: {
      items: [
        {
          id: acctId,
          orgId,
          name: 'Default Wallet',
          currency: 'USD',
          rpm: 600,
          tpm: 1_000_000,
          concurrency: 20,
          developerKeySpendLimitAtoms: null,
          developerMaxActiveKeys: null,
          enabled: true,
          enterpriseManaged: false,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on(`GET /billing-accounts/${acctId}/wallet`, () => ({
    body: {
      billing_account_id: acctId,
      currency: 'USD',
      available_atoms: '50000000000000000000',
      reserved_atoms: '0',
      spent_atoms: '12500000000000000000',
      credit_limit_atoms: '0',
      lots: [],
    },
  }))
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
})

describe('front-client portal flows', () => {
  it.each([200, 401])(
    'symptom: an HTTP %i response from the previous login is consumed after switching sessions',
    async (status) => {
      seedWorkspace()
      let signalStarted = () => {}
      let releaseResponse = () => {}
      const started = new Promise<void>((resolve) => {
        signalStarted = resolve
      })
      const released = new Promise<void>((resolve) => {
        releaseResponse = resolve
      })
      clientServer.on('PATCH /auth/me', async ({ authorization }) => {
        if (authorization === `Bearer ${testSession.accessToken}`) {
          signalStarted()
          await released
          return status === 401
            ? { status, body: { error: { code: 'unauthorized' } } }
            : { body: { user: testSession.user } }
        }
        return { body: { user: testSession.user } }
      })
      const request = authApi.updateMe({ display_name: 'Previous login' }).then(
        () => 'fulfilled',
        () => 'rejected'
      )
      await started
      useAuthStore.getState().setSession({
        ...testSession,
        loginId: 'another-login',
        accessToken: 'next-access',
        refreshToken: 'next-refresh',
      })
      releaseResponse()
      expect(await request).toBe('rejected')
      expect(clientServer.requestsTo('PATCH /auth/me')).toHaveLength(1)
      expect(useAuthStore.getState().session?.accessToken).toBe('next-access')
    }
  )

  it('redirects unauthenticated visitors to /sign-in and signs in successfully', async () => {
    clientServer.on('POST /auth/login', () => ({
      body: {
        user: testSession.user,
        session_id: '40000000-0000-4000-8000-000000000001',
        access_token: 'tok_new',
        refresh_token: 'ref_new',
        expires_at: '2026-12-10T00:00:00.000Z',
        refresh_expires_at: '2027-01-01T00:00:00.000Z',
      },
    }))
    const { screen, router } = await renderApp('/models')
    expect(router.state.location.pathname).toBe('/sign-in')
    await userEvent.fill(screen.getByLabelText('邮箱'), 'dev@example.test')
    await userEvent.fill(screen.getByLabelText('密码'), 'secret-pass-123')
    await userEvent.click(screen.getByRole('button', { name: '登录' }))
    await vi.waitFor(() =>
      expect(useAuthStore.getState().session?.accessToken).toBe('tok_new')
    )
  })

  it('renders model marketplace with override_applied pricing, endpoints health, and detail calculator', async () => {
    seedWorkspace()
    const model = {
      name: 'claude-sonnet-4',
      display_name: 'Claude Sonnet 4',
      provider_brand: 'Anthropic',
      description: 'Fast reasoning model',
      category: 'chat',
      context_length: 200000,
      max_output_tokens: 8192,
      operations: ['chat', 'messages'],
      tags: ['reasoning'],
      pricing: {
        currency: 'USD',
        list_rates: {},
        effective_rates: {
          input_tokens: {
            numerator: '3000000000000000000',
            denominator: '1000000',
          },
          output_tokens: {
            numerator: '15000000000000000000',
            denominator: '1000000',
          },
        },
        override_applied: {
          id: 'ov-1',
          override_kind: 'MULTIPLIER',
          multiplier_numerator: '9',
          multiplier_denominator: '10',
          billing_price_id: null,
        },
      },
    }
    clientServer.on('GET /models', () => ({
      body: { items: [model], total: 1 },
    }))
    clientServer.on('GET /models/claude-sonnet-4', () => ({
      body: {
        ...model,
        pricing_by_operation: { chat: model.pricing },
        sdk_snippets: {},
      },
    }))
    clientServer.on('GET /models/claude-sonnet-4/endpoints', () => ({
      body: {
        model: 'claude-sonnet-4',
        display_name: 'Claude Sonnet 4',
        context_length: 200000,
        max_output_tokens: 8192,
        endpoints: [
          {
            id: 'rt-1',
            channel_id: 'ch-1',
            channel_name: 'Anthropic Primary',
            provider: 'anthropic',
            upstream_model: 'claude-sonnet-4-20250514',
            operations: ['chat', 'messages'],
            priority: 0,
            weight: 1,
            zdr: true,
            data_collection: 'deny',
            quantization: null,
            tags: [],
            status: 'CLOSED',
            ewma_latency_ms: 340,
            ewma_tokens_per_sec: 82.4,
            pricing: { currency: 'USD', rates: {} },
          },
        ],
      },
    }))
    clientServer.on('GET /meta', () => ({
      body: {
        gateway_public_url: 'https://api.stg.test',
        protocols: ['chat', 'responses', 'messages', 'gemini'],
        registration_enabled: true,
        mail_enabled: false,
      },
    }))
    const { screen } = await renderApp('/models')
    await expect.element(screen.getByText('Claude Sonnet 4')).toBeVisible()
    await expect.element(screen.getByText('专属折扣价')).toBeVisible()
    await userEvent.click(screen.getByRole('link', { name: /详情与 SDK/ }))
    await expect.element(screen.getByText('实时成本估算器')).toBeVisible()
    await expect.element(screen.getByText('0.6 USD')).toBeVisible()
    await expect.element(screen.getByText('Anthropic Primary')).toBeVisible()
    await expect.element(screen.getByText('吞吐 82.4 tok/s')).toBeVisible()
    await expect.element(screen.getByText('ZDR', { exact: true })).toBeVisible()
  })

  it('creates an API key with rpm/tpm/tags and reveals the one-time secret', async () => {
    seedWorkspace()
    const keyId = '50000000-0000-4000-8000-000000000001'
    clientServer.on(`GET /billing-accounts/${acctId}/api-keys`, () => ({
      body: { items: [] },
    }))
    clientServer.on(`POST /billing-accounts/${acctId}/api-keys`, () => ({
      status: 201,
      body: {
        id: keyId,
        billingAccountId: acctId,
        name: 'My App Key',
        keyPrefix: 'sk_live_99',
        role: 'INVOKER',
        allowedCidrs: [],
        models: [],
        operations: [],
        rpm: 120,
        tpm: 100000,
        tags: ['prod'],
        spendLimitAtoms: null,
        spendLimitWindow: 'MONTHLY',
        enabled: true,
        expiresAt: null,
        revokedAt: null,
        syncStatus: 'SYNCED',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
        key: 'sk_live_99_secret_once',
      },
    }))
    const { screen } = await renderApp('/api-keys')
    await userEvent.click(screen.getByRole('button', { name: '创建 API Key' }))
    await userEvent.fill(screen.getByLabelText('密钥名称'), 'My App Key')
    await userEvent.fill(
      screen.getByLabelText('单键 RPM 限制（留空继承账户）'),
      '120'
    )
    await userEvent.fill(screen.getByLabelText('归因标签（逗号分隔）'), 'prod')
    await userEvent.click(screen.getByRole('button', { name: '创建密钥' }))
    await expect
      .element(screen.getByText('sk_live_99_secret_once', { exact: true }))
      .toBeVisible()
    expect(
      clientServer.requestsTo(`POST /billing-accounts/${acctId}/api-keys`)[0]
        ?.body
    ).toMatchObject({ name: 'My App Key', rpm: 120, tags: ['prod'] })
  })

  it('invokes playground completion with top-level stream flag and saves temperature 0 preset', async () => {
    seedWorkspace()
    clientServer.on('GET /models', () => ({
      body: {
        items: [
          {
            name: 'gpt-4o',
            display_name: 'GPT-4o',
            provider_brand: 'OpenAI',
            description: '',
            category: 'chat',
            context_length: 128000,
            max_output_tokens: 16384,
            operations: ['chat'],
            tags: [],
            pricing: null,
          },
        ],
        total: 1,
      },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/preferences`, () => ({
      body: {
        billing_account_id: acctId,
        default_provider_sort: 'default',
        allowed_providers: [],
        ignored_providers: [],
        fallback_models: [],
        zdr_only: false,
        playground_presets: [],
        gateway_synced: true,
        updated_at: null,
      },
    }))
    clientServer.on(
      `PUT /billing-accounts/${acctId}/preferences`,
      ({ body }) => ({
        body: {
          billing_account_id: acctId,
          default_provider_sort: 'default',
          allowed_providers: [],
          ignored_providers: [],
          fallback_models: [],
          zdr_only: false,
          ...(body as Record<string, unknown>),
          gateway_synced: true,
          updated_at: '2026-12-03T00:00:00.000Z',
        },
      })
    )
    clientServer.on(
      `POST /billing-accounts/${acctId}/playground/invoke`,
      () => ({
        body: {
          choices: [
            { message: { role: 'assistant', content: 'Gateway works!' } },
          ],
        },
      })
    )
    const { screen } = await renderApp('/playground')
    await userEvent.click(screen.getByLabelText('流式输出（SSE）'))
    await userEvent.clear(screen.getByLabelText('Temperature'))
    await userEvent.fill(screen.getByLabelText('Temperature'), '0')
    await userEvent.fill(screen.getByPlaceholder('预设名称'), 'ZeroTemp')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`PUT /billing-accounts/${acctId}/preferences`)
      ).toHaveLength(1)
    )
    const savedPresets = (
      clientServer.requestsTo(`PUT /billing-accounts/${acctId}/preferences`)[0]
        ?.body as { playground_presets: { temperature: number }[] }
    ).playground_presets
    expect(savedPresets[0]?.temperature).toBe(0)

    await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
    await expect
      .element(screen.getByText('Gateway works!', { exact: true }))
      .toBeVisible()
    expect(
      clientServer.requestsTo(
        `POST /billing-accounts/${acctId}/playground/invoke`
      )[0]?.body
    ).toMatchObject({ protocol: 'chat', stream: false })
  })

  it('symptom: a streaming Playground request retries with the next login after a late 401', async () => {
    seedWorkspace()
    let signalStarted = () => {}
    let releaseResponse = () => {}
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve
    })
    const released = new Promise<void>((resolve) => {
      releaseResponse = resolve
    })
    const sent: (string | null)[] = []
    const fetchOriginal = globalThis.fetch
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        if (
          typeof input !== 'string' ||
          !input.endsWith('/playground/invoke')
        ) {
          return fetchOriginal(input, init)
        }
        sent.push(new Headers(init?.headers).get('authorization'))
        if (sent.length === 1) {
          signalStarted()
          await released
          return Response.json(
            { error: { code: 'unauthorized' } },
            { status: 401 }
          )
        }
        return new Response('data: [DONE]\n\n')
      })
    try {
      const { screen } = await renderApp('/playground')
      await userEvent.fill(screen.getByLabelText('模型'), 'gpt-test')
      await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
      await started
      useAuthStore.getState().setSession({
        ...testSession,
        loginId: 'next-stream-login',
        accessToken: 'next-stream-token',
        refreshToken: 'next-stream-refresh',
      })
      releaseResponse()
      await expect
        .element(screen.getByRole('button', { name: '发送请求' }))
        .toBeEnabled()
      expect(sent).toEqual([`Bearer ${testSession.accessToken}`])
    } finally {
      releaseResponse()
      fetchMock.mockRestore()
    }
  })

  it('saves routing preferences and displays Gateway synced badge on /preferences', async () => {
    seedWorkspace()
    clientServer.on(`GET /billing-accounts/${acctId}/preferences`, () => ({
      body: {
        billing_account_id: acctId,
        default_provider_sort: 'default',
        allowed_providers: [],
        ignored_providers: [],
        fallback_models: [],
        zdr_only: false,
        playground_presets: [],
        gateway_synced: true,
        updated_at: null,
      },
    }))
    clientServer.on(
      `PUT /billing-accounts/${acctId}/preferences`,
      ({ body }) => ({
        body: {
          billing_account_id: acctId,
          ...(body as Record<string, unknown>),
          playground_presets: [],
          gateway_synced: true,
          updated_at: '2026-12-03T00:00:00.000Z',
        },
      })
    )
    const { screen } = await renderApp('/preferences')
    await expect.element(screen.getByText('已同步至网关实时生效')).toBeVisible()
    await userEvent.click(
      screen.getByLabelText('仅使用零数据留存（Zero Data Retention）端点')
    )
    await userEvent.click(
      screen.getByRole('button', { name: '保存并同步至网关' })
    )
    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`PUT /billing-accounts/${acctId}/preferences`)
      ).toHaveLength(1)
    )
    expect(
      clientServer.requestsTo(`PUT /billing-accounts/${acctId}/preferences`)[0]
        .body
    ).toMatchObject({ zdr_only: true })
  })
})

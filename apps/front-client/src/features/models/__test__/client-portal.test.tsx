import { authApi } from '@/api'
import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import type { TieredRates } from '@gateway/kernel'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000001'
const acctId = '30000000-0000-4000-8000-000000000001'

function seedWorkspace(currency = 'USD') {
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
          currency,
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
      currency,
      available_atoms: '50000000000000000000',
      reserved_atoms: '0',
      spent_atoms: '12500000000000000000',
      credit_limit_atoms: '0',
      lots: [],
    },
  }))
}

function seedPlayground() {
  seedWorkspace()
  clientServer.on('GET /models', () => ({
    body: {
      items: [
        {
          name: 'gpt-4o',
          display_name: 'GPT-4o',
          provider_brand: 'OpenAI',
          description: '',
          capabilities: ['text'],
          context_length: 128000,
          max_output_tokens: 16384,
          operations: ['chat', 'responses', 'messages', 'gemini'],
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
      updated_at: null,
    },
  }))
}

function seedModelCatalog(models: string[]) {
  seedPlayground()
  clientServer.on('GET /models', () => ({
    body: {
      items: models.map((name) => ({
        name,
        display_name: name,
        provider_brand: 'Fixture',
        description: '',
        capabilities: name === 'image-only' ? ['image'] : ['text'],
        context_length: 128000,
        max_output_tokens: 16384,
        operations: name === 'image-only' ? ['images'] : ['chat'],
        tags: [],
        pricing: null,
      })),
      total: models.length,
    },
  }))
}

async function setViewport(width: number, height: number) {
  const { innerWidth, innerHeight } = window
  onTestFinished(async () => {
    await page.viewport(innerWidth, innerHeight)
  })
  await page.viewport(width, height)
}

function seedTieredModel(
  operation: 'chat' | 'images',
  tiered_rates: TieredRates
) {
  seedWorkspace('POINTS')
  const pricing = {
    currency: 'POINTS',
    list_rates: {},
    effective_rates: {},
    tiered_rates,
    override_applied: null,
  }
  const model = {
    name: 'tiered',
    display_name: 'Tiered model',
    provider_brand: 'Test',
    description: '',
    operations: [operation],
    capabilities: [operation === 'images' ? 'image' : 'text'],
    tags: [],
    pricing,
  }
  clientServer.on('GET /models', () => ({ body: { items: [model], total: 1 } }))
  clientServer.on('GET /models/tiered', () => ({
    body: {
      ...model,
      pricing_by_operation: { [operation]: pricing },
      sdk_snippets: {},
    },
  }))
  clientServer.on('GET /models/tiered/endpoints', () => ({
    body: { endpoints: [] },
  }))
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
})

describe('front-client portal flows', () => {
  it.each([390, 1440])(
    'symptom: image payloads and long metadata overflow the Playground result at %i px',
    async (width) => {
      await setViewport(width, 900)
      seedModelCatalog(['image-only', 'chat'])
      const canvas = document.createElement('canvas')
      const png = canvas.toDataURL()
      const metadata = 'caption'.repeat(250)
      const stub = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json({
          data: [{ b64_json: png.split(',')[1], revised_prompt: metadata }],
        })
      )
      try {
        const { screen } = await renderApp(
          '/playground?model=image-only&operation=images'
        )
        await userEvent.fill(screen.getByLabelText('用户输入'), '生成图像')
        await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
        const preview = screen.getByRole('img', { name: '生成图像 1' })
        await expect.element(preview).toHaveAttribute('src', png)
        await expect
          .element(screen.getByText(metadata, { exact: false }))
          .toBeVisible()
        expect.soft(document.body.textContent).not.toContain(png.split(',')[1])
        expect(document.body.scrollWidth).toBeLessThanOrEqual(width)
        const protocol = screen.getByRole('combobox', { name: '协议 / 模态' })
        await userEvent.click(protocol)
        await userEvent.click(
          screen.getByRole('option', { name: /OpenAI Chat/ })
        )
        await expect.element(protocol).toHaveTextContent(/OpenAI Chat/)
        expect(document.body.scrollWidth).toBeLessThanOrEqual(width)
      } finally {
        stub.mockRestore()
      }
    }
  )

  it('symptom: consumption rankings push the mobile overview beyond the viewport', async () => {
    seedWorkspace()
    const usage = `GET /billing-accounts/${acctId}/usage`
    const summary = {
      currency: 'USD',
      request_count: 27,
      customer_atoms: '1234567890123456789000',
      input_tokens: 100,
      output_tokens: 50,
      cached_input_tokens: 10,
      reasoning_tokens: 20,
    }
    clientServer.on(`${usage}/summary`, () => ({ body: summary }))
    clientServer.on(`${usage}/timeseries`, () => ({
      body: { currency: 'USD', granularity: 'hour', items: [] },
    }))
    const model = 'vision-model-with-a-long-release-name-2026'
    const key = 'development-key-for-an-application-2026'
    clientServer.on(`${usage}/by-model`, () => ({
      body: {
        currency: 'USD',
        items: [{ ...summary, model, operation: 'images' }],
      },
    }))
    clientServer.on(`${usage}/by-key`, () => ({
      body: {
        currency: 'USD',
        items: [{ ...summary, key_name: key, key_prefix: 'sk-example' }],
      },
    }))
    await setViewport(390, 844)
    const { screen } = await renderApp('/')
    for (const name of [model, key]) {
      const item = screen.getByText(name, { exact: true })
      await expect.element(item).toBeVisible()
      expect
        .soft(item.element().getBoundingClientRect().right)
        .toBeLessThanOrEqual(390)
    }
    expect(document.body.scrollWidth).toBeLessThanOrEqual(390)
  })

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
      capabilities: ['text'],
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
            adapter_name: 'anthropic',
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

  it.each([
    [
      'POINTS',
      'requests',
      '14400000000000000000',
      '1',
      '请求数',
      '3',
      '14.4 积分',
      '43.2 积分',
    ],
    [
      'USD',
      'requests',
      '125000000000000000',
      '1',
      '请求数',
      '3',
      '0.125 USD',
      '0.375 USD',
    ],
    [
      'POINTS',
      'input_tokens',
      '1000000000000000000001000001000000000000000000001',
      '1000000000000000003002000000000000000006',
      '未命中缓存的输入 Token 数',
      '300000',
      '0.0001 积分',
      '0.0003 积分',
    ],
  ])(
    'shows a finite exact estimate for %s pricing of %s',
    async (
      currency,
      dimension,
      numerator,
      denominator,
      label,
      quantity,
      single,
      triple
    ) => {
      seedWorkspace()
      const rates = { [dimension]: { numerator, denominator } }
      const price = {
        currency,
        list_rates: rates,
        effective_rates: rates,
        override_applied: null,
      }
      clientServer.on('GET /models/request-priced', () => ({
        body: {
          name: 'request-priced',
          display_name: 'Request-priced model',
          provider_brand: 'Local test',
          capabilities: ['text'],
          operations: ['chat'],
          tags: [],
          pricing: price,
          pricing_by_operation: { chat: price },
          sdk_snippets: {},
        },
      }))
      clientServer.on('GET /models/request-priced/endpoints', () => ({
        body: { endpoints: [] },
      }))

      const { screen } = await renderApp('/models/request-priced')
      await expect
        .element(screen.getByText(single, { exact: true }))
        .toBeVisible()
      await userEvent.fill(screen.getByLabelText(label), quantity)
      await expect
        .element(screen.getByText(triple, { exact: true }))
        .toBeVisible()
    }
  )

  it('symptom: context prices disappear and cache writes select the wrong point tier', async () => {
    await setViewport(1440, 1000)
    const rate = (points: number) => ({
      numerator: `${points}000000000000`,
      denominator: '1',
    })
    const rates = {
      input_tokens: rate(1),
      output_tokens: rate(2),
      cached_input_tokens: rate(1),
      cache_write_tokens: rate(3),
      cache_write_12h_tokens: rate(5),
    }
    seedTieredModel('chat', {
      kind: 'context',
      driver: ['input_tokens', 'cached_input_tokens', 'cache_write_tokens'],
      tiers: [
        { min_driver: '0', rates },
        {
          min_driver: '100011',
          rates: { ...rates, input_tokens: rate(4), output_tokens: rate(6) },
        },
      ],
    })
    const { screen } = await renderApp('/models')
    await expect.element(screen.getByText('Tiered model')).toBeVisible()
    expect.soft(document.body.textContent).toContain('1.00–4.00 积分/1M')
    await userEvent.click(screen.getByRole('link', { name: /详情与 SDK/ }))
    await expect.element(screen.getByText('实时成本估算器')).toBeVisible()
    await expect
      .element(screen.getByRole('heading', { name: /≤ 100,010 Token/ }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('heading', { name: /≥ 100,011 Token/ }))
      .toBeVisible()
    await expect
      .element(screen.getByText('6 积分 / 1M', { exact: true }))
      .toBeVisible()
    await userEvent.fill(screen.getByLabelText('缓存命中 Token 数'), '4')
    await userEvent.fill(screen.getByLabelText('缓存写入总 Token 数'), '6')
    await userEvent.fill(
      screen.getByLabelText('其中 12 小时缓存写入 Token 数'),
      '2'
    )
    await expect
      .element(screen.getByText('0.140026 积分', { exact: true }))
      .toBeVisible()
    await userEvent.fill(screen.getByLabelText('缓存命中 Token 数'), '5')
    await expect
      .element(screen.getByText('0.520027 积分', { exact: true }))
      .toBeVisible()
    await userEvent.fill(
      screen.getByLabelText('其中 12 小时缓存写入 Token 数'),
      '7'
    )
    await expect.element(screen.getByText('请输入有效的用量')).toBeVisible()
  })

  it('symptom: image size prices are missing in the marketplace and cost estimator', async () => {
    const tier = (size: '1K' | '2K' | '4K', points: number) => ({
      size,
      rates: {
        images: { numerator: `${points}000000000000000000`, denominator: '1' },
      },
    })
    seedTieredModel('images', {
      kind: 'image_size',
      tiers: [tier('1K', 2), tier('2K', 5), tier('4K', 8)],
    })
    const { screen } = await renderApp('/models')
    await expect.element(screen.getByText('Tiered model')).toBeVisible()
    expect.soft(document.body.textContent).toContain('2.00–8.00 积分/张')
    await userEvent.click(screen.getByRole('link', { name: /详情与 SDK/ }))
    await expect.element(screen.getByText('实时成本估算器')).toBeVisible()
    await expect
      .element(screen.getByRole('heading', { name: '4K', exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('8 积分 / 张', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('2 积分', { exact: true }))
      .toBeVisible()
    await userEvent.fill(screen.getByLabelText('图像数量'), '3')
    for (const [size, expected] of [
      ['2K', '15 积分'],
      ['4K', '24 积分'],
      ['1K', '6 积分'],
    ]) {
      await userEvent.click(
        screen.getByRole('button', { name: size, exact: true })
      )
      await expect
        .element(screen.getByText(expected, { exact: true }))
        .toBeVisible()
    }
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

  it.each(
    [0, 1, 2].flatMap((index) => [
      { index, manual: '', expected: ['alpha', 'beta'] },
      { index, manual: 'beta', expected: ['beta', 'alpha'] },
      { index, manual: 'custom', expected: ['custom', 'alpha'] },
    ])
  )(
    'symptom: an incompatible model at index $index changes the submitted Playground pair after editing "$manual"',
    async ({ index, manual, expected }) => {
      const models = ['alpha', 'beta']
      models.splice(index, 0, 'image-only')
      seedModelCatalog(models)
      const prefs = `/billing-accounts/${acctId}/preferences`
      clientServer.on(`PUT ${prefs}`, ({ body }) => ({
        body: {
          billing_account_id: acctId,
          ...(body as Record<string, unknown>),
        },
      }))
      const originalFetch = globalThis.fetch
      const submitted: string[] = []
      const stub = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input, init) => {
          if (input !== `/api/v1/billing-accounts/${acctId}/playground/invoke`)
            return originalFetch(input, init)
          const { model } = await new Request(
            new URL(input, location.origin),
            init
          ).json()
          submitted.push(model)
          return Response.json({
            choices: [
              { message: { role: 'assistant', content: `reply-${model}` } },
            ],
          })
        })
      try {
        const { screen } = await renderApp('/playground')
        await userEvent.click(
          screen.getByRole('button', { name: '双模型对比' })
        )
        const first = screen.getByLabelText('模型 A', { exact: true })
        await expect.element(first).toHaveValue('alpha')
        await userEvent.fill(first, manual)
        await userEvent.click(screen.getByLabelText('流式输出（SSE）'))
        await userEvent.fill(screen.getByPlaceholder('预设名称'), 'Pair')
        await userEvent.click(
          screen.getByRole('button', { name: '保存', exact: true })
        )
        await vi.waitFor(() =>
          expect(clientServer.requestsTo(`PUT ${prefs}`)).toHaveLength(1)
        )
        await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
        await expect.element(screen.getByText(/^reply-/).first()).toBeVisible()
        await vi.waitFor(() => expect(submitted).toHaveLength(2))
        expect({
          submitted: [...submitted].sort(),
          preset: clientServer.requestsTo(`PUT ${prefs}`)[0]?.body,
        }).toMatchObject({
          submitted: [...expected].sort(),
          preset: { playground_presets: [{ model: expected[0] }] },
        })
        for (const model of expected)
          await expect
            .element(screen.getByText(`reply-${model}`, { exact: true }))
            .toBeVisible()
      } finally {
        stub.mockRestore()
      }
    }
  )

  it('symptom: a catalog without a compatible Playground model silently chooses an image model for Chat', async () => {
    seedModelCatalog(['image-only'])
    const { screen } = await renderApp('/playground')
    await expect
      .element(screen.getByRole('combobox', { name: '选择在线模型' }))
      .toBeVisible()
    const model = screen.getByLabelText('模型', { exact: true })
    await userEvent.fill(screen.getByPlaceholder('预设名称'), 'Custom')
    const save = screen.getByRole('button', { name: '保存', exact: true })
    await expect.element(model).toHaveValue('')
    await expect.element(save).toBeDisabled()
    await userEvent.fill(model, 'other-chat')
    await expect.element(save).toBeEnabled()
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
            capabilities: ['text'],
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

    const calls: { body: unknown; authorization: string | null }[] = []
    const invokePath = `/api/v1/billing-accounts/${acctId}/playground/invoke`
    const nativeFetch = globalThis.fetch
    const stub = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        if (input !== invokePath) return nativeFetch(input, init)
        const request = new Request(new URL(invokePath, location.origin), init)
        calls.push({
          authorization: request.headers.get('authorization'),
          body: await request.json(),
        })
        return Response.json({
          choices: [
            { message: { role: 'assistant', content: 'Gateway works!' } },
          ],
        })
      })
    try {
      await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
      await expect
        .element(screen.getByText('Gateway works!', { exact: true }))
        .toBeVisible()
      expect(calls).toEqual([
        {
          authorization: `Bearer ${testSession.accessToken}`,
          body: {
            protocol: 'chat',
            model: 'gpt-4o',
            stream: false,
            body: expect.objectContaining({ stream: false, temperature: 0 }),
          },
        },
      ])
    } finally {
      stub.mockRestore()
    }
  })

  it.each([
    {
      label: 'OpenAI Chat (/v1/chat/completions)',
      protocol: 'chat',
      delta: (text: string) => ({ choices: [{ delta: { content: text } }] }),
    },
    {
      label: 'OpenAI Responses (/v1/responses)',
      protocol: 'responses',
      delta: (text: string) => ({
        type: 'response.output_text.delta',
        delta: text,
      }),
    },
    {
      label: 'Anthropic Messages (/v1/messages)',
      protocol: 'messages',
      delta: (text: string) => ({
        type: 'content_block_delta',
        delta: { type: 'text_delta', text },
      }),
    },
    {
      label: 'Google Gemini (/v1beta/models/:model)',
      protocol: 'gemini',
      delta: (text: string) => ({
        candidates: [{ content: { role: 'model', parts: [{ text }] } }],
      }),
    },
  ])(
    'renders $label streamed chunks and carries forward conversation history',
    async ({ label, protocol, delta }) => {
      seedPlayground()
      const invokePath = `/api/v1/billing-accounts/${acctId}/playground/invoke`
      const nativeFetch = globalThis.fetch
      const calls: { body: unknown; authorization: string | null }[] = []
      const stub = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input, init) => {
          if (input !== invokePath) return nativeFetch(input, init)
          const request = new Request(
            new URL(invokePath, location.origin),
            init
          )
          calls.push({
            body: await request.json(),
            authorization: request.headers.get('authorization'),
          })
          const fragments =
            calls.length === 1 ? ['Total ', 'is 42'] : ['Confirmed ', '42']
          const terminal = {
            chat: '[DONE]',
            responses: '{"type":"response.completed"}',
            messages: '{"type":"message_stop"}',
            gemini: '{"candidates":[{"finishReason":"STOP"}]}',
          }[protocol]!
          const sse =
            fragments
              .map((fragment) => `data: ${JSON.stringify(delta(fragment))}\n\n`)
              .join('') + `data: ${terminal}\n\n`
          return new Response(sse, {
            headers: { 'content-type': 'text/event-stream' },
          })
        })
      try {
        const { screen } = await renderApp('/playground')
        await userEvent.click(
          screen.getByRole('combobox', { name: '协议 / 模态' })
        )
        await userEvent.click(screen.getByRole('option', { name: label }))
        const prompt = screen.getByRole('textbox', { name: '用户输入' })
        const send = screen.getByRole('button', { name: '发送请求' })
        await userEvent.fill(prompt, 'Add 19 and 23')
        await userEvent.click(send)
        await expect
          .element(screen.getByRole('button', { name: '清空对话（1 轮）' }))
          .toBeVisible()
        await expect
          .element(screen.getByText('Total is 42', { exact: true }))
          .toBeVisible()

        await userEvent.fill(prompt, 'Confirm the previous total')
        await userEvent.click(send)
        await expect
          .element(screen.getByRole('button', { name: '清空对话（2 轮）' }))
          .toBeVisible()
        await expect
          .element(screen.getByText('Confirmed 42', { exact: true }))
          .toBeVisible()

        expect(calls).toHaveLength(2)
        const conversation = [
          { role: 'user', content: 'Add 19 and 23' },
          { role: 'assistant', content: 'Total is 42' },
          { role: 'user', content: 'Confirm the previous total' },
        ]
        const history =
          protocol === 'gemini'
            ? {
                contents: [
                  { role: 'user', parts: [{ text: 'Add 19 and 23' }] },
                  { role: 'model', parts: [{ text: 'Total is 42' }] },
                  {
                    role: 'user',
                    parts: [{ text: 'Confirm the previous total' }],
                  },
                ],
              }
            : {
                [protocol === 'responses' ? 'input' : 'messages']: [
                  ...(protocol === 'chat'
                    ? [{ role: 'system', content: expect.any(String) }]
                    : []),
                  ...conversation,
                ],
              }
        expect(calls[1]).toEqual({
          authorization: `Bearer ${testSession.accessToken}`,
          body: {
            protocol,
            model: 'gpt-4o',
            stream: true,
            body: expect.objectContaining({
              ...(protocol === 'gemini' ? {} : { stream: true }),
              ...history,
            }),
          },
        })
      } finally {
        stub.mockRestore()
      }
    }
  )

  it('symptom: changing billing accounts forwards previous history and a manually entered key', async () => {
    await setViewport(1280, 900)
    seedPlayground()
    const nextAccount = '30000000-0000-4000-8000-000000000002'
    clientServer.on(`GET /orgs/${orgId}/billing-accounts`, () => ({
      body: {
        items: [
          { id: acctId, orgId, name: 'Default Wallet', currency: 'USD' },
          { id: nextAccount, orgId, name: 'Second Wallet', currency: 'USD' },
        ],
      },
    }))
    const nativeFetch = globalThis.fetch
    const calls: { path: string; body: unknown }[] = []
    const stub = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (path, init) => {
        if (typeof path !== 'string' || !path.endsWith('/playground/invoke'))
          return nativeFetch(path, init)
        calls.push({ path, body: JSON.parse(String(init?.body)) })
        return new Response(
          'data: {"choices":[{"delta":{"content":"done"}}]}\n\ndata: [DONE]\n\n',
          {
            headers: { 'content-type': 'text/event-stream' },
          }
        )
      })
    try {
      const { screen } = await renderApp('/playground')
      await userEvent.fill(
        screen.getByPlaceholder('留空使用会话临时凭证'),
        'sk_local_first'
      )
      await userEvent.fill(
        screen.getByRole('textbox', { name: '用户输入' }),
        'First account conversation'
      )
      await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
      await expect
        .element(screen.getByRole('button', { name: '清空对话（1 轮）' }))
        .toBeVisible()

      await userEvent.click(
        screen.getByText('Default Wallet (USD)', { exact: true })
      )
      await userEvent.click(
        screen.getByRole('option', { name: 'Second Wallet (USD)' })
      )
      await userEvent.fill(
        screen.getByRole('textbox', { name: '用户输入' }),
        'Second account conversation'
      )
      await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
      await vi.waitFor(() => expect(calls).toHaveLength(2))
      expect(calls[0]).toMatchObject({
        path: `/api/v1/billing-accounts/${acctId}/playground/invoke`,
        body: { api_key: 'sk_local_first' },
      })
      expect(calls[1]).toMatchObject({
        path: `/api/v1/billing-accounts/${nextAccount}/playground/invoke`,
        body: {
          body: {
            messages: [
              { role: 'system', content: expect.any(String) },
              { role: 'user', content: 'Second account conversation' },
            ],
          },
        },
      })
      expect(calls[1]?.body).not.toHaveProperty('api_key')
    } finally {
      stub.mockRestore()
    }
  })

  it.each([
    [
      'OpenAI Chat',
      { choices: [{ delta: { content: 'partial answer' } }] },
      { error: { message: 'Failed during inference' } },
    ],
    [
      'OpenAI Responses',
      { type: 'response.output_text.delta', delta: 'partial answer' },
      { type: 'error', message: 'Failed during inference' },
    ],
    [
      'Anthropic Messages',
      {
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: 'partial answer' },
      },
      { type: 'error', error: { message: 'Failed during inference' } },
    ],
    [
      'Google Gemini',
      { candidates: [{ content: { parts: [{ text: 'partial answer' }] } }] },
      { error: { code: 502, message: 'Failed during inference' } },
    ],
  ] as const)(
    'symptom: %s Playground saves a failed partial answer as a completed turn',
    async (label, delta, failure) => {
      seedPlayground()
      const nativeFetch = globalThis.fetch
      const stub = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input, init) => {
          if (
            typeof input !== 'string' ||
            !input.endsWith('/playground/invoke')
          )
            return nativeFetch(input, init)
          const sse = `data: ${JSON.stringify(delta)}\r\n\r\ndata: ${JSON.stringify(failure)}\r\n\r\n`
          return new Response(sse, {
            headers: { 'content-type': 'text/event-stream' },
          })
        })
      try {
        const { screen } = await renderApp('/playground')
        await userEvent.click(
          screen.getByRole('combobox', { name: '协议 / 模态' })
        )
        await userEvent.click(
          screen.getByRole('option', { name: new RegExp(label) })
        )
        await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
        await expect
          .element(
            screen.getByText('Failed during inference', { exact: true }),
            { timeout: 1500 }
          )
          .toBeVisible()
        await expect
          .element(screen.getByText('partial answer', { exact: true }))
          .toBeVisible()
        await expect
          .element(screen.getByRole('button', { name: '清空对话（1 轮）' }))
          .not.toBeInTheDocument()
      } finally {
        stub.mockRestore()
      }
    }
  )

  it('symptom: stopping an in-flight JSON inference leaves it running', async () => {
    seedPlayground()
    const path = `/api/v1/billing-accounts/${acctId}/playground/invoke`
    const nativeFetch = globalThis.fetch
    const requests: AbortSignal[] = []
    let release!: () => void
    const waiting = new Promise<Response>((resolve) => {
      release = () => resolve(Response.json({}))
    })
    const stub = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input, init) => {
        if (input !== path) return nativeFetch(input, init)
        if (!init?.signal)
          throw new Error('Playground must forward the stop signal')
        requests.push(init.signal)
        init.signal.addEventListener('abort', release, { once: true })
        return waiting
      })
    try {
      const { screen } = await renderApp('/playground')
      await userEvent.click(screen.getByLabelText('流式输出（SSE）'))
      await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
      await vi.waitFor(() => expect(requests).toHaveLength(1))
      await userEvent.click(screen.getByRole('button', { name: '停止' }))
      expect(requests[0]?.aborted).toBe(true)
      await expect
        .element(screen.getByRole('button', { name: '发送请求' }))
        .toBeEnabled()
      await expect.element(screen.getByRole('alert')).not.toBeInTheDocument()
    } finally {
      release()
      stub.mockRestore()
    }
  })

  it('symptom: a model that only supports embeddings advertises Chat SDK examples', async () => {
    seedWorkspace()
    const model = {
      name: 'embedding-model',
      display_name: 'Embedding fixture',
      provider_brand: 'OpenAI',
      description: '',
      capabilities: ['embedding'],
      context_length: null,
      max_output_tokens: null,
      operations: ['embeddings'],
      tags: [],
      pricing: null,
      pricing_by_operation: {},
      sdk_snippets: {},
    }
    clientServer.on('GET /models/embedding-model', () => ({ body: model }))
    clientServer.on('GET /meta', () => ({
      body: { gateway_public_url: 'https://api.stg.test' },
    }))
    const { screen } = await renderApp('/models/embedding-model')
    await expect
      .element(screen.getByRole('tab', { name: 'Embeddings', exact: true }))
      .toBeVisible()
    expect(screen.getByRole('tab').elements()).toHaveLength(1)
    await expect
      .element(screen.getByRole('link', { name: '在 Playground 中试用' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByText(/https:\/\/api\.stg\.test\/v1\/embeddings/))
      .toBeVisible()
  })

  it('symptom: exporting charges drops the active request ID filter', async () => {
    seedWorkspace()
    const requestId = '70000000-0000-4000-8000-000000000001'
    const exportPath = `GET /billing-accounts/${acctId}/export`
    clientServer.on(`GET /billing-accounts/${acctId}/charges`, () => ({
      body: { items: [] },
    }))
    clientServer.on(exportPath, () => ({ body: 'request_id\n' + requestId }))
    const clickDownload = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {})
    try {
      const { screen } = await renderApp('/billing')
      await userEvent.fill(
        screen.getByPlaceholder('按请求 ID 精准过滤…'),
        requestId
      )
      await userEvent.click(
        screen.getByRole('button', { name: '导出消费 CSV' })
      )
      await vi.waitFor(() => expect(clickDownload).toHaveBeenCalledOnce())
      expect(clientServer.requestsTo(exportPath)).toEqual([
        expect.objectContaining({
          params: { type: 'charges', request_id: requestId },
        }),
      ])
    } finally {
      clickDownload.mockRestore()
    }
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

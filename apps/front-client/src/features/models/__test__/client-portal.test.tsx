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
          category: 'chat',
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

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
})

describe('front-client portal flows', () => {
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

  it('renders model marketplace with override pricing and opens model detail calculator', async () => {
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
        has_override: true,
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
  })

  it('creates an API key and reveals the one-time secret', async () => {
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
        enterpriseMemberId: null,
        name: 'My App Key',
        keyPrefix: 'sk_live_99',
        role: 'INVOKER',
        allowedCidrs: [],
        models: [],
        operations: [],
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
    await userEvent.click(screen.getByRole('button', { name: '创建密钥' }))
    await expect
      .element(screen.getByText('sk_live_99_secret_once', { exact: true }))
      .toBeVisible()
  })

  it('invokes non-streaming OpenAI Chat with the current session', async () => {
    seedPlayground()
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
    await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
    await expect
      .element(screen.getByText('Gateway works!', { exact: true }))
      .toBeVisible()
    expect(
      clientServer.requestsTo(
        `POST /billing-accounts/${acctId}/playground/invoke`
      )
    ).toEqual([
      expect.objectContaining({
        authorization: `Bearer ${testSession.accessToken}`,
        body: {
          protocol: 'chat',
          model: 'gpt-4o',
          body: expect.objectContaining({ stream: false }),
        },
      }),
    ])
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
          const sse = fragments
            .map((fragment) => `data: ${JSON.stringify(delta(fragment))}\n\n`)
            .join('')
          return new Response(sse, {
            headers: { 'content-type': 'text/event-stream' },
          })
        })
      try {
        const { screen } = await renderApp('/playground')
        await userEvent.click(screen.getByRole('combobox', { name: '协议' }))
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
            body: expect.objectContaining({
              stream: true,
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
          'data: {"choices":[{"delta":{"content":"done"}}]}\n\n',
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

  it('symptom: stopping an in-flight JSON inference leaves it running', async () => {
    seedPlayground()
    const endpoint = `POST /billing-accounts/${acctId}/playground/invoke`
    let release!: () => void
    const waiting = new Promise<{ body: unknown }>((resolve) => {
      release = () => resolve({ body: {} })
    })
    clientServer.on(endpoint, ({ signal }) => {
      signal?.addEventListener?.('abort', release)
      return waiting
    })
    try {
      const { screen } = await renderApp('/playground')
      await userEvent.click(screen.getByLabelText('流式输出（SSE）'))
      await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
      await vi.waitFor(() =>
        expect(clientServer.requestsTo(endpoint)).toHaveLength(1)
      )
      const signal = clientServer.requestsTo(endpoint)[0]?.signal
      await userEvent.click(screen.getByRole('button', { name: '停止' }))
      expect(signal?.aborted).toBe(true)
      await expect
        .element(screen.getByRole('button', { name: '发送请求' }))
        .toBeEnabled()
      await expect.element(screen.getByRole('alert')).not.toBeInTheDocument()
    } finally {
      release()
    }
  })

  it('symptom: a model that only supports embeddings advertises Chat SDK examples', async () => {
    seedWorkspace()
    const model = {
      name: 'embedding-model',
      display_name: 'Embedding fixture',
      provider_brand: 'OpenAI',
      description: '',
      category: 'embeddings',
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
    await expect
      .element(screen.getByRole('tab', { name: 'OpenAI TS' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('tab', { name: 'Anthropic SDK' }))
      .not.toBeInTheDocument()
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

  it('saves routing preferences on /preferences', async () => {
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
          updated_at: '2026-12-03T00:00:00.000Z',
        },
      })
    )
    const { screen } = await renderApp('/preferences')
    await userEvent.click(
      screen.getByLabelText('仅使用零数据留存（Zero Data Retention）端点')
    )
    await userEvent.click(screen.getByRole('button', { name: '保存偏好' }))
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

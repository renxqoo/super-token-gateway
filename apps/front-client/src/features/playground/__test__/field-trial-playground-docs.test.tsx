import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { extractPlaygroundUsage } from '@gateway/ai/playground'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { type MarketplaceModel } from '@/api/marketplace'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'
import { estimatePlaygroundUsageCost } from '../playground-usage'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000321'
const modelPricedId = '30000000-0000-4000-8000-000000000322'

const pricedChatModel: MarketplaceModel = {
  id: modelPricedId,
  public_id: 'deepseek-flash',
  display_name: 'DeepSeek Flash',
  provider_family: 'deepseek',
  capabilities: ['text'],
  context_window: 128000,
  max_output_tokens: 8192,
  enabled: true,
  created_at: '2026-12-01T00:00:00.000Z',
  available_routes: 1,
  pricing: {
    display_currency: 'USD',
    customer_rates: {
      currency: 'USD',
      source_currency: 'USD',
      fx_applied: false,
      operation: 'chat',
      basis: 'PROVIDER_USAGE',
      input: '1',
      output: '2',
    },
    rate_cards: [
      {
        id: 'rc-deepseek',
        operation: 'chat',
        currency: 'USD',
        basis: 'PROVIDER_USAGE',
        rates: {
          input_tokens: { numerator: '1000', denominator: '1' },
          output_tokens: { numerator: '2000', denominator: '1' },
        },
        ceilings: {},
        pricing_spec: {},
        version: 1,
        effective_from: '2026-12-01T00:00:00.000Z',
      },
    ],
    time_window_modifiers: [],
  },
}

const unpricedChatModel: MarketplaceModel = {
  id: '30000000-0000-4000-8000-000000000321',
  public_id: 'unpriced-preview',
  display_name: 'Unpriced Preview',
  provider_family: 'openai',
  capabilities: ['text'],
  context_window: 64000,
  max_output_tokens: 4096,
  enabled: true,
  created_at: '2026-12-01T00:00:00.000Z',
  available_routes: 1,
  pricing: null,
}

function seedPlaygroundWorkspace(models: MarketplaceModel[]) {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(orgId)
  clientServer.on('GET /currencies', () => ({
    body: {
      items: [
        {
          code: 'USD',
          name: 'US Dollar',
          symbol: '$',
          decimals: 9,
          minor_digits: 2,
          kind: 'FIAT',
          settlement_enabled: true,
          fiat_payment_enabled: true,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on('GET /orgs', () => ({
    body: {
      items: [
        {
          id: orgId,
          name: 'Alice Personal',
          slug: 'alice-personal',
          kind: 'PERSONAL',
          settlement_currency: 'USD',
          referral_code: 'REF-PG',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
          member_role: 'OWNER',
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${orgId}/wallet`, () => ({
    body: {
      organization_id: orgId,
      currency: 'USD',
      cash_atoms: '10000000000',
      grant_atoms: '0',
      grant_remaining_atoms: '0',
      subscription_atoms: '0',
      subscription_remaining_atoms: '0',
      available_atoms: '10000000000',
      reserved_atoms: '0',
      frozen_debt: false,
      debt_atoms: '0',
      balance_version: '1',
      updated_at: '2026-12-01T00:00:00.000Z',
      grants: [],
    },
  }))
  clientServer.on('GET /models', () => ({ body: { items: models } }))
  clientServer.on(`GET /orgs/${orgId}/api-keys`, () => ({
    body: {
      items: [
        {
          id: '50000000-0000-4000-8000-000000000321',
          organization_id: orgId,
          created_by_user_id: testSession.user.id,
          name: 'PG Key',
          key_prefix: 'sk_live_pg',
          allowed_models: null,
          rpm_limit: null,
          tpm_limit: null,
          max_concurrency: null,
          spend_limit_atoms: null,
          spend_limit_window: null,
          enabled: true,
          revoked_at: null,
          expires_at: null,
          last_used_at: null,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${orgId}/preferences`, () => ({
    body: {
      preferences: {
        organization_id: orgId,
        default_provider_sort: 'latency',
        allowed_providers: ['openai'],
        ignored_providers: [],
        fallback_models: [],
        zdr_only: true,
        playground_presets: {},
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    },
  }))
}

function createSseResponse(frames: unknown[], requestId: string): Response {
  const encoder = new TextEncoder()
  const payload =
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') +
    'data: [DONE]\n\n'
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream',
      'x-request-id': requestId,
      'x-gateway-routed-model': 'deepseek-flash',
    },
  })
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
})

describe('field trial playground, docs embeddings, and preset decoupling', () => {
  it('symptom: /playground auto-selects unpriced model and leaves unpriced options selectable', async () => {
    const { innerWidth, innerHeight } = window
    onTestFinished(async () => {
      await page.viewport(innerWidth, innerHeight)
    })
    await page.viewport(1280, 900)
    seedPlaygroundWorkspace([unpricedChatModel, pricedChatModel])

    const { screen } = await renderApp('/playground')
    const picker = screen.getByRole('combobox', { name: '选择在线模型' })
    await expect.element(picker).toHaveTextContent('DeepSeek Flash')

    await userEvent.click(picker)
    const unpricedOption = screen.getByRole('option', {
      name: /Unpriced Preview（unpriced-preview）（暂未发布定价，暂不可调用）/,
    })
    await expect.element(unpricedOption).toBeVisible()
    await expect
      .element(unpricedOption)
      .toHaveAttribute('aria-disabled', 'true')
  })

  it('symptom: /docs Embeddings snippet uses chat-only model instead of catalog embedding model or text-embedding-3-small fallback', async () => {
    seedPlaygroundWorkspace([pricedChatModel])
    const { screen: fallbackScreen } = await renderApp('/docs')
    await expect
      .element(fallbackScreen.getByTestId('docs-embedding-fallback-hint'))
      .toBeVisible()
    await userEvent.click(
      fallbackScreen.getByRole('tab', { name: 'Embeddings' })
    )
    await expect
      .element(fallbackScreen.getByText(/text-embedding-3-small/).first())
      .toBeVisible()
    await fallbackScreen.unmount()

    const embeddingModel: MarketplaceModel = {
      ...pricedChatModel,
      id: '30000000-0000-4000-8000-000000000329',
      public_id: 'bge-large-zh',
      display_name: 'BGE Large ZH',
      capabilities: ['embedding'],
    }
    seedPlaygroundWorkspace([pricedChatModel, embeddingModel])
    const { screen: catalogScreen } = await renderApp('/docs')
    await userEvent.click(
      catalogScreen.getByRole('tab', { name: 'Embeddings' })
    )
    await expect
      .element(catalogScreen.getByText(/"model":"bge-large-zh"/))
      .toBeVisible()
    expect(
      catalogScreen.getByTestId('docs-embedding-fallback-hint').query()
    ).toBeNull()
  })

  it('symptom: /playground SSE streaming omits stream_options, drops token usage and settled cost, and overwrites previous conversation turns', async () => {
    const { innerWidth, innerHeight } = window
    onTestFinished(async () => {
      await page.viewport(innerWidth, innerHeight)
    })
    await page.viewport(1280, 900)
    seedPlaygroundWorkspace([pricedChatModel])

    const reqId1 = '92000000-0000-4000-8000-000000000501'
    const reqId2 = '92000000-0000-4000-8000-000000000502'

    clientServer.on(`GET /orgs/${orgId}/usage`, () => ({
      body: {
        items: [
          {
            id: '91000000-0000-4000-8000-000000000502',
            request_id: reqId2,
            created_at: '2026-12-20T10:02:00.000Z',
            organization_id: orgId,
            api_key_id: null,
            model_id: modelPricedId,
            operation: 'chat',
            status: 'SETTLED',
            input_tokens: '180',
            output_tokens: '60',
            cache_read_tokens: '0',
            cache_write_5m_tokens: '0',
            cache_write_1h_tokens: '0',
            reasoning_tokens: '0',
            media_units: '0',
            customer_currency: 'USD',
            customer_cost_atoms: '25000000',
            sub_deducted_atoms: '0',
            grant_deducted_atoms: '0',
            cash_deducted_atoms: '25000000',
            refunded_atoms: '0',
            fx_rate_snapshot: null,
            latency_ms: 140,
            ttft_ms: 35,
            error_code: null,
          },
          {
            id: '91000000-0000-4000-8000-000000000501',
            request_id: reqId1,
            created_at: '2026-12-20T10:01:00.000Z',
            organization_id: orgId,
            api_key_id: null,
            model_id: modelPricedId,
            operation: 'chat',
            status: 'SETTLED',
            input_tokens: '120',
            output_tokens: '45',
            cache_read_tokens: '0',
            cache_write_5m_tokens: '0',
            cache_write_1h_tokens: '0',
            reasoning_tokens: '0',
            media_units: '0',
            customer_currency: 'USD',
            customer_cost_atoms: '15000000',
            sub_deducted_atoms: '0',
            grant_deducted_atoms: '0',
            cash_deducted_atoms: '15000000',
            refunded_atoms: '0',
            fx_rate_snapshot: null,
            latency_ms: 110,
            ttft_ms: 30,
            error_code: null,
          },
        ],
        next_cursor: null,
      },
    }))

    const proxyPath = `/api/v1/orgs/${orgId}/playground/proxy`
    const capturedBodies: Record<string, unknown>[] = []
    const nativeFetch = globalThis.fetch
    let callIndex = 0
    const stub = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        if (input !== proxyPath) return nativeFetch(input, init)
        const parsedBody =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {}
        capturedBodies.push(parsedBody)
        callIndex += 1
        if (callIndex === 1) {
          return createSseResponse(
            [
              { choices: [{ delta: { content: '第一轮流式回复' } }] },
              {
                choices: [],
                usage: { prompt_tokens: 120, completion_tokens: 45 },
              },
            ],
            reqId1
          )
        }
        return createSseResponse(
          [
            { choices: [{ delta: { content: '第二轮跟进回答' } }] },
            {
              choices: [],
              usage: { prompt_tokens: 180, completion_tokens: 60 },
            },
          ],
          reqId2
        )
      })

    try {
      const { screen } = await renderApp('/playground')
      await userEvent.fill(
        screen.getByLabelText('个人 API Key（必填）'),
        'sk_live_stream_test'
      )
      const promptInput = screen.getByLabelText('用户输入')
      await userEvent.clear(promptInput)
      await userEvent.fill(promptInput, '第一轮问题')
      await userEvent.click(screen.getByRole('button', { name: '发送请求' }))

      await expect.element(screen.getByText('第一轮流式回复')).toBeVisible()
      await expect
        .element(screen.getByText('Token 输入 120 / 输出 45').first())
        .toBeVisible()
      await expect
        .element(screen.getByText('费用 $0.015').first())
        .toBeVisible()
      expect(
        (capturedBodies[0]?.body as Record<string, unknown>)?.stream_options
      ).toEqual({ include_usage: true })

      await userEvent.fill(promptInput, '第二轮追问')
      await userEvent.click(screen.getByRole('button', { name: '发送请求' }))

      await expect.element(screen.getByText('第二轮跟进回答')).toBeVisible()
      await expect
        .element(screen.getByTestId('playground-turn-user-0'))
        .toHaveTextContent('第一轮问题')
      await expect
        .element(screen.getByTestId('playground-turn-assistant-1'))
        .toHaveTextContent('第一轮流式回复')
      await expect
        .element(screen.getByTestId('playground-turn-user-2'))
        .toHaveTextContent('第二轮追问')
      await expect
        .element(screen.getByTestId('playground-turn-assistant-3'))
        .toHaveTextContent('第二轮跟进回答')
      expect(
        (capturedBodies[1]?.body as { messages?: unknown[] })?.messages
      ).toEqual(
        expect.arrayContaining([
          { role: 'user', content: '第一轮问题' },
          { role: 'assistant', content: '第一轮流式回复' },
          { role: 'user', content: '第二轮追问' },
        ])
      )
    } finally {
      stub.mockRestore()
    }

    expect(
      extractPlaygroundUsage('responses', [
        {
          type: 'response.completed',
          response: { usage: { input_tokens: 33, output_tokens: 17 } },
        },
      ])
    ).toEqual({ inputTokens: 33, outputTokens: 17, totalTokens: 50 })
    expect(
      extractPlaygroundUsage('messages', [
        { type: 'message_start', message: { usage: { input_tokens: 21 } } },
        { type: 'message_delta', usage: { output_tokens: 9 } },
      ])
    ).toEqual({ inputTokens: 21, outputTokens: 9, totalTokens: 30 })
    expect(
      extractPlaygroundUsage('gemini', [
        { usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 12 } },
      ])
    ).toEqual({ inputTokens: 40, outputTokens: 12, totalTokens: 52 })
  })

  it('symptom: saving a Playground preset mutates or resends routing preference fields', async () => {
    seedPlaygroundWorkspace([pricedChatModel])
    clientServer.on(`PUT /orgs/${orgId}/preferences`, ({ body }) => ({
      body: {
        preferences: {
          organization_id: orgId,
          default_provider_sort: 'latency',
          allowed_providers: ['openai'],
          ignored_providers: [],
          fallback_models: [],
          zdr_only: true,
          playground_presets:
            (body as { playground_presets?: Record<string, unknown> })
              .playground_presets ?? {},
          updated_at: '2026-12-01T00:00:00.000Z',
        },
      },
    }))

    const { screen } = await renderApp('/playground')
    await userEvent.fill(
      screen.getByLabelText('将当前配置保存为预设'),
      '快速验证'
    )
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`PUT /orgs/${orgId}/preferences`)
      ).toHaveLength(1)
    )
    const sentBody = clientServer.requestsTo(
      `PUT /orgs/${orgId}/preferences`
    )[0]?.body as Record<string, unknown>
    expect(Object.keys(sentBody)).toEqual(['playground_presets'])
    expect(sentBody.playground_presets).toHaveProperty('快速验证')
  })

  it('symptom: estimatePlaygroundUsageCost ignores cached_input_tokens or double-bills reasoning_tokens', () => {
    const cachedReasoningModel: MarketplaceModel = {
      ...pricedChatModel,
      pricing: {
        display_currency: 'USD',
        customer_rates: {
          currency: 'USD',
          source_currency: 'USD',
          fx_applied: false,
          operation: 'chat',
          basis: 'PROVIDER_USAGE',
          input: '10',
          output: '30',
          cache_read: '2',
          reasoning: '50',
        },
        rate_cards: [
          {
            id: 'rc-cached-reasoning',
            operation: 'chat',
            currency: 'USD',
            basis: 'PROVIDER_USAGE',
            rates: {
              input_tokens: { numerator: '10000', denominator: '1' },
              cached_input_tokens: { numerator: '2000', denominator: '1' },
              output_tokens: { numerator: '30000', denominator: '1' },
            },
            ceilings: {},
            pricing_spec: {
              reasoning_rate: { numerator: '50000', denominator: '1' },
            },
            version: 1,
            effective_from: '2026-12-01T00:00:00.000Z',
          },
        ],
        time_window_modifiers: [],
      },
    }

    const cost = estimatePlaygroundUsageCost(
      cachedReasoningModel,
      'chat',
      {
        inputTokens: 60000,
        cacheReadTokens: 40000,
        outputTokens: 20000,
        reasoningTokens: 10000,
      },
      'USD'
    )
    expect(cost).toBe('$1.48')
  })

  it('symptom: Playground drops partial streamed output on Stop and omits workspace currency on listModels', async () => {
    seedPlaygroundWorkspace([pricedChatModel])
    const encoder = new TextEncoder()
    const stub = vi
      .spyOn((await import('@/api')).marketplaceApi, 'invokePlayground')
      .mockImplementation((_org, _req, signal) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  choices: [{ delta: { content: '部分流式正文' } }],
                })}\n\n`
              )
            )
            signal.addEventListener(
              'abort',
              () => {
                controller.error(new DOMException('Aborted', 'AbortError'))
              },
              { once: true }
            )
          },
        })
        return Promise.resolve(
          new Response(stream, {
            status: 200,
            headers: {
              'content-type': 'text/event-stream',
              'x-request-id': 'req-stop-partial',
            },
          })
        )
      })

    try {
      const { screen } = await renderApp('/playground')
      await vi.waitFor(() =>
        expect(clientServer.requestsTo('GET /models')[0]?.params).toEqual({
          currency: 'USD',
        })
      )
      await userEvent.fill(
        screen.getByLabelText('个人 API Key（必填）'),
        'sk_live_stop_test'
      )
      await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
      await expect.element(screen.getByText('部分流式正文')).toBeVisible()
      await userEvent.click(screen.getByRole('button', { name: '停止' }))

      await expect
        .element(screen.getByTestId('playground-turn-assistant-1'))
        .toHaveTextContent('部分流式正文')
    } finally {
      stub.mockRestore()
    }
  })
})

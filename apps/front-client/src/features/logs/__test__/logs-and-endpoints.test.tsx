import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000011'
const modelId = '30000000-0000-4000-8000-000000000011'
const reqId1 = '70000000-0000-4000-8000-000000000001'
const reqId2 = '70000000-0000-4000-8000-000000000002'
const chargeId1 = '71000000-0000-4000-8000-000000000001'

function seedWorkspace() {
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
          name: 'Observability Org',
          slug: 'obs-org',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: 'REF-OBS',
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
      cash_atoms: '50000000000',
      grant_atoms: '0',
      grant_remaining_atoms: '0',
      subscription_atoms: '0',
      subscription_remaining_atoms: '0',
      available_atoms: '50000000000',
      reserved_atoms: '0',
      frozen_debt: false,
      debt_atoms: '0',
      balance_version: '1',
      updated_at: '2026-12-01T00:00:00.000Z',
      grants: [],
    },
  }))
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
})

describe('model endpoints, request logs, and async tasks', () => {
  it('fetches URL-encoded model endpoints with ZDR badge, operations, region, and live latency', async () => {
    seedWorkspace()
    clientServer.on('GET /models', () => ({
      body: {
        display_currency: 'USD',
        items: [
          {
            id: modelId,
            public_id: 'openai/gpt-4o',
            display_name: 'GPT-4o',
            provider_family: 'openai',
            capabilities: ['text', 'vision'],
            context_window: 128000,
            max_output_tokens: 16384,
            enabled: true,
            created_at: '2026-12-01T00:00:00.000Z',
            available_routes: 1,
            pricing: null,
          },
        ],
      },
    }))
    clientServer.on('GET /models/openai%2Fgpt-4o/endpoints', () => ({
      body: {
        model_id: modelId,
        public_id: 'openai/gpt-4o',
        display_name: 'GPT-4o',
        display_currency: 'USD',
        endpoints: [
          {
            name: 'GPT-4o | OpenAI Enterprise US',
            provider_name: 'OpenAI Enterprise US',
            tag: 'openai-zdr',
            operations: ['chat', 'responses'],
            context_window: 128000,
            max_output_tokens: 16384,
            zdr: true,
            data_collection: 'deny',
            region: 'us-east',
            latency_ms: 412.5,
            ttft_ms: 118.2,
            pricing: null,
          },
        ],
      },
    }))

    const { screen } = await renderApp('/models/openai%2Fgpt-4o')
    await expect.element(screen.getByText('可用上游端点')).toBeVisible()
    await expect
      .element(screen.getByText('GPT-4o | OpenAI Enterprise US'))
      .toBeVisible()
    await expect.element(screen.getByText('ZDR', { exact: true })).toBeVisible()
    await expect.element(screen.getByText('不留存/不训练')).toBeVisible()
    await expect.element(screen.getByText('us-east')).toBeVisible()
    await expect.element(screen.getByText('412.5 ms / 118.2 ms')).toBeVisible()
    expect(
      clientServer.requestsTo('GET /models/openai%2Fgpt-4o/endpoints')
    ).toHaveLength(1)
  })

  it('filters request logs, opens diagnostic sheet with attempts and charge, and lists async tasks', async () => {
    seedWorkspace()
    clientServer.on('GET /models', () => ({
      body: {
        items: [
          {
            id: modelId,
            public_id: 'gpt-4o',
            display_name: 'GPT-4o',
            provider_family: 'openai',
            capabilities: ['text'],
            context_window: 128000,
            max_output_tokens: 16384,
            enabled: true,
            created_at: '2026-12-01T00:00:00.000Z',
            available_routes: 1,
            pricing: null,
          },
        ],
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/request-logs`, ({ params }) => ({
      body: params.before_id
        ? {
            items: [
              {
                request_id: reqId2,
                started_at: '2026-12-20T09:00:00.000Z',
                charge_id: null,
                organization_id: orgId,
                api_key_id: null,
                operation: 'chat',
                model_public_id: 'gpt-4o',
                http_status: 429,
                duration_ms: 30,
                ttft_ms: null,
                error_code: 'rate_limit_exceeded',
                error_message: 'RPM limit hit',
                response_id: null,
                app_referer: null,
                app_title: null,
                tags: ['burst'],
                attempts: [],
              },
            ],
            next_cursor: null,
          }
        : {
            items: [
              {
                request_id: reqId1,
                started_at: '2026-12-20T10:00:00.000Z',
                charge_id: chargeId1,
                organization_id: orgId,
                api_key_id: null,
                operation: 'chat',
                model_public_id: 'gpt-4o',
                http_status: 200,
                duration_ms: 680,
                ttft_ms: 140,
                error_code: null,
                error_message: null,
                response_id: 'resp_001',
                app_referer: 'https://studio.example.test',
                app_title: 'Studio App',
                tags: ['prod', 'checkout'],
                attempts: [
                  {
                    attempt: 1,
                    status: 503,
                    latency_ms: 120,
                    ttft_ms: null,
                    retry_kind: 'upstream_5xx',
                    error_code: 'upstream_unavailable',
                  },
                  {
                    attempt: 2,
                    status: 200,
                    latency_ms: 560,
                    ttft_ms: 140,
                    retry_kind: null,
                    error_code: null,
                  },
                ],
              },
            ],
            next_cursor: {
              before_started_at: '2026-12-20T10:00:00.000Z',
              before_id: reqId1,
              before_request_id: reqId1,
            },
          },
    }))
    clientServer.on(`GET /orgs/${orgId}/request-logs/${reqId1}`, () => ({
      body: {
        request_log: {
          request_id: reqId1,
          started_at: '2026-12-20T10:00:00.000Z',
          charge_id: chargeId1,
          organization_id: orgId,
          api_key_id: null,
          operation: 'chat',
          model_public_id: 'gpt-4o',
          http_status: 200,
          duration_ms: 680,
          ttft_ms: 140,
          error_code: null,
          error_message: null,
          response_id: 'resp_001',
          app_referer: 'https://studio.example.test',
          app_title: 'Studio App',
          tags: ['prod', 'checkout'],
          attempts: [
            {
              attempt: 1,
              status: 503,
              latency_ms: 120,
              ttft_ms: null,
              retry_kind: 'upstream_5xx',
              error_code: 'upstream_unavailable',
            },
            {
              attempt: 2,
              status: 200,
              latency_ms: 560,
              ttft_ms: 140,
              retry_kind: null,
              error_code: null,
            },
          ],
        },
        charge: {
          id: chargeId1,
          request_id: reqId1,
          created_at: '2026-12-20T10:00:01.000Z',
          model_id: modelId,
          operation: 'chat',
          status: 'SETTLED',
          input_tokens: '1500',
          output_tokens: '400',
          cache_read_tokens: '100',
          reasoning_tokens: '0',
          media_units: '0',
          customer_currency: 'USD',
          customer_cost_atoms: '450000000',
          refunded_atoms: '0',
          latency_ms: 680,
          ttft_ms: 140,
          error_code: null,
        },
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/async-tasks`, () => ({
      body: {
        items: [
          {
            id: 'task_80000000-0000-4000-8000-000000000001',
            request_id: reqId1,
            charge_id: chargeId1,
            organization_id: orgId,
            api_key_id: null,
            model_public_id: 'sora-2',
            operation: 'videos',
            status: 'FAILED',
            user_cancelled: false,
            failure_category: 'UPSTREAM_SYSTEM',
            refund_eligibility: 'AUTO_REFUNDED',
            refund_tx_id: '82000000-0000-4000-8000-000000000001',
            result_json: { error: 'render_node_crash' },
            created_at: '2026-12-20T11:00:00.000Z',
            updated_at: '2026-12-20T11:05:00.000Z',
            completed_at: '2026-12-20T11:05:00.000Z',
          },
        ],
        next_cursor: null,
      },
    }))

    const { screen } = await renderApp('/logs')
    await expect.element(screen.getByText(reqId1)).toBeVisible()
    await expect.element(screen.getByText('2 次')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '排障详情' }))
    await expect.element(screen.getByText('请求排障详情')).toBeVisible()
    await expect.element(screen.getByText('Studio App')).toBeVisible()
    await expect
      .element(screen.getByText('https://studio.example.test'))
      .toBeVisible()
    await expect.element(screen.getByText('upstream_5xx')).toBeVisible()
    await expect.element(screen.getByText('$0.45')).toBeVisible()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(screen.getByRole('button', { name: '加载更多日志' }))
    await expect.element(screen.getByText(reqId2)).toBeVisible()

    await userEvent.fill(screen.getByLabelText('HTTP 状态码'), '429')
    await userEvent.fill(screen.getByLabelText('错误码'), 'rate_limit_exceeded')
    await userEvent.click(screen.getByRole('button', { name: '查询' }))
    await vi.waitFor(() => {
      const calls = clientServer.requestsTo(`GET /orgs/${orgId}/request-logs`)
      expect(calls.at(-1)?.params).toMatchObject({
        status: 429,
        error_code: 'rate_limit_exceeded',
      })
    })

    await userEvent.click(screen.getByRole('tab', { name: '异步任务' }))
    await expect
      .element(screen.getByText('task_80000000-0000-4000-8000-000000000001'))
      .toBeVisible()
    await expect.element(screen.getByText('上游故障')).toBeVisible()
    await expect.element(screen.getByText('已自动退款')).toBeVisible()
  })
})

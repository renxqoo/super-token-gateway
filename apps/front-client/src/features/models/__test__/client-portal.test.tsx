import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000001'
const modelId = '30000000-0000-4000-8000-000000000001'

function seedWorkspace(currency: 'USD' | 'POINTS' = 'USD') {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(orgId)
  clientServer.on('GET /orgs', () => ({
    body: {
      items: [
        {
          id: orgId,
          name: 'Alice Personal',
          slug: 'personal-alice',
          kind: 'PERSONAL',
          settlement_currency: currency,
          referral_code: 'REF-ALICE',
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
      currency,
      cash_atoms: currency === 'USD' ? '50000000000' : '50000000',
      grant_atoms: '0',
      grant_remaining_atoms: '0',
      subscription_atoms: '0',
      subscription_remaining_atoms: '0',
      available_atoms: currency === 'USD' ? '50000000000' : '50000000',
      reserved_atoms: '0',
      frozen_debt: false,
      debt_atoms: '0',
      balance_version: '1',
      updated_at: '2026-12-01T00:00:00.000Z',
      grants: [],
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

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
})

describe('front-client v6 core portal flows', () => {
  it('renders models marketplace with org currency pricing and detail estimator', async () => {
    seedWorkspace('POINTS')
    clientServer.on('GET /models', () => ({
      body: {
        items: [
          {
            id: modelId,
            public_id: 'claude-sonnet-4',
            display_name: 'Claude Sonnet 4',
            provider_family: 'anthropic',
            capabilities: ['text'],
            context_window: 200000,
            max_output_tokens: 8192,
            enabled: true,
            created_at: '2026-12-01T00:00:00.000Z',
            available_routes: 2,
            pricing: {
              version: 3,
              customer_rates_usd: { input: '3', output: '15' },
              customer_rates_points: { input: '3000', output: '15000' },
            },
          },
        ],
      },
    }))

    const { screen } = await renderApp('/models')
    await expect.element(screen.getByText('Claude Sonnet 4')).toBeVisible()
    await expect.element(screen.getByText('3,000.00 pts / 1M')).toBeVisible()
    await expect.element(screen.getByText('15,000.00 pts / 1M')).toBeVisible()

    await userEvent.click(screen.getByRole('link', { name: /详情与 SDK/ }))
    await expect.element(screen.getByText('费用估算器')).toBeVisible()
    await expect.element(screen.getByText('600 pts')).toBeVisible()
  })

  it('creates an API key with spend limit and shows one-time secret dialog', async () => {
    seedWorkspace('USD')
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
    clientServer.on(`GET /orgs/${orgId}/api-keys`, () => ({
      body: { items: [] },
    }))
    clientServer.on(`POST /orgs/${orgId}/api-keys`, () => ({
      status: 201,
      body: {
        api_key: {
          id: '50000000-0000-4000-8000-000000000001',
          organization_id: orgId,
          created_by_user_id: testSession.user.id,
          name: 'Backend Key',
          key_prefix: 'sk_live_abc123',
          allowed_models: null,
          rpm_limit: 120,
          tpm_limit: 500000,
          max_concurrency: 10,
          spend_limit_atoms: '25500000000',
          spend_limit_window: 'MONTHLY',
          enabled: true,
          expires_at: null,
          last_used_at: null,
          created_at: '2026-12-01T00:00:00.000Z',
        },
        secret_key: 'sk_live_abc123_secret_once_value',
      },
    }))

    const { screen } = await renderApp('/keys')
    await userEvent.click(screen.getByRole('button', { name: '创建 API Key' }))
    await userEvent.fill(screen.getByLabelText('密钥名称'), 'Backend Key')
    await userEvent.fill(
      screen.getByLabelText('消费上限（USD，留空不限）'),
      '25.5'
    )
    await userEvent.fill(screen.getByLabelText('RPM 限制（留空不限）'), '120')
    await userEvent.fill(
      screen.getByLabelText('TPM 限制（留空不限）'),
      '500000'
    )
    await userEvent.fill(
      screen.getByLabelText('最大并发数（留空继承组织）'),
      '10'
    )
    await userEvent.click(screen.getByRole('button', { name: '创建密钥' }))

    await expect
      .element(screen.getByText('sk_live_abc123_secret_once_value'))
      .toBeVisible()
    expect(
      clientServer.requestsTo(`POST /orgs/${orgId}/api-keys`)[0]?.body
    ).toMatchObject({
      name: 'Backend Key',
      rpm_limit: 120,
      tpm_limit: 500000,
      max_concurrency: 10,
      spend_limit_atoms: '25500000000',
      spend_limit_window: 'MONTHLY',
    })
  })

  it('invokes v6 playground proxy with credentials: include and api_key', async () => {
    await setViewport(1280, 900)
    seedWorkspace('USD')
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
    clientServer.on(`GET /orgs/${orgId}/api-keys`, () => ({
      body: {
        items: [
          {
            id: '50000000-0000-4000-8000-000000000001',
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
            expires_at: null,
            last_used_at: null,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))

    const proxyPath = `/api/v1/orgs/${orgId}/playground/proxy`
    const calls: { credentials?: RequestCredentials; body: unknown }[] = []
    const nativeFetch = globalThis.fetch
    const stub = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        if (input !== proxyPath) return nativeFetch(input, init)
        calls.push({
          credentials: init?.credentials,
          body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
        })
        return Response.json(
          {
            choices: [
              {
                message: { role: 'assistant', content: 'Hello from v6 proxy' },
              },
            ],
          },
          { headers: { 'x-playground-latency-ms': '42' } }
        )
      })

    try {
      const { screen } = await renderApp('/playground')
      await userEvent.fill(
        screen.getByLabelText('组织 API Key（必填）'),
        'sk_live_test_key_123'
      )
      await userEvent.click(screen.getByLabelText('流式输出（SSE）'))
      await userEvent.click(screen.getByRole('button', { name: '发送请求' }))

      await expect
        .element(screen.getByText('Hello from v6 proxy'))
        .toBeVisible()
      expect(calls).toHaveLength(1)
      expect(calls[0]?.credentials).toBe('include')
      expect(calls[0]?.body).toMatchObject({
        protocol: 'chat',
        model: 'gpt-4o',
        stream: false,
        api_key: 'sk_live_test_key_123',
      })
    } finally {
      stub.mockRestore()
    }
  })

  it('creates an organization with locked POINTS currency and invites a member', async () => {
    seedWorkspace('USD')
    clientServer.on(`GET /orgs/${orgId}`, () => ({
      body: {
        organization: {
          id: orgId,
          name: 'Alice Personal',
          slug: 'personal-alice',
          kind: 'PERSONAL',
          settlement_currency: 'USD',
          referral_code: 'REF-ALICE',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
        },
        role: 'OWNER',
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/members`, () => ({
      body: {
        items: [
          {
            organization_id: orgId,
            user_id: testSession.user.id,
            role: 'OWNER',
            email: testSession.user.email,
            name: testSession.user.name,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/invitations`, () => ({
      body: { items: [] },
    }))
    clientServer.on('POST /orgs', () => ({
      status: 201,
      body: {
        organization: {
          id: '20000000-0000-4000-8000-000000000002',
          name: 'Team Points',
          slug: 'team-points',
          kind: 'TEAM',
          settlement_currency: 'POINTS',
          referral_code: 'REF-TEAM',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          disabled: false,
          created_at: '2026-12-20T00:00:00.000Z',
        },
      },
    }))
    clientServer.on(`POST /orgs/${orgId}/invitations`, () => ({
      status: 201,
      body: {
        invitation: {
          id: '90000000-0000-4000-8000-000000000001',
          organization_id: orgId,
          invited_by_user_id: testSession.user.id,
          email: 'teammate@example.test',
          role: 'ADMIN',
          expires_at: '2026-12-27T00:00:00.000Z',
          accepted_at: null,
          created_at: '2026-12-20T00:00:00.000Z',
        },
        token: 'invite_secret_token_1234567890',
      },
    }))

    const { screen } = await renderApp('/organization')
    await expect.element(screen.getByText('创建后不可修改')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '邀请成员' }))
    await userEvent.fill(
      screen.getByLabelText('受邀邮箱'),
      'teammate@example.test'
    )
    await userEvent.click(screen.getByRole('button', { name: '生成邀请' }))
    await expect
      .element(screen.getByText(/\/join\?token=invite_secret_token_1234567890/))
      .toBeVisible()

    const main = screen.getByRole('main')
    await userEvent.click(main.getByRole('button', { name: '新建组织' }))
    const dialog = screen.getByRole('dialog', { name: '创建新组织' })
    await userEvent.fill(dialog.getByLabelText('组织名称'), 'Team Points')
    await userEvent.click(
      dialog.getByRole('combobox', { name: '结算币种（创建后锁定）' })
    )
    await userEvent.click(
      screen.getByRole('option', { name: 'POINTS（积分 · 6 位小数）' })
    )
    await userEvent.click(dialog.getByRole('button', { name: '创建组织' }))

    await vi.waitFor(() =>
      expect(clientServer.requestsTo('POST /orgs')).toHaveLength(1)
    )
    expect(clientServer.requestsTo('POST /orgs')[0]?.body).toEqual({
      name: 'Team Points',
      settlement_currency: 'POINTS',
    })
  })

  it('loads usage rollups, keyset-paginated usage charges, and exports usage CSV', async () => {
    seedWorkspace('USD')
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
    clientServer.on(`GET /orgs/${orgId}/api-keys`, () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /orgs/${orgId}/usage/summary`, () => ({
      body: {
        from: '2026-11-21',
        to: '2026-12-21',
        items: [
          {
            day: '2026-12-20',
            organization_id: orgId,
            api_key_id: '50000000-0000-4000-8000-000000000001',
            model_id: modelId,
            channel_id: '60000000-0000-4000-8000-000000000001',
            customer_currency: 'USD',
            request_count: '12',
            error_count: '1',
            input_tokens: '12000',
            output_tokens: '3000',
            cache_read_tokens: '0',
            reasoning_tokens: '0',
            customer_cost_atoms: '3500000000',
            refunded_atoms: '500000000',
            supplier_cost_usd_atoms: '2000000000',
          },
        ],
        totals: {
          request_count: '12',
          error_count: '1',
          input_tokens: '12000',
          output_tokens: '3000',
          customer_cost_atoms: '3500000000',
          refunded_atoms: '500000000',
          net_cost_atoms: '3000000000',
        },
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/usage`, ({ params }) => ({
      body: params.before_id
        ? {
            items: [
              {
                id: '91000000-0000-4000-8000-000000000002',
                request_id: '92000000-0000-4000-8000-000000000002',
                created_at: '2026-12-19T08:00:00.000Z',
                organization_id: orgId,
                api_key_id: null,
                model_id: modelId,
                channel_id: null,
                channel_key_id: null,
                operation: 'chat',
                status: 'SETTLED',
                input_tokens: '200',
                output_tokens: '50',
                cache_read_tokens: '0',
                cache_write_5m_tokens: '0',
                cache_write_1h_tokens: '0',
                reasoning_tokens: '0',
                media_units: '0',
                customer_currency: 'USD',
                customer_cost_atoms: '100000000',
                sub_deducted_atoms: '0',
                grant_deducted_atoms: '0',
                cash_deducted_atoms: '100000000',
                refunded_atoms: '0',
                supplier_cost_usd_atoms: '50000000',
                fx_rate_snapshot: null,
                latency_ms: 210,
                ttft_ms: 80,
                error_code: null,
              },
            ],
            next_cursor: null,
          }
        : {
            items: [
              {
                id: '91000000-0000-4000-8000-000000000001',
                request_id: '92000000-0000-4000-8000-000000000001',
                created_at: '2026-12-20T10:00:00.000Z',
                organization_id: orgId,
                api_key_id: null,
                model_id: modelId,
                channel_id: null,
                channel_key_id: null,
                operation: 'chat',
                status: 'SETTLED',
                input_tokens: '1000',
                output_tokens: '250',
                cache_read_tokens: '0',
                cache_write_5m_tokens: '0',
                cache_write_1h_tokens: '0',
                reasoning_tokens: '0',
                media_units: '0',
                customer_currency: 'USD',
                customer_cost_atoms: '500000000',
                sub_deducted_atoms: '500000000',
                grant_deducted_atoms: '0',
                cash_deducted_atoms: '0',
                refunded_atoms: '0',
                supplier_cost_usd_atoms: '250000000',
                fx_rate_snapshot: null,
                latency_ms: 340,
                ttft_ms: 95,
                error_code: null,
              },
            ],
            next_cursor: {
              before_created_at: '2026-12-20T10:00:00.000Z',
              before_id: '91000000-0000-4000-8000-000000000001',
            },
          },
    }))
    clientServer.on(`GET /orgs/${orgId}/usage/export.csv`, () => ({
      body: 'id,request_id\r\n1,2\r\n',
    }))

    const { screen } = await renderApp('/usage')
    await expect.element(screen.getByText('$3.00').first()).toBeVisible()
    await expect
      .element(screen.getByText('92000000-0000-4000-8000-000000000001'))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '加载更多记录' }))
    await expect
      .element(screen.getByText('92000000-0000-4000-8000-000000000002'))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '导出用量 CSV' }))
    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`GET /orgs/${orgId}/usage/export.csv`)
      ).toHaveLength(1)
    )
    expect(
      clientServer.requestsTo(`GET /orgs/${orgId}/usage/export.csv`)[0]
        ?.withCredentials
    ).toBe(true)
  })
})

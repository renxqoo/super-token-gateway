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

const orgId = '20000000-0000-4000-8000-000000000901'
const modelId = '30000000-0000-4000-8000-000000000901'

function seedBaseWorkspace() {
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
          name: 'Usage Error Org',
          slug: 'usage-error-org',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: null,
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
  clientServer.on(`GET /orgs/${orgId}`, () => ({
    body: {
      organization: {
        id: orgId,
        name: 'Usage Error Org',
        slug: 'usage-error-org',
        kind: 'TEAM',
        settlement_currency: 'USD',
        referral_code: null,
        referred_by_org_id: null,
        min_balance_atoms: '0',
        max_concurrency: 20,
        disabled: false,
        created_at: '2026-12-01T00:00:00.000Z',
      },
      role: 'OWNER',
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
      from: '2026-11-24',
      to: '2026-12-24',
      items: [],
      totals: {
        request_count: '1',
        error_count: '0',
        input_tokens: '100',
        output_tokens: '50',
        customer_cost_atoms: '10000000',
        refunded_atoms: '0',
        net_cost_atoms: '10000000',
      },
    },
  }))
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
})

describe('UsagePage and OrgAuditPanel infinite query error and CSV regressions', () => {
  it('symptom: infinite query failure falsely shows empty state instead of ErrorAlert with retry', async () => {
    seedBaseWorkspace()
    let shouldFail = true
    clientServer.on(`GET /orgs/${orgId}/usage`, () => {
      if (shouldFail) {
        return {
          status: 500,
          body: {
            error: {
              code: 'usage_query_failed',
              message: 'Usage charges unavailable',
            },
          },
        }
      }
      return {
        body: {
          items: [
            {
              id: '91000000-0000-4000-8000-000000000901',
              request_id: '92000000-0000-4000-8000-000000000901',
              created_at: '2026-12-20T10:00:00.000Z',
              organization_id: orgId,
              api_key_id: null,
              model_id: modelId,
              operation: 'chat',
              status: 'SETTLED',
              input_tokens: '100',
              output_tokens: '50',
              cache_read_tokens: '0',
              cache_write_5m_tokens: '0',
              cache_write_1h_tokens: '0',
              reasoning_tokens: '0',
              media_units: '0',
              customer_currency: 'USD',
              customer_cost_atoms: '10000000',
              sub_deducted_atoms: '0',
              grant_deducted_atoms: '0',
              cash_deducted_atoms: '10000000',
              refunded_atoms: '0',
              fx_rate_snapshot: null,
              latency_ms: 100,
              ttft_ms: 20,
              error_code: null,
            },
          ],
          next_cursor: null,
        },
      }
    })

    const { screen } = await renderApp('/usage')
    await expect.element(screen.getByText('usage_query_failed')).toBeVisible()
    expect(
      screen.getByText('当前筛选条件下暂无推理调用记录。').query()
    ).toBeNull()

    shouldFail = false
    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    await expect
      .element(screen.getByText('92000000-0000-4000-8000-000000000901'))
      .toBeVisible()
  })

  it('symptom: CSV export resets chargesQuery pagination and drifts from summary UTC midnight window', async () => {
    seedBaseWorkspace()
    clientServer.on(`GET /orgs/${orgId}/usage`, ({ params }) => {
      if (params.before_id) {
        return {
          body: {
            items: [
              {
                id: '91000000-0000-4000-8000-000000000903',
                request_id: '92000000-0000-4000-8000-000000000903',
                created_at: '2026-12-19T10:00:00.000Z',
                organization_id: orgId,
                api_key_id: null,
                model_id: modelId,
                operation: 'chat',
                status: 'SETTLED',
                input_tokens: '200',
                output_tokens: '80',
                cache_read_tokens: '0',
                cache_write_5m_tokens: '0',
                cache_write_1h_tokens: '0',
                reasoning_tokens: '0',
                media_units: '0',
                customer_currency: 'USD',
                customer_cost_atoms: '20000000',
                sub_deducted_atoms: '0',
                grant_deducted_atoms: '0',
                cash_deducted_atoms: '20000000',
                refunded_atoms: '0',
                fx_rate_snapshot: null,
                latency_ms: 120,
                ttft_ms: 25,
                error_code: null,
              },
            ],
            next_cursor: null,
          },
        }
      }
      return {
        body: {
          items: [
            {
              id: '91000000-0000-4000-8000-000000000902',
              request_id: '92000000-0000-4000-8000-000000000902',
              created_at: '2026-12-20T10:00:00.000Z',
              organization_id: orgId,
              api_key_id: null,
              model_id: modelId,
              operation: 'chat',
              status: 'SETTLED',
              input_tokens: '100',
              output_tokens: '50',
              cache_read_tokens: '0',
              cache_write_5m_tokens: '0',
              cache_write_1h_tokens: '0',
              reasoning_tokens: '0',
              media_units: '0',
              customer_currency: 'USD',
              customer_cost_atoms: '10000000',
              sub_deducted_atoms: '0',
              grant_deducted_atoms: '0',
              cash_deducted_atoms: '10000000',
              refunded_atoms: '0',
              fx_rate_snapshot: null,
              latency_ms: 100,
              ttft_ms: 20,
              error_code: null,
            },
          ],
          next_cursor: {
            before_created_at: '2026-12-20T10:00:00.000Z',
            before_id: '91000000-0000-4000-8000-000000000902',
          },
        },
      }
    })
    clientServer.on(`GET /orgs/${orgId}/usage/export.csv`, () => ({
      body: 'request_id,status\r\n92000000-0000-4000-8000-000000000902,SETTLED\r\n',
    }))

    const { screen } = await renderApp('/usage')
    await expect
      .element(screen.getByText('92000000-0000-4000-8000-000000000902'))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '加载更多记录' }))
    await expect
      .element(screen.getByText('92000000-0000-4000-8000-000000000903'))
      .toBeVisible()

    const chargesCallsBeforeExport = clientServer.requestsTo(
      `GET /orgs/${orgId}/usage`
    ).length
    const summaryFrom = clientServer.requestsTo(
      `GET /orgs/${orgId}/usage/summary`
    )[0]?.params.from as string
    const chargesFrom = clientServer.requestsTo(`GET /orgs/${orgId}/usage`)[0]
      ?.params.from as string
    expect(chargesFrom).toBe(`${summaryFrom}T00:00:00.000Z`)

    await userEvent.click(screen.getByRole('button', { name: '导出用量 CSV' }))
    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`GET /orgs/${orgId}/usage/export.csv`)
      ).toHaveLength(1)
    )
    expect(clientServer.requestsTo(`GET /orgs/${orgId}/usage`).length).toBe(
      chargesCallsBeforeExport
    )
    await expect
      .element(screen.getByText('92000000-0000-4000-8000-000000000903'))
      .toBeVisible()
  })

  it('symptom: OrgAuditPanel infinite query error displays empty state instead of ErrorAlert', async () => {
    seedBaseWorkspace()
    clientServer.on(`GET /orgs/${orgId}/members`, () => ({
      body: { items: [] },
    }))
    clientServer.on('GET /invitations/pending', () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /orgs/${orgId}/audit-logs`, () => ({
      status: 500,
      body: {
        error: {
          code: 'audit_logs_unavailable',
          message: 'Audit query failed',
        },
      },
    }))

    const { screen } = await renderApp('/organization')
    await userEvent.click(screen.getByRole('tab', { name: '组织审计日志' }))
    await expect
      .element(screen.getByText('audit_logs_unavailable'))
      .toBeVisible()
    expect(
      screen.getByText('当前条件下暂无组织审计日志记录。').query()
    ).toBeNull()
  })
})

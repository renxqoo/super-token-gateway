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

const orgId = '20000000-0000-4000-8000-000000000301'
const txId = '70000000-0000-4000-8000-000000000301'
const modelId = '30000000-0000-4000-8000-000000000301'

function seedOrg() {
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
          name: 'Billing Recon Org',
          slug: 'billing-recon',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: 'REF-RECON',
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
      balance_version: '5',
      updated_at: '2026-12-20T00:00:00.000Z',
      grants: [],
    },
  }))
  clientServer.on('GET /models', () => ({
    body: {
      items: [
        {
          id: modelId,
          public_id: 'gpt-4o-mini',
          display_name: 'GPT-4o mini',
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
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
})

describe('field trial billing batch drill-down and gateway rejection visibility', () => {
  it('symptom: USAGE_BATCH transaction hides batch count and lacks charge drill-down reconciliation', async () => {
    seedOrg()
    const batchTx = {
      id: txId,
      organization_id: orgId,
      idempotency_key: 'ub:29999999:org',
      kind: 'USAGE_BATCH',
      currency: 'USD',
      sub_delta_atoms: '0',
      grant_delta_atoms: '0',
      cash_delta_atoms: '-450000000',
      grant_breakdown: [],
      subscription_id: null,
      reference_type: 'usage_charge',
      reference_id: '92000000-0000-4000-8000-000000000011',
      batch_count: 3,
      batch_request_ids: [
        '92000000-0000-4000-8000-000000000011',
        '92000000-0000-4000-8000-000000000012',
        '92000000-0000-4000-8000-000000000013',
      ],
      balance_version: '12',
      created_at: '2026-12-20T10:00:00.000Z',
    }
    clientServer.on(`GET /orgs/${orgId}/transactions`, () => ({
      body: { items: [batchTx], next_cursor: null },
    }))
    clientServer.on(`GET /orgs/${orgId}/transactions/${txId}/charges`, () => ({
      body: {
        transaction: batchTx,
        items: [
          {
            id: '91000000-0000-4000-8000-000000000011',
            request_id: '92000000-0000-4000-8000-000000000011',
            created_at: '2026-12-20T10:00:01.000Z',
            organization_id: orgId,
            api_key_id: null,
            model_id: modelId,
            model_public_id: 'gpt-4o-mini',
            operation: 'chat',
            status: 'SETTLED',
            input_tokens: '1000',
            output_tokens: '200',
            cache_read_tokens: '0',
            cache_write_5m_tokens: '0',
            cache_write_1h_tokens: '0',
            reasoning_tokens: '0',
            media_units: '0',
            customer_currency: 'USD',
            customer_cost_atoms: '150000000',
            sub_deducted_atoms: '0',
            grant_deducted_atoms: '0',
            cash_deducted_atoms: '150000000',
            refunded_atoms: '0',
            fx_rate_snapshot: null,
            latency_ms: 120,
            ttft_ms: 40,
            error_code: null,
          },
          {
            id: '91000000-0000-4000-8000-000000000012',
            request_id: '92000000-0000-4000-8000-000000000012',
            created_at: '2026-12-20T10:00:10.000Z',
            organization_id: orgId,
            api_key_id: null,
            model_id: modelId,
            model_public_id: 'claude-sonnet-4',
            operation: 'chat',
            status: 'SETTLED',
            input_tokens: '2000',
            output_tokens: '400',
            cache_read_tokens: '0',
            cache_write_5m_tokens: '0',
            cache_write_1h_tokens: '0',
            reasoning_tokens: '0',
            media_units: '0',
            customer_currency: 'USD',
            customer_cost_atoms: '200000000',
            sub_deducted_atoms: '0',
            grant_deducted_atoms: '0',
            cash_deducted_atoms: '200000000',
            refunded_atoms: '0',
            fx_rate_snapshot: null,
            latency_ms: 180,
            ttft_ms: 60,
            error_code: null,
          },
          {
            id: '91000000-0000-4000-8000-000000000013',
            request_id: '92000000-0000-4000-8000-000000000013',
            created_at: '2026-12-20T10:00:20.000Z',
            organization_id: orgId,
            api_key_id: null,
            model_id: modelId,
            model_public_id: 'deepseek-chat',
            operation: 'chat',
            status: 'SETTLED',
            input_tokens: '500',
            output_tokens: '100',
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
            fx_rate_snapshot: null,
            latency_ms: 90,
            ttft_ms: 30,
            error_code: null,
          },
        ],
      },
    }))

    const { screen } = await renderApp('/billing?tab=transactions')
    await expect
      .element(screen.getByTestId(`tx-batch-badge-${txId}`))
      .toHaveTextContent('批次合并 3 笔')
    expect(
      screen.getByText('92000000-0000-4000-8000-000000000011').query()
    ).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: '查看明细' }))
    const dialog = screen.getByRole('dialog', { name: '推理扣费批次明细' })
    await expect.element(dialog).toBeVisible()
    await expect
      .element(dialog.getByText('92000000-0000-4000-8000-000000000011'))
      .toBeVisible()
    await expect
      .element(dialog.getByText('92000000-0000-4000-8000-000000000012'))
      .toBeVisible()
    await expect
      .element(dialog.getByText('92000000-0000-4000-8000-000000000013'))
      .toBeVisible()
    await expect.element(dialog.getByText('claude-sonnet-4')).toBeVisible()
    await expect.element(dialog.getByText('账实完全一致')).toBeVisible()
    await expect
      .element(dialog.getByRole('link', { name: '前往用量与明细' }))
      .toHaveAttribute('href', '/usage')
    expect(
      clientServer.requestsTo(`GET /orgs/${orgId}/transactions/${txId}/charges`)
    ).toHaveLength(1)
  })

  it('symptom: gateway-rejected requests appear as 0 errors on /usage and / overview', async () => {
    seedOrg()
    clientServer.on(`GET /orgs/${orgId}/usage/summary`, () => ({
      body: {
        from: '2026-11-24',
        to: '2026-12-24',
        items: [],
        totals: {
          request_count: '2',
          error_count: '0',
          gateway_rejected_count: '4',
          total_error_count: '4',
          input_tokens: '100',
          output_tokens: '50',
          customer_cost_atoms: '10000000',
          refunded_atoms: '0',
          net_cost_atoms: '10000000',
        },
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/usage`, () => ({
      body: { items: [], next_cursor: null },
    }))

    const { screen: usageScreen } = await renderApp('/usage')
    const usageRejectLink = usageScreen.getByRole('link', {
      name: '网关拦截 4 次',
    })
    await expect.element(usageRejectLink).toBeVisible()
    await expect.element(usageRejectLink).toHaveAttribute('href', '/logs')
    await expect.element(usageScreen.getByText('合计异常 4 次')).toBeVisible()
    await usageScreen.unmount()

    const { screen: overviewScreen } = await renderApp('/')
    const overviewRejectLink = overviewScreen.getByRole('link', {
      name: '网关拦截 4 次',
    })
    await expect.element(overviewRejectLink).toBeVisible()
    await expect.element(overviewRejectLink).toHaveAttribute('href', '/logs')
  })
})

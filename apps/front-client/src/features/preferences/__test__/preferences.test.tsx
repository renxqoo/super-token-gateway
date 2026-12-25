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

const orgId = '20000000-0000-4000-8000-000000000022'

function seedWorkspace(role: 'OWNER' | 'ADMIN' | 'MEMBER') {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(orgId)
  clientServer.on('GET /currencies', () => ({ body: { items: [] } }))
  clientServer.on('GET /orgs', () => ({
    body: {
      items: [
        {
          id: orgId,
          name: 'Routing Org',
          slug: 'routing-org',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: 'REF-ROUTE',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
          member_role: role,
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
  clientServer.on('GET /models', () => ({
    body: {
      items: [
        {
          id: '30000000-0000-4000-8000-000000000022',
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
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
})

describe('routing preferences page', () => {
  it('loads and updates routing preferences for org admin while preserving playground_presets', async () => {
    seedWorkspace('ADMIN')
    let savedPrefs = {
      organization_id: orgId,
      default_provider_sort: 'default',
      allowed_providers: [] as string[],
      ignored_providers: [] as string[],
      fallback_models: [] as string[],
      zdr_only: false,
      playground_presets: { temperature: 0.2 },
      updated_at: '2026-12-01T00:00:00.000Z',
    }
    clientServer.on(`GET /orgs/${orgId}/preferences`, () => ({
      body: { preferences: savedPrefs },
    }))
    clientServer.on(`PUT /orgs/${orgId}/preferences`, ({ body }) => {
      savedPrefs = {
        ...savedPrefs,
        ...(body as Partial<typeof savedPrefs>),
        updated_at: '2026-12-22T01:00:00.000Z',
      }
      return { body: { preferences: savedPrefs } }
    })

    const { screen } = await renderApp('/preferences')
    await expect.element(screen.getByText('组织级默认路由规则')).toBeVisible()

    await userEvent.click(
      screen.getByRole('combobox', { name: '默认路由策略' })
    )
    await userEvent.click(
      screen.getByRole('option', { name: '最低延迟优先（latency）' })
    )
    await userEvent.click(screen.getByLabelText('仅使用零数据保留（ZDR）上游'))
    await userEvent.fill(
      screen.getByLabelText('允许的上游列表（白名单，逗号分隔）'),
      'openai, anthropic'
    )
    await userEvent.fill(
      screen.getByLabelText('屏蔽的上游列表（黑名单，逗号分隔）'),
      'legacy-proxy'
    )
    await userEvent.click(screen.getByRole('button', { name: '保存路由偏好' }))

    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`PUT /orgs/${orgId}/preferences`)
      ).toHaveLength(1)
    )
    expect(
      clientServer.requestsTo(`PUT /orgs/${orgId}/preferences`)[0]?.body
    ).toEqual({
      default_provider_sort: 'latency',
      zdr_only: true,
      allowed_providers: ['openai', 'anthropic'],
      ignored_providers: ['legacy-proxy'],
      fallback_models: [],
      playground_presets: { temperature: 0.2 },
    })
  })

  it('shows read-only guard for MEMBER role', async () => {
    seedWorkspace('MEMBER')
    clientServer.on(`GET /orgs/${orgId}/preferences`, () => ({
      body: {
        preferences: {
          organization_id: orgId,
          default_provider_sort: 'price',
          allowed_providers: ['openai'],
          ignored_providers: [],
          fallback_models: ['gpt-4o-mini'],
          zdr_only: true,
          playground_presets: {},
          updated_at: '2026-12-01T00:00:00.000Z',
        },
      },
    }))

    const { screen } = await renderApp('/preferences')
    await expect
      .element(screen.getByTestId('preferences-readonly-alert'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '保存路由偏好' }))
      .not.toBeInTheDocument()
  })
})

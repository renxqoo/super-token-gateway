import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type AuthSessionRecord } from '@/api/auth'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000055'
const otherSessionId = '40000000-0000-4000-8000-000000000099'

function seedWorkspace() {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(orgId)
  clientServer.on('GET /currencies', () => ({ body: { items: [] } }))
  clientServer.on('GET /orgs', () => ({
    body: {
      items: [
        {
          id: orgId,
          name: 'Account Org',
          slug: 'account-org',
          kind: 'PERSONAL',
          settlement_currency: 'USD',
          referral_code: 'REF-ACC',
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
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
})

describe('account security and updated docs', () => {
  it('updates profile & password and kicks another active session', async () => {
    seedWorkspace()
    let userName = testSession.user.name
    let sessions: AuthSessionRecord[] = [
      {
        id: testSession.session.id,
        audience: 'client',
        ip: '198.51.100.1',
        user_agent: 'Chrome/131 MacOS',
        current: true,
        created_at: '2026-12-20T00:00:00.000Z',
        expires_at: '2027-01-01T00:00:00.000Z',
      },
      {
        id: otherSessionId,
        audience: 'client',
        ip: '203.0.113.42',
        user_agent: 'Firefox/133 Linux',
        current: false,
        created_at: '2026-12-19T00:00:00.000Z',
        expires_at: '2026-12-29T00:00:00.000Z',
      },
    ]

    clientServer.on('GET /auth/me', () => ({
      body: {
        user: { ...testSession.user, name: userName },
        session: testSession.session,
        oauth_accounts: [],
      },
    }))
    clientServer.on('PATCH /auth/me', ({ body }) => {
      const payload = body as {
        name?: string
        new_password?: string
        revoke_other_sessions?: boolean
      }
      if (payload.name) userName = payload.name
      return {
        body: {
          user: { ...testSession.user, name: userName },
          session: testSession.session,
          password_updated: Boolean(payload.new_password),
          revoked_other_sessions: 0,
        },
      }
    })
    clientServer.on('GET /auth/sessions', () => ({
      body: { items: [...sessions] },
    }))
    clientServer.on(`DELETE /auth/sessions/${otherSessionId}`, () => {
      sessions = sessions.filter((item) => item.id !== otherSessionId)
      return { body: { revoked: true, session_id: otherSessionId } }
    })

    const { screen } = await renderApp('/account')
    await expect
      .element(screen.getByText('当前会话', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('203.0.113.42')).toBeVisible()

    const nameInput = screen.getByLabelText('显示名称')
    await userEvent.clear(nameInput)
    await userEvent.fill(nameInput, 'Alice Updated')
    await userEvent.fill(screen.getByLabelText('当前密码'), 'old-secret-123')
    await userEvent.fill(
      screen.getByLabelText('新密码（留空表示不修改）'),
      'new-strong-password-456'
    )
    await userEvent.click(
      screen.getByLabelText('保存后踢出其他设备上的活跃会话')
    )
    await userEvent.click(
      screen.getByRole('button', { name: '保存资料与密码' })
    )

    await vi.waitFor(() =>
      expect(clientServer.requestsTo('PATCH /auth/me')).toHaveLength(1)
    )
    expect(clientServer.requestsTo('PATCH /auth/me')[0]?.body).toEqual({
      name: 'Alice Updated',
      current_password: 'old-secret-123',
      new_password: 'new-strong-password-456',
      revoke_other_sessions: true,
    })

    await userEvent.click(screen.getByRole('button', { name: '踢出' }))
    const confirm = screen.getByRole('alertdialog')
    await userEvent.click(confirm.getByRole('button', { name: '确认踢出' }))

    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`DELETE /auth/sessions/${otherSessionId}`)
      ).toHaveLength(1)
    )
    await expect
      .element(screen.getByText('203.0.113.42'))
      .not.toBeInTheDocument()
  })

  it('documents metadata and async video polling endpoints on /docs with dynamic model switcher and personal copy', async () => {
    seedWorkspace()
    clientServer.on('GET /models', () => ({
      body: {
        items: [
          {
            id: '30000000-0000-4000-8000-000000000001',
            public_id: 'unpriced-draft',
            display_name: 'Unpriced Draft',
            provider_family: 'openai',
            capabilities: ['text'],
            context_window: 32000,
            max_output_tokens: 4096,
            enabled: true,
            created_at: '2026-12-01T00:00:00.000Z',
            available_routes: 1,
            pricing: null,
          },
          {
            id: '30000000-0000-4000-8000-000000000002',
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
              display_currency: 'USD',
              customer_rates: {
                currency: 'USD',
                source_currency: 'USD',
                fx_applied: false,
                operation: 'chat',
                basis: 'PROVIDER_USAGE',
                input: '3',
                output: '15',
              },
              rate_cards: [
                {
                  id: 'rc-1',
                  operation: 'chat',
                  currency: 'USD',
                  basis: 'PROVIDER_USAGE',
                  rates: {
                    input_tokens: { numerator: '3000', denominator: '1' },
                  },
                  ceilings: {},
                  pricing_spec: {},
                  version: 1,
                  effective_from: '2026-12-01T00:00:00.000Z',
                },
              ],
              time_window_modifiers: [],
            },
          },
        ],
      },
    }))
    const { screen } = await renderApp('/docs')
    await expect
      .element(screen.getByText(/使用个人 API Key 调用统一多协议推理网关/))
      .toBeVisible()
    await expect
      .element(screen.getByText(/model: "claude-sonnet-4"/))
      .toBeVisible()
    await userEvent.click(
      screen.getByRole('combobox', { name: '选择示例模型' })
    )
    await userEvent.click(
      screen.getByRole('option', { name: 'Unpriced Draft (unpriced-draft)' })
    )
    await expect
      .element(screen.getByText(/model: "unpriced-draft"/))
      .toBeVisible()
    await expect
      .element(screen.getByText('元数据查询与异步任务接口'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('tab', { name: 'GET /v1/key' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('tab', { name: 'GET /v1/credits' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('tab', { name: 'GET /v1/generation' }))
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('tab', { name: 'GET /v1/models/:id/endpoints' })
      )
      .toBeVisible()
    await expect
      .element(screen.getByRole('tab', { name: '/v1/videos 异步轮询' }))
      .toBeVisible()
  })

  it('disables unlinking the sole OAuth login when user has no password and unlinks when password exists', async () => {
    seedWorkspace()
    const oauthId = '99999999-9999-4999-8999-999999999901'
    let hasPassword = false
    let accounts = [
      {
        id: oauthId,
        provider: 'github',
        email: 'alice@example.test',
        created_at: '2026-12-01T00:00:00.000Z',
      },
    ]
    clientServer.on('GET /auth/me', () => ({
      body: {
        user: testSession.user,
        session: testSession.session,
        has_password: hasPassword,
        oauth_accounts: accounts,
      },
    }))
    clientServer.on('GET /auth/sessions', () => ({ body: { items: [] } }))
    clientServer.on(`DELETE /auth/oauth/${oauthId}`, () => {
      accounts = []
      return { body: { unlinked: true, id: oauthId } }
    })

    const { screen: lockedScreen } = await renderApp('/account')
    await expect
      .element(lockedScreen.getByRole('button', { name: '解绑' }))
      .toBeDisabled()
    await lockedScreen.unmount()

    hasPassword = true
    const { screen } = await renderApp('/account')
    await userEvent.click(screen.getByRole('button', { name: '解绑' }))
    const dialog = screen.getByRole('alertdialog')
    await userEvent.click(dialog.getByRole('button', { name: '确认解绑' }))
    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`DELETE /auth/oauth/${oauthId}`)
      ).toHaveLength(1)
    )
  })
})

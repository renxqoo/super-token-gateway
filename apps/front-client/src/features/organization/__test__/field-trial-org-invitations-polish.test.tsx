import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { useCurrencyStore } from '@/stores/currency-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const teamOrgId = '20000000-0000-4000-8000-000000000331'
const personalOrgId = '20000000-0000-4000-8000-000000000332'
const joinedOrgId = '20000000-0000-4000-8000-000000000333'
const pendingInviteId = '90000000-0000-4000-8000-000000000331'
const member2Id = '10000000-0000-4000-8000-000000000332'

function seedCurrencies() {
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
}

function relativeLuminance(rgb: [number, number, number]): number {
  const linear = rgb.map((channel) => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
}

function parseRgb(color: string): [number, number, number] {
  const match = /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.exec(color)
  if (!match) return [0, 0, 0]
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseRgb(fg))
  const l2 = relativeLuminance(parseRgb(bg))
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  useCurrencyStore.getState().reset()
  document.documentElement.classList.remove('dark', 'light')
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.brand
})

describe('field trial org policy, invitations UX, overspent allocations, personal copy, OAuth, and dark contrast', () => {
  it('symptom: TEAM org security tab lacks allow_member_key_creation toggle and overspent allocation truncates at 100%', async () => {
    useAuthStore.getState().setSession(testSession)
    useWorkspaceStore.getState().setOrg(teamOrgId)
    seedCurrencies()

    let allowMemberKeyCreation = true
    clientServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: teamOrgId,
            name: 'Ops Team',
            slug: 'ops-team',
            kind: 'TEAM',
            settlement_currency: 'USD',
            referral_code: 'REF-OPS',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 50,
            allow_member_key_creation: allowMemberKeyCreation,
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
            member_role: 'OWNER',
          },
        ],
      },
    }))
    clientServer.on(`GET /orgs/${teamOrgId}`, () => ({
      body: {
        organization: {
          id: teamOrgId,
          name: 'Ops Team',
          slug: 'ops-team',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: 'REF-OPS',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 50,
          allowed_ip_cidrs: [],
          enforce_ip_allowlist_on_console: false,
          allow_member_key_creation: allowMemberKeyCreation,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
        },
        role: 'OWNER',
        request_ip: '203.0.113.5',
      },
    }))
    clientServer.on(`PATCH /orgs/${teamOrgId}`, ({ body }) => {
      const patch = body as { allow_member_key_creation?: boolean }
      if (patch.allow_member_key_creation !== undefined) {
        allowMemberKeyCreation = patch.allow_member_key_creation
      }
      return {
        body: {
          organization: {
            id: teamOrgId,
            name: 'Ops Team',
            slug: 'ops-team',
            kind: 'TEAM',
            settlement_currency: 'USD',
            referral_code: 'REF-OPS',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 50,
            allow_member_key_creation: allowMemberKeyCreation,
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        },
      }
    })
    clientServer.on(`GET /orgs/${teamOrgId}/wallet`, () => ({
      body: {
        organization_id: teamOrgId,
        currency: 'USD',
        cash_atoms: '100000000000',
        grant_atoms: '0',
        grant_remaining_atoms: '0',
        subscription_atoms: '0',
        subscription_remaining_atoms: '0',
        available_atoms: '100000000000',
        reserved_atoms: '0',
        frozen_debt: false,
        debt_atoms: '0',
        balance_version: '1',
        updated_at: '2026-12-01T00:00:00.000Z',
        grants: [],
      },
    }))
    clientServer.on(`GET /orgs/${teamOrgId}/members`, () => ({
      body: {
        items: [
          {
            organization_id: teamOrgId,
            user_id: testSession.user.id,
            role: 'OWNER',
            email: testSession.user.email,
            name: testSession.user.name,
            created_at: '2026-12-01T00:00:00.000Z',
          },
          {
            organization_id: teamOrgId,
            user_id: member2Id,
            role: 'MEMBER',
            email: 'bob@example.test',
            name: 'Bob Overspent',
            created_at: '2026-12-02T00:00:00.000Z',
          },
        ],
      },
    }))
    clientServer.on(`GET /orgs/${teamOrgId}/rate-limit-overrides`, () => ({
      body: {
        org_limits: {
          max_concurrency: 50,
          rpm_limit: null,
          tpm_limit: null,
          effective_rpm_limit: null,
          effective_tpm_limit: null,
        },
        model_limits: [],
        items: [],
      },
    }))
    clientServer.on(`GET /orgs/${teamOrgId}/allocations`, () => ({
      body: {
        items: [
          {
            id: 'alloc-overspent-1',
            organization_id: teamOrgId,
            user_id: member2Id,
            user_email: 'bob@example.test',
            user_name: 'Bob Overspent',
            currency: 'USD',
            allocated_atoms: '10000000000',
            spent_atoms: '12500000000',
            remaining_atoms: '0',
            overspent_atoms: '2500000000',
            expires_at: null,
            revoked_at: null,
            revoked_by_user_id: null,
            reason: 'Monthly cap',
            allocation_version: '2',
            created_at: '2026-12-02T00:00:00.000Z',
          },
        ],
        budget_summary: {
          currency: 'USD',
          wallet_available_atoms: '100000000000',
          cash_atoms: '100000000000',
          grant_atoms: '0',
          subscription_atoms: '0',
          frozen_debt: false,
          active_allocation_count: 1,
          total_allocated_atoms: '10000000000',
          total_allocation_spent_atoms: '12500000000',
          total_allocation_remaining_atoms: '0',
          total_allocation_overspent_atoms: '2500000000',
          has_overspent_member: true,
          overallocated: false,
        },
      },
    }))
    clientServer.on(`GET /orgs/${teamOrgId}/usage/by-member`, () => ({
      body: {
        from: '2026-11-24T00:00:00.000Z',
        to: '2026-12-24T00:00:00.000Z',
        currency: 'USD',
        totals: {
          request_count: '5',
          error_count: '0',
          gateway_rejected_count: '3',
          input_tokens: '1000',
          output_tokens: '500',
          customer_cost_atoms: '12500000000',
          refunded_atoms: '0',
          net_cost_atoms: '12500000000',
        },
        items: [
          {
            user_id: member2Id,
            user_email: 'bob@example.test',
            user_name: 'Bob Overspent',
            role: 'MEMBER',
            suspended: false,
            joined_at: '2026-12-02T00:00:00.000Z',
            api_key_count: 1,
            request_count: '5',
            error_count: '0',
            gateway_rejected_count: '3',
            input_tokens: '1000',
            output_tokens: '500',
            customer_cost_atoms: '12500000000',
            refunded_atoms: '0',
            net_cost_atoms: '12500000000',
            allocation_id: 'alloc-overspent-1',
            allocated_atoms: '10000000000',
            allocation_spent_atoms: '12500000000',
            allocation_remaining_atoms: '0',
            allocation_overspent_atoms: '2500000000',
            allocation_expires_at: null,
          },
        ],
      },
    }))
    clientServer.on('GET /invitations/pending', () => ({ body: { items: [] } }))

    const { screen } = await renderApp('/organization')
    await userEvent.click(screen.getByRole('tab', { name: '安全与限流配额' }))
    const policySwitch = screen.getByRole('switch', {
      name: '允许普通成员自主创建 API Key',
    })
    await expect.element(policySwitch).toBeChecked()
    await userEvent.click(policySwitch)
    await vi.waitFor(() =>
      expect(clientServer.requestsTo(`PATCH /orgs/${teamOrgId}`)).toHaveLength(
        1
      )
    )
    expect(
      clientServer.requestsTo(`PATCH /orgs/${teamOrgId}`)[0]?.body
    ).toEqual({ allow_member_key_creation: false })

    await userEvent.click(screen.getByRole('tab', { name: '成员配额' }))
    await expect
      .element(screen.getByTestId('allocation-overspent-alloc-overspent-1'))
      .toHaveTextContent('已超支 +$2.50 (125.0%)')

    await userEvent.click(screen.getByRole('tab', { name: '成员用量分摊' }))
    await expect
      .element(screen.getByText('已超支 +$2.50 (125.0%)'))
      .toBeVisible()
    await expect
      .element(screen.getByText('计费错误 0 次 · 网关拦截 3 次'))
      .toBeVisible()
    await expect
      .element(screen.getByText('网关拦截 3 次', { exact: true }))
      .toBeVisible()
  })

  it('symptom: invitations omit invite_url/SMTP delivery status, lack /join preview, and hide pending invitations list', async () => {
    useAuthStore.getState().setSession(testSession)
    useWorkspaceStore.getState().setOrg(teamOrgId)
    seedCurrencies()

    clientServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: teamOrgId,
            name: 'Alpha Team',
            slug: 'alpha-team',
            kind: 'TEAM',
            settlement_currency: 'USD',
            referral_code: 'REF-ALPHA',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 50,
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
            member_role: 'OWNER',
          },
        ],
      },
    }))
    clientServer.on(`GET /orgs/${teamOrgId}`, () => ({
      body: {
        organization: {
          id: teamOrgId,
          name: 'Alpha Team',
          slug: 'alpha-team',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: 'REF-ALPHA',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 50,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
        },
        role: 'OWNER',
      },
    }))
    clientServer.on(`GET /orgs/${teamOrgId}/wallet`, () => ({
      body: {
        organization_id: teamOrgId,
        currency: 'USD',
        cash_atoms: '0',
        grant_atoms: '0',
        grant_remaining_atoms: '0',
        subscription_atoms: '0',
        subscription_remaining_atoms: '0',
        available_atoms: '0',
        reserved_atoms: '0',
        frozen_debt: false,
        debt_atoms: '0',
        balance_version: '1',
        updated_at: '2026-12-01T00:00:00.000Z',
        grants: [],
      },
    }))
    clientServer.on(`GET /orgs/${teamOrgId}/members`, () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /orgs/${teamOrgId}/invitations`, () => ({
      body: { items: [] },
    }))
    clientServer.on(`POST /orgs/${teamOrgId}/invitations`, () => ({
      status: 201,
      body: {
        invitation: {
          id: '90000000-0000-4000-8000-000000000399',
          organization_id: teamOrgId,
          invited_by_user_id: testSession.user.id,
          email: 'newbie@example.test',
          role: 'MEMBER',
          expires_at: '2026-12-31T00:00:00.000Z',
          accepted_at: null,
          created_at: '2026-12-24T00:00:00.000Z',
        },
        token: 'tok_smtp_missing_1234567890',
        invite_url:
          'https://portal.example.test/join?token=tok_smtp_missing_1234567890',
        mail_delivery: 'smtp_not_configured',
        mail_sent: false,
      },
    }))
    clientServer.on('GET /invitations/pending', () => ({
      body: {
        items: [
          {
            id: pendingInviteId,
            organization_id: joinedOrgId,
            organization_name: 'Beta Guild',
            organization_slug: 'beta-guild',
            invited_by_user_id: member2Id,
            invited_by_email: 'owner@beta.test',
            invited_by_name: 'Beta Owner',
            email: testSession.user.email,
            role: 'ADMIN',
            expires_at: '2026-12-31T00:00:00.000Z',
            accepted_at: null,
            created_at: '2026-12-24T00:00:00.000Z',
          },
        ],
      },
    }))
    clientServer.on(`POST /invitations/${pendingInviteId}/accept`, () => ({
      body: { accepted: true, organization_id: joinedOrgId, role: 'ADMIN' },
    }))

    const { screen } = await renderApp('/organization')
    await expect
      .element(screen.getByTestId('pending-invitations-list'))
      .toHaveTextContent('Beta Guild')

    await userEvent.click(screen.getByRole('button', { name: '邀请成员' }))
    await userEvent.fill(
      screen.getByLabelText('受邀邮箱'),
      'newbie@example.test'
    )
    await userEvent.click(screen.getByRole('button', { name: '生成邀请' }))
    await expect
      .element(screen.getByTestId('invite-created-alert'))
      .toHaveTextContent('当前环境未配置 SMTP，请复制下方邀请链接发送给成员')
    await expect
      .element(screen.getByTestId('invite-created-alert'))
      .toHaveTextContent(
        'https://portal.example.test/join?token=tok_smtp_missing_1234567890'
      )

    await userEvent.click(screen.getByRole('button', { name: '接受邀请' }))
    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`POST /invitations/${pendingInviteId}/accept`)
      ).toHaveLength(1)
    )
    await screen.unmount()

    clientServer.on('GET /invitations/preview', ({ params }) => ({
      body:
        params.token === 'expired_invite_token_123456'
          ? {
              organization_name: 'Old Org',
              organization_slug: 'old-org',
              role: 'MEMBER',
              email_masked: 'de***@example.test',
              expires_at: '2026-12-01T00:00:00.000Z',
              status: 'expired',
            }
          : {
              organization_name: 'Gamma Cloud',
              organization_slug: 'gamma-cloud',
              role: 'ADMIN',
              email_masked: 'de***@example.test',
              expires_at: '2026-12-31T00:00:00.000Z',
              status: 'pending',
            },
    }))

    const { screen: joinScreen } = await renderApp(
      '/join?token=valid_invite_token_123456'
    )
    const previewCard = joinScreen.getByTestId('invitation-preview-card')
    await expect.element(previewCard).toHaveTextContent('Gamma Cloud')
    await expect.element(previewCard).toHaveTextContent('de***@example.test')
    await expect.element(previewCard).toHaveTextContent('管理员')
    await expect
      .element(joinScreen.getByRole('button', { name: '接受邀请并加入' }))
      .toBeEnabled()
    await joinScreen.unmount()

    const { screen: expiredJoinScreen } = await renderApp(
      '/join?token=expired_invite_token_123456'
    )
    await expect
      .element(expiredJoinScreen.getByText(/该邀请已过期/))
      .toBeVisible()
    await expect
      .element(
        expiredJoinScreen.getByRole('button', { name: '接受邀请并加入' })
      )
      .toBeDisabled()
  })

  it('symptom: PERSONAL account leaks 组织 copy across pages, /logs lacks /usage link, OAuth leaks when disabled, and dark mode tabs/axes lose contrast', async () => {
    const { innerWidth, innerHeight } = window
    onTestFinished(async () => {
      await page.viewport(innerWidth, innerHeight)
    })
    await page.viewport(1280, 900)
    useAuthStore.getState().setSession(testSession)
    useWorkspaceStore.getState().setOrg(personalOrgId)
    seedCurrencies()

    clientServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: personalOrgId,
            name: 'Solo Dev',
            slug: 'solo-dev',
            kind: 'PERSONAL',
            settlement_currency: 'USD',
            referral_code: 'REF-SOLO',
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
    clientServer.on(`GET /orgs/${personalOrgId}`, () => ({
      body: {
        organization: {
          id: personalOrgId,
          name: 'Solo Dev',
          slug: 'solo-dev',
          kind: 'PERSONAL',
          settlement_currency: 'USD',
          referral_code: 'REF-SOLO',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          allowed_ip_cidrs: [],
          enforce_ip_allowlist_on_console: false,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
        },
        role: 'OWNER',
        request_ip: '203.0.113.9',
      },
    }))
    clientServer.on(`GET /orgs/${personalOrgId}/wallet`, () => ({
      body: {
        organization_id: personalOrgId,
        currency: 'USD',
        cash_atoms: '5000000000',
        grant_atoms: '0',
        grant_remaining_atoms: '0',
        subscription_atoms: '0',
        subscription_remaining_atoms: '0',
        available_atoms: '5000000000',
        reserved_atoms: '0',
        frozen_debt: false,
        debt_atoms: '0',
        balance_version: '1',
        updated_at: '2026-12-01T00:00:00.000Z',
        grants: [],
      },
    }))
    clientServer.on(`GET /orgs/${personalOrgId}/usage/summary`, () => ({
      body: {
        from: '2026-11-24',
        to: '2026-12-24',
        items: [],
        totals: {
          request_count: '0',
          error_count: '0',
          gateway_rejected_count: '0',
          total_error_count: '0',
          input_tokens: '0',
          output_tokens: '0',
          customer_cost_atoms: '0',
          refunded_atoms: '0',
          net_cost_atoms: '0',
        },
      },
    }))
    clientServer.on('GET /models', () => ({
      body: {
        items: [
          {
            id: '30000000-0000-4000-8000-000000000339',
            public_id: 'gpt-4o',
            display_name: 'gpt-4o',
            provider_family: 'openai',
            capabilities: ['text'],
            context_window: 128000,
            max_output_tokens: 16384,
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
                input: '2.5',
                output: '10',
              },
              rate_cards: [
                {
                  id: 'rc-1',
                  operation: 'chat',
                  currency: 'USD',
                  basis: 'PROVIDER_USAGE',
                  rates: {
                    input_tokens: { numerator: '2500', denominator: '1' },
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
    clientServer.on(`GET /orgs/${personalOrgId}/api-keys`, () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /orgs/${personalOrgId}/orders`, () => ({
      body: { items: [], next_cursor: null },
    }))
    clientServer.on('GET /payment-providers', () => ({
      body: { enabled_providers: [] },
    }))
    clientServer.on(`GET /orgs/${personalOrgId}/preferences`, () => ({
      body: {
        preferences: {
          organization_id: personalOrgId,
          default_provider_sort: 'default',
          allowed_providers: [],
          ignored_providers: [],
          fallback_models: [],
          zdr_only: false,
          playground_presets: {},
          updated_at: '2026-12-01T00:00:00.000Z',
        },
      },
    }))
    clientServer.on(`GET /orgs/${personalOrgId}/alerts/rules`, () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /orgs/${personalOrgId}/billing-profile`, () => ({
      body: { billing_profile: null },
    }))
    clientServer.on(`GET /orgs/${personalOrgId}/rate-limit-overrides`, () => ({
      body: {
        org_limits: {
          max_concurrency: 20,
          rpm_limit: null,
          tpm_limit: null,
          effective_rpm_limit: null,
          effective_tpm_limit: null,
        },
        model_limits: [],
        items: [],
      },
    }))
    clientServer.on(`GET /orgs/${personalOrgId}/audit-logs`, () => ({
      body: { items: [], next_cursor: null },
    }))
    clientServer.on(`GET /orgs/${personalOrgId}/request-logs`, () => ({
      body: { items: [], next_cursor: null },
    }))
    clientServer.on('GET /invitations/pending', () => ({ body: { items: [] } }))
    clientServer.on('GET /auth/me', () => ({
      body: {
        user: testSession.user,
        session: testSession.session,
        has_password: true,
        oauth_accounts: [],
      },
    }))
    clientServer.on('GET /auth/sessions', () => ({ body: { items: [] } }))
    clientServer.on('GET /auth/oauth/providers', () => ({
      body: { github: false, google: false },
    }))

    const { screen } = await renderApp('/')
    await expect.element(screen.getByText('账户与设置')).toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: '个人空间' }))
      .toBeVisible()
    expect(screen.getByText('所有者', { exact: true }).query()).toBeNull()
    await expect
      .element(screen.getByText('当前个人空间：Solo Dev'))
      .toBeVisible()
    await expect.element(screen.getByText('个人邀请返利')).toBeVisible()

    await userEvent.click(screen.getByRole('link', { name: '模型市场' }))
    await expect
      .element(screen.getByRole('heading', { name: '模型市场' }))
      .toBeVisible()
    await expect
      .element(screen.getByText('gpt-4o', { exact: true }))
      .toBeVisible()
    expect(
      document.querySelectorAll('[data-slot="card-description"]')
    ).toHaveLength(0)
    await userEvent.click(screen.getByRole('link', { name: /详情与 SDK/ }))
    await expect.element(screen.getByText('匹配当前账户币种')).toBeVisible()

    await userEvent.click(screen.getByRole('link', { name: 'API Keys' }))
    await expect.element(screen.getByText(/为当前个人空间签发/)).toBeVisible()
    expect(
      screen.getByRole('columnheader', { name: '绑定成员' }).query()
    ).toBeNull()

    await userEvent.click(screen.getByRole('link', { name: '账单与充值' }))
    await expect
      .element(screen.getByRole('heading', { name: '账单与充值' }))
      .toBeVisible()
    await expect.element(screen.getByText(/管理账户钱包余额/)).toBeVisible()

    await userEvent.click(screen.getByRole('link', { name: '路由偏好' }))
    await expect.element(screen.getByText('账户级默认路由规则')).toBeVisible()

    await userEvent.click(screen.getByRole('link', { name: '告警中心' }))
    await expect.element(screen.getByText(/当账户余额过低/)).toBeVisible()

    await userEvent.click(screen.getByRole('link', { name: '请求日志与任务' }))
    const usageLinkInLogs = screen
      .getByRole('main')
      .getByRole('link', { name: '用量与明细' })
    await expect.element(usageLinkInLogs).toBeVisible()
    await expect.element(usageLinkInLogs).toHaveAttribute('href', '/usage')

    await userEvent.click(screen.getByRole('link', { name: '个人空间' }))
    await expect
      .element(screen.getByText('个人开票抬头与税务资料'))
      .toBeVisible()
    await userEvent.click(screen.getByRole('tab', { name: '安全与限流配额' }))
    await expect
      .element(
        screen.getByText(
          '仅保护当前个人空间控制台访问（不影响您加入的其他组织）'
        )
      )
      .toBeVisible()
    await expect
      .element(screen.getByText('当前账户生效限流配额（只读）'))
      .toBeVisible()
    await userEvent.click(screen.getByRole('tab', { name: '操作审计日志' }))
    await expect
      .element(screen.getByLabelText('按目标类型筛选'))
      .toHaveAttribute('placeholder', '目标类型（如 api_key）')

    await userEvent.click(screen.getByRole('link', { name: '账号与安全' }))
    await expect
      .element(screen.getByTestId('oauth-not-configured-hint'))
      .toHaveTextContent('当前平台暂未启用 GitHub / Google 第三方登录')

    document.documentElement.classList.add('dark')
    document.documentElement.dataset.theme = 'dark'
    document.documentElement.dataset.brand = 'indigo'
    const probe = document.createElement('div')
    probe.style.backgroundColor = 'var(--tab-active-bg)'
    probe.style.color = 'var(--tab-active-text)'
    document.body.appendChild(probe)
    const probeStyle = getComputedStyle(probe)
    expect(
      contrastRatio(probeStyle.color, probeStyle.backgroundColor)
    ).toBeGreaterThanOrEqual(4.5)
    probe.style.backgroundColor = 'var(--bg-surface)'
    probe.style.color = 'var(--chart-axis-text)'
    const axisStyle = getComputedStyle(probe)
    expect(
      contrastRatio(axisStyle.color, axisStyle.backgroundColor)
    ).toBeGreaterThanOrEqual(4.5)
    probe.remove()
    await screen.unmount()

    useAuthStore.getState().clear()
    const { screen: signInScreen } = await renderApp('/sign-in')
    await expect
      .element(signInScreen.getByText('使用邮箱和密码登录您的开发者门户。'))
      .toBeVisible()
    expect(signInScreen.getByText(/GitHub/).query()).toBeNull()
    const loginBtn = signInScreen
      .getByRole('button', { name: '登录' })
      .element()
    expect(loginBtn.className).toContain('w-full')
  })
})

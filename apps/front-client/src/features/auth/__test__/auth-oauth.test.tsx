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

const orgId = '20000000-0000-4000-8000-000000000001'

function mockBasicWorkspace() {
  clientServer.on('GET /orgs', () => ({
    body: {
      items: [
        {
          id: orgId,
          name: 'Alice Personal',
          slug: 'alice-personal',
          kind: 'PERSONAL',
          settlement_currency: 'USD',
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
  clientServer.on(`GET /orgs/${orgId}/usage/summary`, () => ({
    body: {
      from: '2026-11-21',
      to: '2026-12-21',
      items: [],
      totals: {
        request_count: '0',
        error_count: '0',
        input_tokens: '0',
        output_tokens: '0',
        customer_cost_atoms: '0',
        refunded_atoms: '0',
        net_cost_atoms: '0',
      },
    },
  }))
  clientServer.on('GET /models', () => ({ body: { items: [] } }))
}

const testCurrencies = [
  {
    code: 'CNY',
    name: 'Chinese Yuan',
    symbol: '¥',
    decimals: 9,
    minor_digits: 2,
    kind: 'FIAT',
    settlement_enabled: true,
    fiat_payment_enabled: true,
    created_at: '2026-12-01T00:00:00.000Z',
  },
  {
    code: 'EUR',
    name: 'Euro',
    symbol: '€',
    decimals: 9,
    minor_digits: 2,
    kind: 'FIAT',
    settlement_enabled: true,
    fiat_payment_enabled: true,
    created_at: '2026-12-01T00:00:00.000Z',
  },
  {
    code: 'POINTS',
    name: 'Service Points',
    symbol: 'pts',
    decimals: 6,
    minor_digits: 0,
    kind: 'VIRTUAL',
    settlement_enabled: true,
    fiat_payment_enabled: false,
    created_at: '2026-12-01T00:00:00.000Z',
  },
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
]

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
})

describe('auth views, OAuth 2.0 buttons, and cookie sessions', () => {
  it('renders GitHub and Google OAuth buttons carrying safe relative return_to and referral_code', async () => {
    clientServer.on('GET /auth/oauth/providers', () => ({
      body: { github: true, google: true },
    }))
    const { screen } = await renderApp(
      '/sign-in?redirect=%2Fbilling&referral_code=INVITE77'
    )
    const githubLink = screen.getByRole('link', {
      name: 'Continue with GitHub',
    })
    const googleLink = screen.getByRole('link', {
      name: 'Continue with Google',
    })
    await expect.element(githubLink).toBeVisible()
    await expect.element(googleLink).toBeVisible()
    await expect
      .element(githubLink)
      .toHaveAttribute(
        'href',
        '/api/v1/auth/oauth/github/start?return_to=%2Fbilling&referral_code=INVITE77'
      )
    await expect
      .element(googleLink)
      .toHaveAttribute(
        'href',
        '/api/v1/auth/oauth/google/start?return_to=%2Fbilling&referral_code=INVITE77'
      )
  })

  it('sanitizes external redirect targets on OAuth links to root /', async () => {
    clientServer.on('GET /auth/oauth/providers', () => ({
      body: { github: true, google: false },
    }))
    const { screen } = await renderApp(
      '/sign-in?redirect=https%3A%2F%2Fevil.example%2Fphish'
    )
    await expect
      .element(screen.getByRole('link', { name: 'Continue with GitHub' }))
      .toHaveAttribute('href', '/api/v1/auth/oauth/github/start?return_to=%2F')
    expect(
      screen.getByRole('link', { name: 'Continue with Google' }).query()
    ).toBeNull()
  })

  it('submits email login with withCredentials: true and navigates to target route', async () => {
    clientServer.on('GET /auth/oauth/providers', () => ({
      body: { github: false, google: false },
    }))
    clientServer.on('POST /auth/login', () => ({
      body: {
        user: testSession.user,
        session: testSession.session,
      },
    }))
    mockBasicWorkspace()

    const { screen, router } = await renderApp('/models')
    expect(router.state.location.pathname).toBe('/sign-in')
    await userEvent.fill(screen.getByLabelText('邮箱'), 'dev@example.test')
    await userEvent.fill(screen.getByLabelText('密码'), 'secret-pass-123')
    await userEvent.click(screen.getByRole('button', { name: '登录' }))

    await vi.waitFor(() =>
      expect(useAuthStore.getState().session?.user.email).toBe(
        'dev@example.test'
      )
    )
    const loginReq = clientServer.requestsTo('POST /auth/login')[0]
    expect(loginReq?.withCredentials).toBe(true)
    expect(loginReq?.body).toEqual({
      email: 'dev@example.test',
      password: 'secret-pass-123',
    })
  })

  it('registers with dynamic currencies from GET /currencies including POINTS and custom EUR', async () => {
    clientServer.on('GET /currencies', () => ({
      body: { items: testCurrencies },
    }))
    clientServer.on('GET /auth/oauth/providers', () => ({
      body: { github: true, google: true },
    }))
    clientServer.on('POST /auth/register', ({ body }) => ({
      status: 201,
      body: {
        user: testSession.user,
        session: testSession.session,
        organization: {
          id: orgId,
          name: "Dev Alice's Workspace",
          slug: 'dev-alice',
          kind: 'PERSONAL',
          settlement_currency: (body as { settlement_currency: string })
            .settlement_currency,
          referral_code: 'REF-NEW',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      },
    }))
    mockBasicWorkspace()

    const { screen } = await renderApp('/register?referral_code=PARTNER88')
    await expect
      .element(screen.getByRole('link', { name: 'Continue with GitHub' }))
      .toHaveAttribute(
        'href',
        '/api/v1/auth/oauth/github/start?return_to=%2F&referral_code=PARTNER88'
      )
    await userEvent.fill(screen.getByLabelText('邮箱'), 'new@example.test')
    await userEvent.fill(screen.getByLabelText('名称'), 'New Dev')
    await userEvent.fill(
      screen.getByLabelText('密码', { exact: true }),
      'StrongPass123!'
    )
    await userEvent.fill(
      screen.getByLabelText('确认密码', { exact: true }),
      'StrongPass123!'
    )
    await userEvent.click(
      screen.getByRole('combobox', {
        name: '个人工作空间结算币种',
      })
    )
    await expect
      .element(screen.getByRole('option', { name: 'CNY (¥ 人民币)' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('option', { name: 'USD ($ 美元)' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('option', { name: 'POINTS (积分)' }))
      .toBeVisible()
    await userEvent.click(screen.getByRole('option', { name: 'EUR (€ Euro)' }))
    await userEvent.click(screen.getByRole('button', { name: '注册并登录' }))

    await vi.waitFor(() =>
      expect(clientServer.requestsTo('POST /auth/register')).toHaveLength(1)
    )
    expect(clientServer.requestsTo('POST /auth/register')[0]?.body).toEqual({
      email: 'new@example.test',
      name: 'New Dev',
      password: 'StrongPass123!',
      settlement_currency: 'EUR',
      referral_code: 'PARTNER88',
    })
  })

  it('hydrates an existing HttpOnly cookie session via GET /auth/me on fresh load', async () => {
    useAuthStore.getState().reset()
    clientServer.on('GET /auth/me', () => ({
      body: {
        user: testSession.user,
        session: testSession.session,
        oauth_accounts: [
          {
            id: '90000000-0000-4000-8000-000000000001',
            provider: 'github',
            email: 'dev@example.test',
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    mockBasicWorkspace()

    const { screen, router } = await renderApp('/')
    expect(router.state.location.pathname).toBe('/')
    await expect.element(screen.getByText('开发者概览')).toBeVisible()
    const meReq = clientServer.requestsTo('GET /auth/me')[0]
    expect(meReq?.withCredentials).toBe(true)
  })

  it('requests and confirms password reset from /reset-password', async () => {
    clientServer.on('POST /auth/password-reset/request', () => ({
      status: 202,
      body: { accepted: true },
    }))
    clientServer.on('POST /auth/password-reset/confirm', () => ({
      body: { reset: true },
    }))
    clientServer.on('GET /auth/oauth/providers', () => ({
      body: { github: false, google: false },
    }))

    const { screen } = await renderApp('/reset-password')
    await userEvent.fill(screen.getByLabelText('注册邮箱'), 'dev@example.test')
    await userEvent.click(screen.getByRole('button', { name: '发送重置邮件' }))
    await expect.element(screen.getByText('重置请求已受理')).toBeVisible()

    await userEvent.click(
      screen.getByRole('button', { name: '已有重置令牌？直接重设' })
    )
    await userEvent.fill(
      screen.getByLabelText('重置令牌'),
      'reset-token-1234567890abcdef'
    )
    await userEvent.fill(
      screen.getByLabelText('新密码', { exact: true }),
      'NewStrongPass123!'
    )
    await userEvent.fill(
      screen.getByLabelText('确认新密码', { exact: true }),
      'NewStrongPass123!'
    )
    await userEvent.click(screen.getByRole('button', { name: '确认重置密码' }))

    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo('POST /auth/password-reset/confirm')
      ).toHaveLength(1)
    )
  })

  it('activates admin-created customer account via /reset-password?token=...&mode=activate', async () => {
    clientServer.on('POST /auth/password-reset/confirm', () => ({
      body: { reset: true },
    }))
    clientServer.on('GET /auth/oauth/providers', () => ({
      body: { github: false, google: false },
    }))

    const { screen } = await renderApp(
      '/reset-password?token=activate-token-1234567890abcdef&mode=activate'
    )
    await expect
      .element(screen.getByText('激活账号并设置登录密码'))
      .toBeVisible()
    await userEvent.fill(
      screen.getByLabelText('新密码', { exact: true }),
      'ActivatedPass123!'
    )
    await userEvent.fill(
      screen.getByLabelText('确认新密码', { exact: true }),
      'ActivatedPass123!'
    )
    await userEvent.click(
      screen.getByRole('button', { name: '激活账号并设置密码' })
    )

    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo('POST /auth/password-reset/confirm')
      ).toHaveLength(1)
    )
    expect(
      clientServer.requestsTo('POST /auth/password-reset/confirm')[0]?.body
    ).toEqual({
      token: 'activate-token-1234567890abcdef',
      new_password: 'ActivatedPass123!',
    })
  })
})

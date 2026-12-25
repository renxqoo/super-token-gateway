import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { type ClientEnterpriseApplication } from '@/api/enterprise-applications'
import { type EnterpriseOnboardingMode, type OrgListItem } from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const personalOrgId = '20000000-0000-4000-8000-000000000101'
const teamOrgId = '20000000-0000-4000-8000-000000000202'
const createdTeamOrgId = '20000000-0000-4000-8000-000000000303'
const allocId = '75000000-0000-4000-8000-000000000111'
const appId = '85000000-0000-4000-8000-000000000111'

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
        {
          code: 'CNY',
          name: '人民币',
          symbol: '¥',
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

function seedDualAccountWorkspace(
  onboardingMode: EnterpriseOnboardingMode,
  teamRole: 'OWNER' | 'MEMBER' = 'MEMBER'
) {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(personalOrgId)
  seedCurrencies()

  const applications: ClientEnterpriseApplication[] = []
  const orgItems: OrgListItem[] = [
    {
      id: personalOrgId,
      name: 'Alice Personal',
      slug: 'alice-personal',
      kind: 'PERSONAL',
      settlement_currency: 'USD',
      referral_code: 'REF-P',
      referred_by_org_id: null,
      min_balance_atoms: '0',
      max_concurrency: 20,
      disabled: false,
      created_at: '2026-12-01T00:00:00.000Z',
      member_role: 'OWNER',
      wallet_available_atoms: '10000000000',
      my_allocation: null,
    },
    {
      id: teamOrgId,
      name: 'Acme Corp',
      slug: 'acme-corp',
      kind: 'TEAM',
      settlement_currency: 'CNY',
      referral_code: 'REF-E',
      referred_by_org_id: null,
      min_balance_atoms: '0',
      max_concurrency: 50,
      disabled: false,
      created_at: '2026-12-02T00:00:00.000Z',
      member_role: teamRole,
      wallet_available_atoms: teamRole === 'OWNER' ? '50000000000' : null,
      my_allocation: {
        id: allocId,
        currency: 'CNY',
        allocated_atoms: '100000000000',
        spent_atoms: '25000000000',
        remaining_atoms: '75000000000',
        expires_at: null,
      },
    },
  ]

  clientServer.on('GET /orgs', () => ({
    body: {
      enterprise_onboarding_mode: onboardingMode,
      items: orgItems,
    },
  }))

  clientServer.on(`GET /orgs/${personalOrgId}`, () => ({
    body: {
      organization: {
        id: personalOrgId,
        name: 'Alice Personal',
        slug: 'alice-personal',
        kind: 'PERSONAL',
        settlement_currency: 'USD',
        referral_code: 'REF-P',
        referred_by_org_id: null,
        min_balance_atoms: '0',
        max_concurrency: 20,
        disabled: false,
        created_at: '2026-12-01T00:00:00.000Z',
      },
      role: 'OWNER',
    },
  }))
  clientServer.on(`GET /orgs/${personalOrgId}/wallet`, () => ({
    body: {
      organization_id: personalOrgId,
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
  clientServer.on(`GET /orgs/${personalOrgId}/api-keys`, () => ({
    body: { items: [] },
  }))
  clientServer.on(`GET /orgs/${personalOrgId}/usage/summary`, () => ({
    body: {
      from: '2026-12-16',
      to: '2026-12-23',
      items: [],
      totals: {
        request_count: '0',
        error_count: '0',
        input_tokens: '0',
        output_tokens: '0',
        customer_cost_atoms: '0',
        refunded_atoms: '0',
      },
    },
  }))
  clientServer.on(`GET /orgs/${personalOrgId}/members`, () => ({
    body: { items: [] },
  }))
  clientServer.on(`GET /orgs/${personalOrgId}/rate-limit-overrides`, () => ({
    body: {
      org_limits: {
        effective_rpm_limit: null,
        effective_tpm_limit: null,
        max_concurrency: 20,
      },
      model_limits: [],
      items: [],
    },
  }))

  clientServer.on(`GET /orgs/${teamOrgId}`, () => ({
    body: {
      organization: {
        id: teamOrgId,
        name: 'Acme Corp',
        slug: 'acme-corp',
        kind: 'TEAM',
        settlement_currency: 'CNY',
        referral_code: 'REF-E',
        referred_by_org_id: null,
        min_balance_atoms: '0',
        max_concurrency: 50,
        disabled: false,
        created_at: '2026-12-02T00:00:00.000Z',
      },
      role: 'MEMBER',
    },
  }))
  clientServer.on(`GET /orgs/${teamOrgId}/api-keys`, () => ({
    body: { items: [] },
  }))
  clientServer.on(`GET /orgs/${teamOrgId}/usage/summary`, () => ({
    body: {
      from: '2026-12-16',
      to: '2026-12-23',
      items: [],
      totals: {
        request_count: '0',
        error_count: '0',
        input_tokens: '0',
        output_tokens: '0',
        customer_cost_atoms: '0',
        refunded_atoms: '0',
      },
    },
  }))
  clientServer.on(`GET /orgs/${teamOrgId}/allocations`, () => ({
    body: {
      items: [
        {
          id: allocId,
          organization_id: teamOrgId,
          user_id: testSession.user.id,
          user_email: testSession.user.email,
          user_name: testSession.user.name,
          currency: 'CNY',
          allocated_atoms: '100000000000',
          spent_atoms: '25000000000',
          remaining_atoms: '75000000000',
          expires_at: null,
          revoked_at: null,
          revoked_by_user_id: null,
          reason: '研发配额',
          allocation_version: '1',
          created_at: '2026-12-02T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${teamOrgId}/usage/by-member`, () => ({
    body: {
      from: '2026-11-23T00:00:00.000Z',
      to: '2026-12-23T00:00:00.000Z',
      currency: 'CNY',
      totals: {
        request_count: '2',
        error_count: '0',
        input_tokens: '1000',
        output_tokens: '500',
        customer_cost_atoms: '25000000000',
        refunded_atoms: '0',
        net_cost_atoms: '25000000000',
      },
      items: [
        {
          user_id: testSession.user.id,
          user_email: testSession.user.email,
          user_name: testSession.user.name,
          role: 'MEMBER',
          suspended: false,
          joined_at: '2026-12-02T00:00:00.000Z',
          api_key_count: 1,
          request_count: '2',
          error_count: '0',
          input_tokens: '1000',
          output_tokens: '500',
          customer_cost_atoms: '25000000000',
          refunded_atoms: '0',
          net_cost_atoms: '25000000000',
          allocation_id: allocId,
          allocated_atoms: '100000000000',
          allocation_spent_atoms: '25000000000',
          allocation_remaining_atoms: '75000000000',
          allocation_expires_at: null,
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${teamOrgId}/rate-limit-overrides`, () => ({
    body: {
      org_limits: {
        effective_rpm_limit: 120,
        effective_tpm_limit: null,
        max_concurrency: 50,
      },
      model_limits: [],
      items: [],
    },
  }))
  clientServer.on('GET /models', () => ({
    body: { items: [] },
  }))
  clientServer.on('GET /enterprise-applications', () => ({
    body: {
      enterprise_onboarding_mode: onboardingMode,
      items: applications,
    },
  }))
  clientServer.on('POST /enterprise-applications', (req) => {
    const body = req.body as Record<string, string>
    const created: ClientEnterpriseApplication = {
      id: appId,
      applicant_user_id: testSession.user.id,
      company_name: body.company_name ?? '星辰科技',
      slug: body.slug ?? 'star-tech',
      settlement_currency: (body.settlement_currency ?? 'CNY') as 'CNY',
      legal_name: body.legal_name ?? body.company_name ?? '星辰科技',
      tax_id: body.tax_id ?? null,
      billing_email: body.billing_email ?? null,
      contact_name: null,
      contact_phone: null,
      expected_monthly_spend_note: null,
      status: onboardingMode === 'AUTO' ? 'APPROVED' : 'PENDING',
      created_organization_id:
        onboardingMode === 'AUTO' ? createdTeamOrgId : null,
      reviewed_by_user_id: null,
      reviewed_at: null,
      review_note: null,
      created_at: '2026-12-23T08:00:00.000Z',
      updated_at: '2026-12-23T08:00:00.000Z',
    }
    applications.splice(0, applications.length, created)
    const createdOrg =
      onboardingMode === 'AUTO'
        ? {
            id: createdTeamOrgId,
            name: created.company_name,
            slug: 'star-tech',
            kind: 'TEAM' as const,
            settlement_currency: created.settlement_currency,
            referral_code: 'REF-STAR',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 20,
            disabled: false,
            created_at: '2026-12-23T08:00:00.000Z',
          }
        : null
    if (createdOrg) {
      orgItems.push({
        ...createdOrg,
        member_role: 'OWNER',
        wallet_available_atoms: '0',
        my_allocation: null,
      })
      clientServer.on(`GET /orgs/${createdTeamOrgId}`, () => ({
        body: { organization: createdOrg, role: 'OWNER' },
      }))
      clientServer.on(`GET /orgs/${createdTeamOrgId}/wallet`, () => ({
        body: {
          organization_id: createdTeamOrgId,
          currency: createdOrg.settlement_currency,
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
          updated_at: '2026-12-23T08:00:00.000Z',
          grants: [],
        },
      }))
      clientServer.on(`GET /orgs/${createdTeamOrgId}/members`, () => ({
        body: { items: [] },
      }))
      clientServer.on(`GET /orgs/${createdTeamOrgId}/allocations`, () => ({
        body: { items: [] },
      }))
    }
    return {
      status: 201,
      body: {
        application: created,
        organization: createdOrg,
      },
    }
  })
  clientServer.on(`POST /enterprise-applications/${appId}/cancel`, () => {
    if (applications[0]) {
      applications[0] = { ...applications[0], status: 'CANCELLED' }
    }
    return {
      body: { application: applications[0] },
    }
  })
}

describe('V14-9c front-client customer domain & member privacy isolation', () => {
  beforeEach(() => {
    clientServer.reset()
    useAuthStore.getState().reset()
    resetCurrencyRegistry()
    useWorkspaceStore.getState().reset()
  })

  it('groups switcher, shows enterprise quota card on personal home, and keeps TEAM+MEMBER zero wallet/member calls', async () => {
    const { innerWidth, innerHeight } = window
    onTestFinished(async () => {
      await page.viewport(innerWidth, innerHeight)
    })
    await page.viewport(1280, 900)
    seedDualAccountWorkspace('APPROVAL')
    const { screen } = await renderApp('/')

    await expect
      .element(screen.getByText('我加入的组织配额', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('Acme Corp', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '申请开通组织' }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('combobox', { name: '切换账户' }))
    await expect
      .element(screen.getByText('个人账户', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('组织账户', { exact: true }))
      .toBeVisible()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(screen.getByRole('button', { name: '切换并使用' }))

    await vi.waitFor(() => {
      expect(useWorkspaceStore.getState().orgId).toBe(teamOrgId)
    })

    await expect
      .element(screen.getByText('组织配额剩余', { exact: true }))
      .toBeVisible()
    expect(
      screen.getByRole('button', { name: '申请开通组织' }).query()
    ).toBeNull()
    expect(screen.getByRole('link', { name: '账单与充值' }).query()).toBeNull()
    expect(screen.getByRole('link', { name: '告警中心' }).query()).toBeNull()

    await userEvent.click(
      screen.getByRole('link', { name: 'API Keys', exact: true })
    )
    await userEvent.click(screen.getByRole('button', { name: '创建 API Key' }))
    await expect
      .element(screen.getByTestId('key-billing-attribution'))
      .toBeVisible()
    await expect
      .element(screen.getByText('计费归属：组织账户「Acme Corp」成员配额'))
      .toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '取消' }))

    await userEvent.click(
      screen.getByRole('link', { name: '组织与团队', exact: true })
    )
    await expect
      .element(screen.getByRole('tab', { name: '成员配额' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '申请新组织' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '退出组织' }))
      .toBeVisible()
    expect(screen.getByRole('tab', { name: '团队成员' }).query()).toBeNull()
    expect(screen.getByRole('tab', { name: '邀请记录' }).query()).toBeNull()
    expect(screen.getByRole('tab', { name: '开票资料' }).query()).toBeNull()
    expect(screen.getByRole('tab', { name: '组织审计日志' }).query()).toBeNull()

    expect(
      clientServer.requestsTo(`GET /orgs/${teamOrgId}/wallet`)
    ).toHaveLength(0)
    expect(
      clientServer.requestsTo(`GET /orgs/${teamOrgId}/members`)
    ).toHaveLength(0)
  })

  it('submits and cancels enterprise application in APPROVAL mode', async () => {
    seedDualAccountWorkspace('APPROVAL')
    const { screen: approvalScreen } = await renderApp('/organization')
    const approvalMain = approvalScreen.getByRole('main')
    await userEvent.click(
      approvalMain.getByRole('button', { name: '申请开通组织' }).first()
    )
    const dialog = approvalScreen.getByRole('dialog', {
      name: '申请开通组织',
    })
    await userEvent.fill(dialog.getByLabelText('组织名称'), '星辰科技')
    await userEvent.click(dialog.getByRole('button', { name: '提交组织申请' }))
    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo('POST /enterprise-applications')
      ).toHaveLength(1)
    )
    await expect
      .element(dialog.getByRole('button', { name: '撤回申请' }))
      .toBeVisible()
    await userEvent.click(dialog.getByRole('button', { name: '撤回申请' }))
    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`POST /enterprise-applications/${appId}/cancel`)
      ).toHaveLength(1)
    )
  })

  it('auto-creates enterprise account in AUTO mode', async () => {
    seedDualAccountWorkspace('AUTO')
    const { screen: autoScreen } = await renderApp('/organization')
    const autoMain = autoScreen.getByRole('main')
    await userEvent.click(
      autoMain.getByRole('button', { name: '开通组织账户' }).first()
    )
    const autoDialog = autoScreen.getByRole('dialog', { name: '开通组织账户' })
    await userEvent.fill(autoDialog.getByLabelText('组织名称'), '极光智能')
    await userEvent.click(
      autoDialog.getByRole('button', { name: '立即开通组织' })
    )
    await vi.waitFor(() =>
      expect(useWorkspaceStore.getState().orgId).toBe(createdTeamOrgId)
    )
  })

  it('hides enterprise self-service onboarding buttons in ADMIN_ONLY mode', async () => {
    seedDualAccountWorkspace('ADMIN_ONLY')
    const { screen: lockedScreen } = await renderApp('/organization')
    await expect
      .element(lockedScreen.getByText('当前为个人账户', { exact: true }))
      .toBeVisible()
    expect(
      lockedScreen.getByRole('button', { name: '申请开通组织' }).query()
    ).toBeNull()
    expect(
      lockedScreen.getByRole('button', { name: '开通组织账户' }).query()
    ).toBeNull()
  })

  it('symptom: sidebar shows apply button even when user already owns an organization', async () => {
    const { innerWidth, innerHeight } = window
    onTestFinished(async () => {
      await page.viewport(innerWidth, innerHeight)
    })
    await page.viewport(1280, 900)
    seedDualAccountWorkspace('APPROVAL', 'OWNER')
    const { screen } = await renderApp('/organization')

    await expect
      .element(screen.getByText('当前为个人账户', { exact: true }))
      .toBeVisible()
    expect(
      screen.getByRole('button', { name: '申请开通组织' }).query()
    ).toBeNull()
    await expect
      .element(screen.getByRole('button', { name: '申请新组织' }).first())
      .toBeVisible()
  })
})

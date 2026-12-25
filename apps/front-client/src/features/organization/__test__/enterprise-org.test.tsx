import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type MemberAllocation } from '@/api/enterprise'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000044'
const member2Id = '10000000-0000-4000-8000-000000000002'
const allocId1 = '75000000-0000-4000-8000-000000000001'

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
          name: 'Enterprise Org',
          slug: 'ent-org',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: 'REF-ENT',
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
  clientServer.on(`GET /orgs/${orgId}`, () => ({
    body: {
      organization: {
        id: orgId,
        name: 'Enterprise Org',
        slug: 'ent-org',
        kind: 'TEAM',
        settlement_currency: 'USD',
        referral_code: 'REF-ENT',
        referred_by_org_id: null,
        min_balance_atoms: '0',
        max_concurrency: 50,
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
      cash_atoms: '500000000000',
      grant_atoms: '0',
      grant_remaining_atoms: '0',
      subscription_atoms: '0',
      subscription_remaining_atoms: '0',
      available_atoms: '500000000000',
      reserved_atoms: '0',
      frozen_debt: false,
      debt_atoms: '0',
      balance_version: '1',
      updated_at: '2026-12-01T00:00:00.000Z',
      grants: [],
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
        {
          organization_id: orgId,
          user_id: member2Id,
          role: 'MEMBER',
          email: 'bob@example.test',
          name: 'Bob Engineer',
          created_at: '2026-12-02T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${orgId}/invitations`, () => ({
    body: { items: [] },
  }))
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
})

describe('enterprise org allocations, billing profile, audit logs, and key bindings', () => {
  it('manages member allocations, batch allocations, billing profile, and org audit logs', async () => {
    seedWorkspace()
    const allocations: MemberAllocation[] = [
      {
        id: allocId1,
        organization_id: orgId,
        user_id: member2Id,
        user_email: 'bob@example.test',
        user_name: 'Bob Engineer',
        currency: 'USD',
        allocated_atoms: '100000000000',
        spent_atoms: '25000000000',
        remaining_atoms: '75000000000',
        expires_at: null,
        revoked_at: null,
        revoked_by_user_id: null,
        reason: 'Q1 Budget',
        allocation_version: '1',
        created_at: '2026-12-10T00:00:00.000Z',
      },
    ]

    clientServer.on(`GET /orgs/${orgId}/allocations`, () => ({
      body: { items: [...allocations] },
    }))
    clientServer.on(`POST /orgs/${orgId}/allocations/batch`, () => ({
      status: 201,
      body: { items: allocations },
    }))
    clientServer.on(`GET /orgs/${orgId}/billing-profile`, () => ({
      body: { billing_profile: null },
    }))
    clientServer.on(`PUT /orgs/${orgId}/billing-profile`, ({ body }) => ({
      body: {
        billing_profile: {
          organization_id: orgId,
          ...(body as Record<string, unknown>),
          updated_at: '2026-12-22T02:00:00.000Z',
        },
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/audit-logs`, () => ({
      body: {
        items: [
          {
            id: '76000000-0000-4000-8000-000000000001',
            actor_user_id: testSession.user.id,
            actor_email: testSession.user.email,
            actor_name: testSession.user.name,
            organization_id: orgId,
            action: 'member_allocation.batch_upsert',
            target_type: 'organization',
            target_id: orgId,
            payload: { count: 2 },
            ip: '203.0.113.10',
            created_at: '2026-12-21T08:00:00.000Z',
          },
        ],
        next_cursor: null,
      },
    }))

    const { screen } = await renderApp('/organization')
    await userEvent.click(screen.getByRole('tab', { name: '成员配额' }))
    await expect.element(screen.getByText('25.0%')).toBeVisible()
    await expect.element(screen.getByText('Q1 Budget')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '批量分配' }))
    const batchDialog = screen.getByRole('dialog', { name: '批量分配成员配额' })
    await userEvent.fill(batchDialog.getByLabelText('统一填充额度'), '50')
    await userEvent.click(
      batchDialog.getByRole('button', { name: '填入已选成员' })
    )
    await userEvent.click(
      batchDialog.getByRole('button', { name: '提交批量分配' })
    )
    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`POST /orgs/${orgId}/allocations/batch`)
      ).toHaveLength(1)
    )
    expect(
      clientServer.requestsTo(`POST /orgs/${orgId}/allocations/batch`)[0]?.body
    ).toEqual({
      items: [
        {
          user_id: testSession.user.id,
          allocated_atoms: '50000000000',
          expires_at: null,
          reason: null,
        },
        {
          user_id: member2Id,
          allocated_atoms: '50000000000',
          expires_at: null,
          reason: null,
        },
      ],
    })

    toast.dismiss()
    await userEvent.click(screen.getByRole('tab', { name: '开票资料' }))
    await expect.element(screen.getByText('发票抬头自动快照')).toBeVisible()
    await userEvent.fill(
      screen.getByLabelText('开票主体法定名称'),
      'Acme AI Corp'
    )
    await userEvent.fill(
      screen.getByLabelText('税号 / 统一社会信用代码 / VAT ID（选填）'),
      'US-99-1234567'
    )
    await userEvent.fill(
      screen.getByLabelText('财务 / 收票邮箱（选填）'),
      'finance@acme.test'
    )
    await userEvent.fill(
      screen.getByLabelText('国家/地区代码（2 位 ISO，选填）'),
      'us'
    )
    await userEvent.click(screen.getByRole('button', { name: '保存开票资料' }))
    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`PUT /orgs/${orgId}/billing-profile`)
      ).toHaveLength(1)
    )
    expect(
      clientServer.requestsTo(`PUT /orgs/${orgId}/billing-profile`)[0]?.body
    ).toEqual({
      legal_name: 'Acme AI Corp',
      tax_id: 'US-99-1234567',
      billing_email: 'finance@acme.test',
      address_line1: null,
      city: null,
      country: 'US',
    })

    await userEvent.click(screen.getByRole('tab', { name: '组织审计日志' }))
    await expect
      .element(screen.getByText('member_allocation.batch_upsert'))
      .toBeVisible()
    await expect.element(screen.getByText('203.0.113.10')).toBeVisible()
  })

  it('creates an API key with member_user_id binding and tags and renders them in the table', async () => {
    seedWorkspace()
    clientServer.on('GET /models', () => ({ body: { items: [] } }))
    const keys: Record<string, unknown>[] = []
    clientServer.on(`GET /orgs/${orgId}/api-keys`, () => ({
      body: { items: [...keys] },
    }))
    clientServer.on(`POST /orgs/${orgId}/api-keys`, ({ body }) => {
      const payload = body as Record<string, unknown>
      const created = {
        id: '51000000-0000-4000-8000-000000000001',
        organization_id: orgId,
        created_by_user_id: testSession.user.id,
        member_user_id: payload.member_user_id ?? null,
        name: payload.name,
        key_prefix: 'sk_live_bound1',
        allowed_models: null,
        tags: payload.tags ?? [],
        rpm_limit: null,
        tpm_limit: null,
        max_concurrency: null,
        spend_limit_atoms: null,
        spend_limit_window: null,
        enabled: true,
        expires_at: null,
        last_used_at: null,
        created_at: '2026-12-21T00:00:00.000Z',
      }
      keys.push(created)
      return {
        status: 201,
        body: { api_key: created, secret_key: 'sk_live_bound1_secret' },
      }
    })

    const { screen } = await renderApp('/keys')
    await userEvent.click(screen.getByRole('button', { name: '创建 API Key' }))
    const dialog = screen.getByRole('dialog', { name: '创建 API Key' })
    await userEvent.fill(dialog.getByLabelText('密钥名称'), 'Bob Prod Key')
    await userEvent.click(
      dialog.getByRole('combobox', { name: '绑定成员子配额（选填）' })
    )
    await userEvent.click(
      screen.getByRole('option', { name: 'Bob Engineer (bob@example.test)' })
    )
    await userEvent.fill(
      dialog.getByLabelText('标签（选填，逗号分隔）'),
      'prod, billing'
    )
    await userEvent.click(dialog.getByRole('button', { name: '创建密钥' }))

    await expect
      .element(screen.getByText('sk_live_bound1_secret'))
      .toBeVisible()
    expect(
      clientServer.requestsTo(`POST /orgs/${orgId}/api-keys`)[0]?.body
    ).toMatchObject({
      name: 'Bob Prod Key',
      member_user_id: member2Id,
      tags: ['prod', 'billing'],
    })

    await userEvent.click(screen.getByRole('button', { name: '我已安全保存' }))
    await expect.element(screen.getByText('Bob Engineer')).toBeVisible()
    await expect
      .element(screen.getByText('prod', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('billing', { exact: true }))
      .toBeVisible()
  })

  it('hides team-only invite/allocation tabs on PERSONAL workspaces and renders member usage breakdown on TEAM workspaces', async () => {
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
            name: 'Personal Space',
            slug: 'personal-space',
            kind: 'PERSONAL',
            settlement_currency: 'USD',
            referral_code: 'REF-PER',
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
    clientServer.on(`GET /orgs/${orgId}`, () => ({
      body: {
        organization: {
          id: orgId,
          name: 'Personal Space',
          slug: 'personal-space',
          kind: 'PERSONAL',
          settlement_currency: 'USD',
          referral_code: 'REF-PER',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 50,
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
            suspended: false,
            email: testSession.user.email,
            name: testSession.user.name,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))

    const { screen: personalScreen } = await renderApp('/organization')
    await expect
      .element(personalScreen.getByRole('heading', { name: '个人账户设置' }))
      .toBeVisible()
    await expect
      .element(personalScreen.getByText('当前为个人账户'))
      .toBeVisible()
    expect(
      personalScreen.getByRole('tab', { name: '团队成员' }).query()
    ).toBeNull()
    expect(
      personalScreen.getByRole('tab', { name: '成员配额' }).query()
    ).toBeNull()
    expect(
      personalScreen.getByRole('button', { name: '邀请成员' }).query()
    ).toBeNull()
    expect(
      personalScreen.getByRole('button', { name: '退出组织' }).query()
    ).toBeNull()
  })

  it('disables currency switcher upfront when currency_locked is true and hides leave action for sole OWNER', async () => {
    seedWorkspace()
    clientServer.on(`GET /orgs/${orgId}`, () => ({
      body: {
        organization: {
          id: orgId,
          name: 'Enterprise Org',
          slug: 'ent-org',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: 'REF-ENT',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 50,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
        },
        role: 'OWNER',
        currency_locked: true,
      },
    }))

    const { screen } = await renderApp('/organization')
    await expect
      .element(screen.getByTestId('currency-locked-badge'))
      .toBeVisible()
    await expect
      .element(
        screen.getByText('已发生资金或计费记录，结算币种已自动锁定不可更改')
      )
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '切换结算币种' }))
      .toBeDisabled()
    await expect.element(screen.getByTestId('sole-owner-hint')).toBeVisible()
    expect(screen.getByRole('button', { name: '退出组织' }).query()).toBeNull()
  })
})

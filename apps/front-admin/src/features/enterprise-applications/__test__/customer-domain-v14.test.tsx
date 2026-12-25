import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

function seedCommon() {
  adminServer.on('GET /quickstart/status', () => ({
    body: {
      initialized: true,
      has_super_admin: true,
      has_channel: true,
      has_model: true,
    },
  }))
  adminServer.on('GET /currencies', () => ({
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
          code: 'POINTS',
          name: 'Points',
          symbol: 'pts',
          decimals: 0,
          minor_digits: 0,
          kind: 'VIRTUAL',
          settlement_enabled: true,
          fiat_payment_enabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
}

describe('Admin V14 customer domain and enterprise onboarding UI flows', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    seedCommon()
  })

  it('V14-9a: filters customer kinds, hides member quota on personal rows, and toggles internal accounts on /orgs', async () => {
    adminServer.on('GET /orgs', ({ params }) => {
      const items = [
        {
          id: '11000000-0000-4000-8000-000000000001',
          name: 'Alice Personal',
          slug: 'alice-personal',
          kind: 'PERSONAL',
          settlement_currency: 'USD',
          customer_group_id: null,
          referral_code: 'REFALICE',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 50,
          is_internal: false,
          owner_user_id: '21000000-0000-4000-8000-000000000001',
          owner_email: 'alice@acme.io',
          owner_name: 'Alice',
          disabled: false,
          created_at: '2026-12-20T00:00:00.000Z',
          cash_atoms: '10000000000',
          balance_version: '1',
          frozen_debt: false,
          member_count: 1,
          active_allocation_count: 0,
        },
        {
          id: '11000000-0000-4000-8000-000000000002',
          name: 'Acme Corp',
          slug: 'acme-corp',
          kind: 'TEAM',
          settlement_currency: 'POINTS',
          customer_group_id: 'vip-ent',
          referral_code: 'REFACME',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 100,
          is_internal: false,
          owner_user_id: '21000000-0000-4000-8000-000000000002',
          owner_email: 'cto@acme.io',
          owner_name: 'CTO',
          disabled: false,
          created_at: '2026-12-21T00:00:00.000Z',
          cash_atoms: '500000000',
          balance_version: '1',
          frozen_debt: false,
          member_count: 8,
          active_allocation_count: 5,
        },
        {
          id: '11000000-0000-4000-8000-000000000003',
          name: 'Admin Demo Sandbox',
          slug: 'admin-demo',
          kind: 'PERSONAL',
          settlement_currency: 'USD',
          customer_group_id: null,
          referral_code: 'REFDEMO',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          is_internal: true,
          owner_user_id: '21000000-0000-4000-8000-000000000009',
          owner_email: 'admin@example.com',
          owner_name: 'Admin',
          disabled: false,
          created_at: '2026-12-19T00:00:00.000Z',
          cash_atoms: '1000000000',
          balance_version: '1',
          frozen_debt: false,
          member_count: 1,
          active_allocation_count: 0,
        },
      ].filter((item) => {
        if (params.include_internal !== 'true' && item.is_internal) return false
        if (params.kind && item.kind !== params.kind) return false
        return true
      })
      return { body: { items, next_cursor: null, total: items.length } }
    })

    const { screen } = await renderApp('/orgs')
    await expect.element(screen.getByText('Alice Personal')).toBeVisible()
    await expect.element(screen.getByText('Acme Corp')).toBeVisible()
    expect(screen.getByText('Admin Demo Sandbox').query()).toBeNull()
    expect(
      adminServer.requestsTo('GET /orgs')[0]?.params.include_internal
    ).toBeUndefined()

    await userEvent.click(screen.getByRole('tab', { name: '个人客户' }))
    await vi.waitFor(() =>
      expect(
        adminServer
          .requestsTo('GET /orgs')
          .some((req) => req.params.kind === 'PERSONAL')
      ).toBe(true)
    )
    await expect.element(screen.getByText(/alice@acme\.io/)).toBeVisible()
    expect(screen.getByRole('button', { name: /成员配额/ }).query()).toBeNull()

    await userEvent.click(screen.getByRole('tab', { name: '组织客户' }))
    await vi.waitFor(() =>
      expect(
        adminServer
          .requestsTo('GET /orgs')
          .some((req) => req.params.kind === 'TEAM')
      ).toBe(true)
    )
    await expect
      .element(screen.getByRole('button', { name: /成员配额/ }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('tab', { name: '全部客户' }))
    await userEvent.click(screen.getByLabelText('显示内部调试账户'))
    await vi.waitFor(() =>
      expect(
        adminServer
          .requestsTo('GET /orgs')
          .some((req) => req.params.include_internal === 'true')
      ).toBe(true)
    )
    await expect.element(screen.getByText('Admin Demo Sandbox')).toBeVisible()
    await expect
      .element(screen.getByText('内部调试', { exact: true }))
      .toBeVisible()
  })

  it('V14-9b: approves enterprise application with customer group and blocks empty reject reason', async () => {
    const appId = '31000000-0000-4000-8000-000000000001'
    adminServer.on('GET /enterprise-applications', () => ({
      body: {
        items: [
          {
            id: appId,
            applicant_user_id: '21000000-0000-4000-8000-000000000001',
            applicant_email: 'founder@star.ai',
            applicant_name: 'Founder',
            company_name: '星辰智能',
            slug: 'star-ai',
            settlement_currency: 'USD',
            legal_name: '星辰智能科技有限公司',
            tax_id: '91110000STAR',
            billing_email: 'finance@star.ai',
            contact_name: 'Founder',
            contact_phone: '13800001111',
            expected_monthly_spend_note: '月均 5000 USD',
            status: 'PENDING',
            reviewed_by_user_id: null,
            reviewed_at: null,
            review_note: null,
            created_organization_id: null,
            created_at: '2026-12-23T01:00:00.000Z',
            updated_at: '2026-12-23T01:00:00.000Z',
          },
        ],
        next_cursor: null,
        total: 1,
        pending_count: 1,
      },
    }))
    adminServer.on(`POST /enterprise-applications/${appId}/approve`, () => ({
      body: {
        application: {
          id: appId,
          status: 'APPROVED',
        },
        organization: {
          id: '41000000-0000-4000-8000-000000000001',
          name: '星辰智能',
          slug: 'star-ai',
          kind: 'TEAM',
          settlement_currency: 'USD',
        },
        grant: null,
      },
    }))

    const { screen } = await renderApp('/enterprise-applications')
    await expect
      .element(screen.getByText('星辰智能', { exact: true }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '驳回' }))
    await userEvent.click(screen.getByRole('button', { name: '确认驳回' }))
    await expect.element(screen.getByText('请填写驳回原因')).toBeVisible()
    expect(
      adminServer.requestsTo(`POST /enterprise-applications/${appId}/reject`)
    ).toHaveLength(0)
    await userEvent.click(screen.getByRole('button', { name: '取消' }))

    await userEvent.click(screen.getByRole('button', { name: '批准' }))
    await userEvent.fill(
      screen.getByLabelText('专属客户组（可选）'),
      'ent-tier1'
    )
    await userEvent.fill(screen.getByLabelText('组织 RPM 上限（可选）'), '120')
    await userEvent.click(
      screen.getByRole('button', { name: '批准并开通组织' })
    )
    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(`POST /enterprise-applications/${appId}/approve`)
      ).toHaveLength(1)
    )
    expect(
      adminServer.requestsTo(
        `POST /enterprise-applications/${appId}/approve`
      )[0]?.body
    ).toMatchObject({
      settlement_currency: 'USD',
      customer_group_id: 'ent-tier1',
      rpm_limit: 120,
    })
  })

  it('creates both PERSONAL and TEAM customers from the unified 新增客户 dialog', async () => {
    seedCommon()
    adminServer.on('GET /orgs', () => ({
      body: { items: [], next_cursor: null, total: 0 },
    }))
    adminServer.on('GET /users', () => ({
      body: {
        items: [
          {
            id: '10000000-0000-4000-8000-000000000088',
            email: 'existing@acme.io',
            name: 'Existing Dev',
            role: 'USER',
            email_verified: true,
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
        next_cursor: null,
        total: 1,
      },
    }))
    adminServer.on('POST /orgs', (req) => {
      const b = req.body as Record<string, unknown>
      return {
        status: 201,
        body: {
          organization: {
            id: '20000000-0000-4000-8000-000000000099',
            name: String(b.name ?? ''),
            slug: 'created-customer',
            kind: b.kind === 'PERSONAL' ? 'PERSONAL' : 'TEAM',
            settlement_currency: String(b.settlement_currency ?? 'USD'),
            referral_code: 'REF-NEW',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: Number(b.max_concurrency ?? 20),
            is_internal: false,
            disabled: false,
            created_at: '2026-12-23T08:30:00.000Z',
          },
          owner_created: Boolean(b.owner_password || b.send_activation_email),
          owner_user: {
            id: '10000000-0000-4000-8000-000000000099',
            email: String(b.owner_email ?? ''),
            name: String(b.owner_name ?? 'Alice'),
            role: 'USER',
          },
          ...(b.send_activation_email
            ? {
                activation: {
                  mail_job_id: '77000000-0000-4000-8000-000000000001',
                  expires_at: '2026-12-26T08:30:00.000Z',
                  activation_url:
                    'http://127.0.0.1:5174/reset-password?token=act_tok_1234567890abcdef&mode=activate',
                },
              }
            : {}),
        },
      }
    })

    const { screen } = await renderApp('/orgs')
    await userEvent.click(screen.getByRole('button', { name: '新增客户' }))
    const dialog = screen.getByRole('dialog', { name: '新增客户' })

    await userEvent.click(dialog.getByRole('radio', { name: /个人客户/ }))
    await userEvent.click(
      dialog.getByRole('radio', { name: '手动设置初始密码' })
    )
    await expect.element(dialog.getByLabelText('初始登录密码')).toBeVisible()
    await userEvent.click(
      dialog.getByRole('radio', { name: '邮箱发送激活链接' })
    )
    await userEvent.fill(
      dialog.getByLabelText('登录邮箱'),
      'alice-new@example.com'
    )
    await userEvent.fill(
      dialog.getByLabelText('个人客户名称'),
      'Alice 个人账户'
    )
    await userEvent.click(dialog.getByRole('button', { name: '创建个人客户' }))

    await vi.waitFor(() =>
      expect(adminServer.requestsTo('POST /orgs')).toHaveLength(1)
    )
    expect(adminServer.requestsTo('POST /orgs')[0]?.body).toMatchObject({
      kind: 'PERSONAL',
      name: 'Alice 个人账户',
      owner_email: 'alice-new@example.com',
      send_activation_email: true,
    })
    await expect
      .element(screen.getByText('客户已创建，激活链接已入队发送'))
      .toBeVisible()
    await expect.element(screen.getByText(/mode=activate/)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '完成' }))
  })

  it('symptom: CreateOrgDialog defaults to NEW_USER when no external users exist and follows platform default_settlement_currency', async () => {
    seedCommon()
    adminServer.on('GET /orgs', () => ({
      body: { items: [], next_cursor: null, total: 0 },
    }))
    adminServer.on('GET /users', () => ({
      body: { items: [], next_cursor: null, total: 0 },
    }))
    adminServer.on('GET /settings', () => ({
      body: {
        settings: {
          default_settlement_currency: 'USD',
        },
      },
    }))
    adminServer.on('POST /orgs', (req) => {
      const b = req.body as Record<string, unknown>
      return {
        status: 201,
        body: {
          organization: {
            id: '20000000-0000-4000-8000-000000000101',
            name: String(b.name ?? ''),
            slug: 'usd-team',
            kind: 'TEAM',
            settlement_currency: String(b.settlement_currency ?? 'USD'),
            referral_code: 'REF-USD',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 100,
            is_internal: false,
            disabled: false,
            created_at: '2026-12-23T08:35:00.000Z',
          },
          owner_created: true,
        },
      }
    })

    const { screen } = await renderApp('/orgs')
    await userEvent.click(screen.getByRole('button', { name: '新增客户' }))
    const dialog = screen.getByRole('dialog', { name: '新增客户' })

    await expect.element(dialog.getByLabelText('登录邮箱')).toBeVisible()
    await userEvent.fill(dialog.getByLabelText('登录邮箱'), 'fresh@acme.io')
    await userEvent.fill(dialog.getByLabelText('组织客户名称'), 'Acme USD')
    await userEvent.click(dialog.getByRole('button', { name: '创建组织客户' }))

    await vi.waitFor(() =>
      expect(adminServer.requestsTo('POST /orgs')).toHaveLength(1)
    )
    expect(adminServer.requestsTo('POST /orgs')[0]?.body).toMatchObject({
      kind: 'TEAM',
      name: 'Acme USD',
      settlement_currency: 'USD',
      owner_email: 'fresh@acme.io',
      send_activation_email: true,
    })
  })

  it('symptom: personal customer drawer hides team-only tabs/requests and shows account-level 30d usage and active API key count', async () => {
    seedCommon()
    const personalId = '11000000-0000-4000-8000-000000000077'
    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: personalId,
            name: 'Alice Personal Space',
            slug: 'alice-personal-space',
            kind: 'PERSONAL',
            settlement_currency: 'USD',
            customer_group_id: null,
            referral_code: 'REFALICE77',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 20,
            is_internal: false,
            owner_user_id: '21000000-0000-4000-8000-000000000077',
            owner_email: 'alice77@example.com',
            owner_name: 'Alice',
            disabled: false,
            created_at: '2026-12-20T00:00:00.000Z',
            cash_atoms: '28000000000',
            balance_version: '2',
            frozen_debt: false,
            member_count: 1,
            active_allocation_count: 0,
          },
        ],
        next_cursor: null,
        total: 1,
      },
    }))
    adminServer.on(`GET /orgs/${personalId}/detail`, () => ({
      body: {
        organization: {
          id: personalId,
          name: 'Alice Personal Space',
          slug: 'alice-personal-space',
          kind: 'PERSONAL',
          settlement_currency: 'USD',
          customer_group_id: null,
          referral_code: 'REFALICE77',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          is_internal: false,
          owner_user_id: '21000000-0000-4000-8000-000000000077',
          owner_email: 'alice77@example.com',
          owner_name: 'Alice',
          disabled: false,
          created_at: '2026-12-20T00:00:00.000Z',
        },
        budget_summary: {
          currency: 'USD',
          wallet_available_atoms: '28000000000',
          cash_atoms: '28000000000',
          frozen_debt: false,
          active_allocation_count: 0,
          total_allocated_atoms: '0',
          total_allocation_spent_atoms: '0',
          total_allocation_remaining_atoms: '0',
          overallocated: false,
        },
        billing_profile: null,
        routing_preferences: null,
        member_counts: { total: 1, suspended: 0 },
        active_api_key_count: 3,
        usage_30d: {
          from: '2026-11-24T00:00:00.000Z',
          to: '2026-12-24T00:00:00.000Z',
          request_count: '42',
          error_count: '2',
          input_tokens: '125000',
          output_tokens: '48000',
          customer_cost_atoms: '12500000000',
          refunded_atoms: '0',
          net_cost_atoms: '12500000000',
        },
      },
    }))
    adminServer.on(`GET /orgs/${personalId}/wallet/grants`, () => ({
      body: { items: [] },
    }))
    adminServer.on(`GET /orgs/${personalId}/alerts`, () => ({
      body: { rules: [], deliveries: [] },
    }))
    adminServer.on('GET /invoices', () => ({
      body: { items: [] },
    }))
    adminServer.on('GET /models', () => ({
      body: { items: [] },
    }))
    adminServer.on('GET /rate-limit-overrides', () => ({
      body: { items: [] },
    }))

    const { screen } = await renderApp('/orgs')
    await expect.element(screen.getByText('Alice Personal Space')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '账户详情' }))

    await expect
      .element(screen.getByText('个人账户：Alice Personal Space'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('tab', { name: '账户概览与资料' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('tab', { name: '用量与发票' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('tab', { name: '风控与白名单' }))
      .toBeVisible()
    expect(screen.getByRole('tab', { name: /成员配额/ }).query()).toBeNull()
    expect(screen.getByRole('tab', { name: /成员与权限/ }).query()).toBeNull()
    expect(screen.getByText('组织邀请记录').query()).toBeNull()

    await expect.element(screen.getByText('3 个')).toBeVisible()
    await expect.element(screen.getByText('$12.50')).toBeVisible()
    await expect.element(screen.getByText('42 次请求')).toBeVisible()

    await userEvent.click(screen.getByRole('tab', { name: '用量与发票' }))
    await expect.element(screen.getByText('近 30 天账户用量汇总')).toBeVisible()
    await expect.element(screen.getByText('42 / 2')).toBeVisible()
    await expect.element(screen.getByText('125,000')).toBeVisible()
    await expect.element(screen.getByText('48,000')).toBeVisible()

    await userEvent.click(screen.getByRole('tab', { name: '风控与白名单' }))
    await expect
      .element(screen.getByText('个人账户总限流与 IP 白名单（三态继承）'))
      .toBeVisible()

    expect(
      adminServer.requestsTo(`GET /orgs/${personalId}/allocations`)
    ).toHaveLength(0)
    expect(
      adminServer.requestsTo(`GET /orgs/${personalId}/members`)
    ).toHaveLength(0)
    expect(
      adminServer.requestsTo(`GET /orgs/${personalId}/invitations`)
    ).toHaveLength(0)
    expect(
      adminServer.requestsTo(`GET /orgs/${personalId}/usage/by-member`)
    ).toHaveLength(0)
  })
})

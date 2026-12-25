import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('Field trial regressions on /orgs (P1-5, P1-6, P2-5, P2-11, P3-9)', () => {
  const personalOrgId = '44000000-0000-4000-8000-000000000001'
  const teamOrgId = '44000000-0000-4000-8000-000000000002'
  const memberAId = '44000000-0000-4000-8000-000000000101'
  const memberBId = '44000000-0000-4000-8000-000000000102'

  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /models', () => ({ body: { items: [] } }))
    adminServer.on('GET /rate-limit-overrides', () => ({
      body: { items: [] },
    }))
    adminServer.on('GET /invoices', () => ({ body: { items: [] } }))
  })

  it('symptom: P1-5 renders available_atoms with cash+grant+subscription breakdown in /orgs table and both PERSONAL and TEAM detail drawers', async () => {
    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: personalOrgId,
            name: 'Indie Dev',
            slug: 'indie-dev',
            kind: 'PERSONAL',
            settlement_currency: 'USD',
            referral_code: 'INDIE',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 20,
            disabled: false,
            created_at: '2026-12-20T00:00:00.000Z',
            cash_atoms: '1999955900',
            grant_atoms: '1500000000',
            subscription_atoms: '0',
            available_atoms: '3499955900',
            balance_version: '2',
            frozen_debt: false,
          },
          {
            id: teamOrgId,
            name: 'Hyper Team CN',
            slug: 'hyper-cn',
            kind: 'TEAM',
            settlement_currency: 'CNY',
            referral_code: 'HYPER',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 100,
            allow_member_key_creation: true,
            disabled: false,
            created_at: '2026-12-21T00:00:00.000Z',
            cash_atoms: '100000000000',
            grant_atoms: '25000000000',
            subscription_atoms: '50000000000',
            available_atoms: '175000000000',
            balance_version: '5',
            frozen_debt: false,
            member_count: 2,
            active_allocation_count: 1,
          },
        ],
        next_cursor: null,
        total: 2,
      },
    }))
    adminServer.on(`GET /orgs/${personalOrgId}/detail`, () => ({
      body: {
        organization: {
          id: personalOrgId,
          name: 'Indie Dev',
          slug: 'indie-dev',
          kind: 'PERSONAL',
          settlement_currency: 'USD',
          referral_code: 'INDIE',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          disabled: false,
          created_at: '2026-12-20T00:00:00.000Z',
        },
        budget_summary: {
          currency: 'USD',
          wallet_available_atoms: '3499955900',
          cash_atoms: '1999955900',
          grant_atoms: '1500000000',
          subscription_atoms: '0',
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
        active_api_key_count: 1,
      },
    }))
    adminServer.on(`GET /orgs/${personalOrgId}/wallet/grants`, () => ({
      body: { items: [] },
    }))
    adminServer.on(`GET /orgs/${personalOrgId}/alerts`, () => ({
      body: { rules: [], deliveries: [] },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/members`, () => ({
      body: { items: [], org_level_api_key_count: 0 },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/allocations`, () => ({
      body: {
        items: [],
        budget_summary: {
          currency: 'CNY',
          wallet_available_atoms: '175000000000',
          cash_atoms: '100000000000',
          grant_atoms: '25000000000',
          subscription_atoms: '50000000000',
          frozen_debt: false,
          active_allocation_count: 0,
          total_allocated_atoms: '0',
          total_allocation_spent_atoms: '0',
          total_allocation_remaining_atoms: '0',
          total_allocation_overspent_atoms: '0',
          has_overspent_member: false,
          overallocated: false,
        },
      },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/detail`, () => ({
      body: {
        organization: {
          id: teamOrgId,
          name: 'Hyper Team CN',
          slug: 'hyper-cn',
          kind: 'TEAM',
          settlement_currency: 'CNY',
          referral_code: 'HYPER',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 100,
          allow_member_key_creation: true,
          disabled: false,
          created_at: '2026-12-21T00:00:00.000Z',
        },
        budget_summary: {
          currency: 'CNY',
          wallet_available_atoms: '175000000000',
          cash_atoms: '100000000000',
          grant_atoms: '25000000000',
          subscription_atoms: '50000000000',
          frozen_debt: false,
          active_allocation_count: 0,
          total_allocated_atoms: '0',
          total_allocation_spent_atoms: '0',
          total_allocation_remaining_atoms: '0',
          total_allocation_overspent_atoms: '0',
          has_overspent_member: false,
          overallocated: false,
        },
        billing_profile: null,
        routing_preferences: null,
        member_counts: { total: 2, suspended: 0 },
        active_api_key_count: 0,
        org_level_api_key_count: 0,
      },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/wallet/grants`, () => ({
      body: { items: [] },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/invitations`, () => ({
      body: { items: [] },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/alerts`, () => ({
      body: { rules: [], deliveries: [] },
    }))

    const { screen } = await renderApp('/orgs')
    await expect
      .element(screen.getByText('可用余额 / 状态', { exact: true }))
      .toBeVisible()
    expect(
      screen.getByText('现金余额 / 状态', { exact: true }).query()
    ).toBeNull()
    await expect.element(screen.getByText('$3.4999559')).toBeVisible()
    await expect
      .element(screen.getByText('现金 $1.9999559 · 赠金 $1.50'))
      .toBeVisible()
    await expect.element(screen.getByText('¥175.00')).toBeVisible()
    await expect
      .element(screen.getByText('现金 ¥100.00 · 赠金 ¥25.00 · 订阅 ¥50.00'))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '账户详情' }))
    await expect
      .element(screen.getByText('现金 $1.9999559 + 赠金 $1.50'))
      .toBeVisible()
    expect(screen.getByText('现金 USD').query()).toBeNull()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(screen.getByRole('button', { name: '成员配额' }))
    await expect
      .element(screen.getByText('现金 ¥100.00 + 赠金 ¥25.00 + 订阅 ¥50.00'))
      .toBeVisible()
    expect(screen.getByText('现金 CNY').query()).toBeNull()

    await userEvent.click(screen.getByRole('tab', { name: '组织概览与资料' }))
    await expect
      .element(screen.getByText('现金 ¥100.00 + 赠金 ¥25.00 + 订阅 ¥50.00'))
      .toBeVisible()
    expect(screen.getByText('现金 CNY').query()).toBeNull()
  })

  it('symptom: P2-5, P2-11, P3-9, P1-6 display org-level keys, toggle allow_member_key_creation, render overspend badge and member gateway rejections', async () => {
    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: teamOrgId,
            name: 'Enterprise Team',
            slug: 'ent-team',
            kind: 'TEAM',
            settlement_currency: 'CNY',
            referral_code: 'ENTTEAM',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 100,
            allow_member_key_creation: true,
            disabled: false,
            created_at: '2026-12-21T00:00:00.000Z',
            cash_atoms: '200000000000',
            grant_atoms: '0',
            subscription_atoms: '0',
            available_atoms: '200000000000',
            balance_version: '3',
            frozen_debt: false,
            member_count: 2,
            active_allocation_count: 1,
          },
        ],
        next_cursor: null,
        total: 1,
      },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/members`, () => ({
      body: {
        org_level_api_key_count: 2,
        items: [
          {
            organization_id: teamOrgId,
            user_id: memberAId,
            role: 'OWNER',
            suspended: false,
            email: 'lead@ent.io',
            name: 'Team Lead',
            created_at: '2026-12-20T00:00:00.000Z',
            api_key_count: 1,
            allocation_id: null,
            allocated_atoms: null,
            spent_atoms: null,
            remaining_atoms: null,
            overspent_atoms: null,
            allocation_expires_at: null,
          },
          {
            organization_id: teamOrgId,
            user_id: memberBId,
            role: 'MEMBER',
            suspended: false,
            email: 'dev@ent.io',
            name: 'Backend Dev',
            created_at: '2026-12-21T00:00:00.000Z',
            api_key_count: 2,
            allocation_id: '44000000-0000-4000-8000-000000000201',
            allocated_atoms: '100000000000',
            spent_atoms: '108000000000',
            remaining_atoms: '0',
            overspent_atoms: '8000000000',
            allocation_expires_at: null,
          },
        ],
      },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/allocations`, () => ({
      body: {
        items: [
          {
            id: '44000000-0000-4000-8000-000000000201',
            organization_id: teamOrgId,
            user_id: memberBId,
            user_email: 'dev@ent.io',
            user_name: 'Backend Dev',
            currency: 'CNY',
            allocated_atoms: '100000000000',
            spent_atoms: '108000000000',
            remaining_atoms: '0',
            overspent_atoms: '8000000000',
            expires_at: null,
            revoked_at: null,
            revoked_by_user_id: null,
            reason: 'Monthly dev cap',
            allocation_version: '2',
            created_at: '2026-12-21T00:00:00.000Z',
          },
        ],
        budget_summary: {
          currency: 'CNY',
          wallet_available_atoms: '200000000000',
          cash_atoms: '200000000000',
          grant_atoms: '0',
          subscription_atoms: '0',
          frozen_debt: false,
          active_allocation_count: 1,
          total_allocated_atoms: '100000000000',
          total_allocation_spent_atoms: '108000000000',
          total_allocation_remaining_atoms: '0',
          total_allocation_overspent_atoms: '8000000000',
          has_overspent_member: true,
          overallocated: false,
        },
      },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/detail`, () => ({
      body: {
        organization: {
          id: teamOrgId,
          name: 'Enterprise Team',
          slug: 'ent-team',
          kind: 'TEAM',
          settlement_currency: 'CNY',
          referral_code: 'ENTTEAM',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 100,
          allow_member_key_creation: true,
          disabled: false,
          created_at: '2026-12-21T00:00:00.000Z',
        },
        budget_summary: {
          currency: 'CNY',
          wallet_available_atoms: '200000000000',
          cash_atoms: '200000000000',
          grant_atoms: '0',
          subscription_atoms: '0',
          frozen_debt: false,
          active_allocation_count: 1,
          total_allocated_atoms: '100000000000',
          total_allocation_spent_atoms: '108000000000',
          total_allocation_remaining_atoms: '0',
          total_allocation_overspent_atoms: '8000000000',
          has_overspent_member: true,
          overallocated: false,
        },
        billing_profile: null,
        routing_preferences: null,
        member_counts: { total: 2, suspended: 0 },
        active_api_key_count: 5,
        org_level_api_key_count: 2,
      },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/usage/by-member`, () => ({
      body: {
        from: '2026-11-24T00:00:00.000Z',
        to: '2026-12-24T00:00:00.000Z',
        currency: 'CNY',
        budget_summary: {
          currency: 'CNY',
          wallet_available_atoms: '200000000000',
          cash_atoms: '200000000000',
          grant_atoms: '0',
          subscription_atoms: '0',
          frozen_debt: false,
          active_allocation_count: 1,
          total_allocated_atoms: '100000000000',
          total_allocation_spent_atoms: '108000000000',
          total_allocation_remaining_atoms: '0',
          total_allocation_overspent_atoms: '8000000000',
          has_overspent_member: true,
          overallocated: false,
        },
        totals: {
          request_count: '25',
          error_count: '1',
          gateway_rejected_count: '12',
          input_tokens: '50000',
          output_tokens: '12000',
          customer_cost_atoms: '108000000000',
          refunded_atoms: '0',
          net_cost_atoms: '108000000000',
        },
        items: [
          {
            user_id: memberBId,
            user_email: 'dev@ent.io',
            user_name: 'Backend Dev',
            role: 'MEMBER',
            suspended: false,
            api_key_count: 2,
            request_count: '25',
            error_count: '1',
            gateway_rejected_count: '12',
            input_tokens: '50000',
            output_tokens: '12000',
            net_cost_atoms: '108000000000',
            allocated_atoms: '100000000000',
            allocation_spent_atoms: '108000000000',
            allocation_remaining_atoms: '0',
            allocation_overspent_atoms: '8000000000',
          },
        ],
      },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/wallet/grants`, () => ({
      body: { items: [] },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/invitations`, () => ({
      body: { items: [] },
    }))
    adminServer.on(`GET /orgs/${teamOrgId}/alerts`, () => ({
      body: { rules: [], deliveries: [] },
    }))
    adminServer.on(`PATCH /orgs/${teamOrgId}`, ({ body }) => ({
      body: {
        organization: {
          id: teamOrgId,
          ...(body as Record<string, unknown>),
        },
      },
    }))

    const { screen } = await renderApp('/orgs')
    await userEvent.click(screen.getByRole('button', { name: '成员配额' }))

    await expect.element(screen.getByText('存在成员子配额超支')).toBeVisible()
    await expect
      .element(screen.getByText('已超支 +¥8.00 (108.0%)'))
      .toBeVisible()
    await expect.element(screen.getByText(/\(108\.0%\)/).first()).toBeVisible()
    expect(screen.getByText('余 ¥0.00').query()).toBeNull()
    const progressBar = screen.getByRole('progressbar', {
      name: '成员配额使用率 108.0%',
    })
    expect(progressBar.element().getAttribute('aria-valuenow')).toBe('100')

    await userEvent.click(screen.getByRole('tab', { name: /成员与权限/ }))
    await expect
      .element(screen.getByText('组织级密钥（未绑定成员）：2 个'))
      .toBeVisible()
    await expect
      .element(screen.getByText('活跃密钥合计 5 个（成员名下 3 + 组织级 2）'))
      .toBeVisible()
    await expect
      .element(screen.getByText('已超支 +¥8.00 (108.0%)'))
      .toBeVisible()
    const allKeysLink = screen.getByRole('link', { name: '查看全部 API Keys' })
    expect(allKeysLink.element().getAttribute('href')).toContain(
      `/api-keys?organization_id=${teamOrgId}`
    )

    await userEvent.click(screen.getByRole('tab', { name: '组织概览与资料' }))
    await expect
      .element(screen.getByText('合计 5 个（组织级未绑定成员：2 个）'))
      .toBeVisible()

    await userEvent.click(screen.getByRole('tab', { name: '成员用量与发票' }))
    await expect.element(screen.getByText('+12 拦截')).toBeVisible()
    await expect.element(screen.getByText('网关拦截合计 12')).toBeVisible()
    await expect
      .element(screen.getByText('已超支 +¥8.00 (108.0%)'))
      .toBeVisible()

    await userEvent.click(screen.getByRole('tab', { name: '风控与白名单' }))
    const allowKeySwitch = screen.getByRole('switch', {
      name: '允许普通成员自主创建 API Key',
    })
    await expect.element(allowKeySwitch).toBeChecked()
    await userEvent.click(allowKeySwitch)
    await expect.element(allowKeySwitch).not.toBeChecked()
    await userEvent.click(
      screen.getByRole('button', { name: '保存组织风控配置' })
    )
    await vi.waitFor(() =>
      expect(adminServer.requestsTo(`PATCH /orgs/${teamOrgId}`)).toHaveLength(1)
    )
    expect(
      adminServer.requestsTo(`PATCH /orgs/${teamOrgId}`)[0]?.body
    ).toMatchObject({
      allow_member_key_creation: false,
    })
  })
})

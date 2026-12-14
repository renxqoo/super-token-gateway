import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { navGroups } from '../data/nav-groups'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

function stubEmptyEndpoints() {
  for (const path of [
    '/users',
    '/user-invitations',
    '/orgs',
    '/enterprise-applications',
    '/enterprise-openings',
    '/finance/enterprise-overruns',
    '/billing-accounts',
    '/api-keys',
    '/upstream-accounts',
    '/channels',
    '/models',
    '/routes',
    '/releases',
    '/plugins',
    '/pricing-templates',
    '/pricing-modifiers',
    '/pricing-overrides',
    '/currencies',
    '/fx-rates',
    '/finance/charges',
    '/finance/transactions',
    '/finance/holds',
    '/finance/async-tasks',
    '/finance/ledger-entries',
    '/finance/reconciliation/cases',
    '/finance/reconciliation/budgets',
    '/finance/reconciliation/policies',
    '/finance/point-orders',
    '/finance/point-packages',
    '/finance/point-anchors',
    '/audit-logs',
    '/request-logs',
    '/usage-monitor/findings',
    '/sync/pending',
    '/system-settings',
    '/invoices',
    '/support/tickets',
  ]) {
    adminServer.on('GET ' + path, () => ({
      body: { items: [], total: 0, limit: 20, offset: 0 },
    }))
  }
  adminServer.on('GET /overview/action-items', () => ({
    body: {
      pending_enterprise_apps: 0,
      point_orders_attention: 0,
      reconciliation_pending: 0,
      supplier_overruns_pending: 0,
      sync_failures: 0,
      sync_pending: 0,
      usage_projection_latest_at: null,
    },
  }))
  adminServer.on('GET /finance/credit-policy/defaults', () => ({
    body: { items: [] },
  }))
  adminServer.on('GET /sync/organizations', () => ({ body: { pending: 0 } }))
  adminServer.on('GET /gateway/health', () => ({ body: { ok: true } }))
  adminServer.on('GET /channels/health/summary', () => ({
    body: {
      window: '1h',
      since: '2026-12-08T12:00:00.000Z',
      total_channels: 0,
      overall: {
        attempts_total: 0,
        success_total: 0,
        complete_deliveries: 0,
        success_rate: null,
        complete_rate: null,
        ttft_p50_ms: null,
        ttft_p95_ms: null,
        ttft_p99_ms: null,
        avg_tps: null,
        failover_out_total: 0,
        failover_in_success_total: 0,
        in_place_cache_retries: 0,
        ambiguous_retry_blocked: 0,
        margin_guard_blocked: 0,
        subsidy_loss_atoms: '0',
        subsidy_loss_by_currency: {},
        failures: {
          connect_error: 0,
          supplier_funding_failed: 0,
          upstream_quota_depleted: 0,
          auth_error: 0,
          rate_limited_429: 0,
          channel_saturated: 0,
          upstream_5xx: 0,
          logical_stream_error: 0,
          first_content_timeout: 0,
          stream_interrupted: 0,
          client_error: 0,
          client_aborted: 0,
        },
      },
      summary_counts: {
        healthy: 0,
        degraded: 0,
        open: 0,
        cooldown: 0,
        slow_start: 0,
        drained: 0,
        deweighted: 0,
        disabled: 0,
      },
      channels: [],
      nodes: [],
    },
  }))
}

describe('Admin 6-domain 20-page enterprise IA', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    stubEmptyEndpoints()
  })

  it('organizes sidebar navigation into 6 domains and 20 flat pages without 3-level nesting', () => {
    expect(navGroups.map((g) => g.title)).toEqual([
      '工作台',
      '客户与组织',
      '供给与模型',
      '定价与商业化',
      '财务与对账',
      '运维与审计',
    ])
    const allItems = navGroups.flatMap((g) => g.items)
    expect(allItems).toHaveLength(23)
    expect(allItems).toContainEqual(
      expect.objectContaining({ url: '/finance/transfers' })
    )
    expect(allItems).toContainEqual(
      expect.objectContaining({ url: '/finance/invoices' })
    )
    expect(allItems).toContainEqual(
      expect.objectContaining({ url: '/support' })
    )
    expect(allItems).toContainEqual(
      expect.objectContaining({ url: '/ops/settings' })
    )
    expect(allItems.every((item) => !item.items && Boolean(item.url))).toBe(
      true
    )
    const urls = allItems.map((item) => item.url)
    expect(urls).not.toContain('/account')
    expect(urls).not.toContain('/requests')
    expect(urls).not.toContain('/pricing/templates')
  })

  it.each([
    ['/invitations', '/users', { tab: 'invitations' }],
    ['/enterprise-applications', '/organizations', { tab: 'applications' }],
    ['/enterprise-openings', '/organizations', { tab: 'openings' }],
    ['/enterprise-overruns', '/finance/reconciliation', { tab: 'overruns' }],
    ['/enterprise-operations', '/organizations', {}],
    [
      '/model-routes?model_name=gpt-4o',
      '/models',
      { tab: 'routes', model_name: 'gpt-4o' },
    ],
    [
      '/route-releases?model=gpt-4o&release=rel-1',
      '/models',
      { tab: 'releases', model: 'gpt-4o', release: 'rel-1' },
    ],
    ['/model-onboarding', '/models/onboarding', {}],
    ['/plugin-center', '/plugins', {}],
    ['/plugin-releases', '/plugins', { tab: 'releases' }],
    ['/pricing-templates', '/pricing/rules', { tab: 'templates' }],
    ['/pricing/templates', '/pricing/rules', { tab: 'templates' }],
    ['/pricing-modifiers', '/pricing/rules', { tab: 'modifiers' }],
    ['/pricing-overrides', '/pricing/rules', { tab: 'overrides' }],
    ['/points/products?tab=anchors', '/pricing/points', { tab: 'anchors' }],
    ['/points', '/finance/points', {}],
    ['/points/orders', '/finance/points', {}],
    ['/points/sales', '/finance/points', { tab: 'sales' }],
    ['/currencies', '/pricing/fx', { tab: 'currencies' }],
    ['/fx-rates', '/pricing/fx', {}],
    [
      '/charges?page=2&request_id=req-1&outcome=FAILED',
      '/finance/flows',
      { page: 2, request_id: 'req-1', outcome: 'FAILED' },
    ],
    [
      '/transactions?entity_id=ent-1',
      '/finance/flows',
      { tab: 'transactions', entity_id: 'ent-1' },
    ],
    ['/holds', '/finance/ledger', {}],
    [
      '/async-tasks?status=RUNNING&refund_eligibility=ELIGIBLE',
      '/ops/requests',
      { tab: 'async-tasks', status: 'RUNNING', refund_eligibility: 'ELIGIBLE' },
    ],
    [
      '/ledger-entries?entity_id=ent-2',
      '/finance/ledger',
      { tab: 'entries', entity_id: 'ent-2' },
    ],
    ['/credit-policy', '/billing-accounts', { tab: 'credit-policy' }],
    ['/reconciliation', '/finance/reconciliation', {}],
    ['/channel-health', '/ops/health', {}],
    [
      '/usage-monitor?disposition=OPEN',
      '/ops/health',
      { tab: 'usage-monitor', disposition: 'OPEN' },
    ],
    ['/sync', '/ops/health', { tab: 'sync' }],
    ['/users?is_platform_admin=true', '/users', { is_platform_admin: 'true' }],
    ['/requests', '/ops/requests', {}],
    ['/request-logs', '/ops/requests', {}],
    ['/playground', '/ops/requests', { tab: 'playground' }],
    ['/provider-preview', '/ops/requests', { tab: 'provider-preview' }],
    ['/audit-logs', '/ops/audit-logs', {}],
  ] as const)(
    'redirects legacy %s to %s with expected search params',
    async (legacyPath, targetPath, expectedSearch) => {
      const { router } = await renderApp(legacyPath)
      expect(router.state.location.pathname).toBe(targetPath)
      for (const [key, value] of Object.entries(expectedSearch)) {
        expect(
          (router.state.location.search as Record<string, unknown>)[key]
        ).toBe(value)
      }
    }
  )

  it.each([20, 50, 100])(
    'preserves a legacy transaction link through pagination with pageSize %i',
    async (pageSize) => {
      const from = '2026-11-01T06:30:45.123Z'
      const query = new URLSearchParams({
        page: '3',
        pageSize: String(pageSize),
        side: 'SUPPLIER',
        currency: 'USD',
        from,
      })
      const { screen, router } = await renderApp(`/transactions?${query}`)
      expect(router.state.location.pathname).toBe('/finance/flows')
      await expect
        .element(screen.getByRole('tabpanel', { name: '资金流水' }))
        .toBeVisible()
      await vi.waitFor(() =>
        expect(
          adminServer.requestsTo('GET /finance/transactions')
        ).toHaveLength(1)
      )
      expect(
        adminServer.requestsTo('GET /finance/transactions')[0]?.params
      ).toMatchObject({
        side: 'SUPPLIER',
        currency: 'USD',
        from,
        limit: pageSize + 1,
        offset: 2 * pageSize,
      })
    }
  )

  it.each([
    ['2.0', '5e1', 50, 50],
    ['3e0', '2e1', 20, 40],
    ['9007199254740993', '9e20', 20, 0],
  ])(
    'keeps legacy transaction pagination for page %s and pageSize %s',
    async (page, pageSize, expectedPageSize, offset) => {
      await renderApp(`/transactions?page=${page}&pageSize=${pageSize}`)
      await expect
        .poll(() => adminServer.requestsTo('GET /finance/transactions').length)
        .toBe(1)
      expect(
        adminServer.requestsTo('GET /finance/transactions')[0]?.params
      ).toMatchObject({ limit: expectedPageSize + 1, offset })
    }
  )

  it.each([
    ['2026-12-01T00:00:00.123Z', '2026-12-06T00:00:00.987Z'],
    ['2026-11-01T06:30:45.123Z', '2026-11-02T07:30:45.987Z'],
  ])(
    'symptom: applying transaction filters changes the existing %s to %s window',
    async (from, to) => {
      const query = new URLSearchParams({ tab: 'transactions', from, to })
      const { screen, router } = await renderApp(`/finance/flows?${query}`)
      await screen.getByRole('button', { name: '查询' }).click()
      expect(router.state.location.search).toMatchObject({ from, to })
    }
  )

  it.each([
    '9007199254740993',
    '1e3',
    '1.00',
    'null',
    'false',
    '0',
    '00042',
    '[123]',
  ])(
    'symptom: a user-search link changes literal input %s before requesting the directory',
    async (term) => {
      const search = new URLSearchParams({
        search: term,
        page: '2',
        pageSize: '50',
      })
      const { screen, router } = await renderApp(`/users?${search}`)
      await expect
        .poll(() => adminServer.requestsTo('GET /users').length)
        .toBe(1)
      expect(adminServer.requestsTo('GET /users')[0]?.params).toMatchObject({
        search: term,
        limit: 51,
        offset: 50,
      })
      await expect
        .element(screen.getByLabelText('关键词（姓名/邮箱）'))
        .toHaveValue(term)
      expect(router.state.location.search).toMatchObject({
        search: term,
        page: 2,
        pageSize: 50,
      })
    }
  )

  it('hides migration tab on personal and managed enterprise orgs and shows it only for legacy non-managed enterprises', async () => {
    const personalId = '77777777-7777-4777-8777-777777777701'
    const managedEnterpriseId = '77777777-7777-4777-8777-777777777702'
    const legacyEnterpriseId = '77777777-7777-4777-8777-777777777703'
    adminServer.on(`GET /orgs/${personalId}`, () => ({
      body: {
        id: personalId,
        slug: 'p-org',
        name: 'Personal Org',
        kind: 'PERSONAL',
        status: 'ACTIVE',
        owner_user_id: 'u-1',
        inference_sync_pending: false,
        member_count: 1,
        billing_account_count: 1,
        enterprise_managed: false,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
        billing_accounts: [],
      },
    }))
    adminServer.on(`GET /orgs/${managedEnterpriseId}`, () => ({
      body: {
        id: managedEnterpriseId,
        slug: 'e-managed-org',
        name: 'Managed Enterprise Org',
        kind: 'ENTERPRISE',
        status: 'ACTIVE',
        owner_user_id: 'u-2',
        inference_sync_pending: false,
        member_count: 2,
        billing_account_count: 1,
        enterprise_managed: true,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
        billing_accounts: [
          {
            id: 'ba-managed',
            name: 'Enterprise USD',
            currency: 'USD',
            enabled: true,
            enterprise_managed: true,
          },
        ],
      },
    }))
    adminServer.on(`GET /orgs/${legacyEnterpriseId}`, () => ({
      body: {
        id: legacyEnterpriseId,
        slug: 'e-legacy-org',
        name: 'Legacy Enterprise Org',
        kind: 'ENTERPRISE',
        status: 'ACTIVE',
        owner_user_id: 'u-3',
        inference_sync_pending: false,
        member_count: 2,
        billing_account_count: 1,
        enterprise_managed: false,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
        billing_accounts: [
          {
            id: 'ba-legacy',
            name: 'Legacy Enterprise USD',
            currency: 'USD',
            enabled: true,
            enterprise_managed: false,
          },
        ],
      },
    }))

    const { screen, router } = await renderApp(`/organizations/${personalId}`)
    await expect
      .element(screen.getByRole('tab', { name: '概览与状态' }))
      .toBeVisible()
    expect(screen.getByRole('tab', { name: '企业迁移' }).query()).toBeNull()

    await router.navigate({
      to: '/organizations/$orgId',
      params: { orgId: managedEnterpriseId },
    })
    await expect
      .element(screen.getByText('Managed Enterprise Org（企业）'))
      .toBeVisible()
    expect(screen.getByRole('tab', { name: '企业迁移' }).query()).toBeNull()

    await router.navigate({
      to: '/organizations/$orgId',
      params: { orgId: legacyEnterpriseId },
    })
    await expect
      .element(screen.getByRole('tab', { name: '企业迁移' }))
      .toBeVisible()
  })

  it('filters reconciliation cases by ?filter=overrun and displays enriched account name and currency', async () => {
    const allCases = [
      {
        request_id: 'req-overrun-1234',
        billing_account_id: 'ba-1',
        billing_account_name: '星河企业美元账户',
        currency: 'USD',
        model: 'gpt-5',
        operation: 'chat',
        state: 'SETTLED',
        created_at: '2026-12-09T00:00:00.000Z',
        held_atoms: '600000000000000000',
        supplier_holds: [
          {
            attempt_id: 'att-1',
            account_id: 'up-1',
            account_name: 'OpenAI 主账户',
            channel_id: 'ch-1',
            channel_name: 'OpenAI 直连',
            currency: 'USD',
            held_atoms: '500000000000000000',
            state: 'SETTLED',
            overrun: {
              state: 'PENDING',
              supplier_cost_atoms: '800000000000000000',
              excess_atoms: '300000000000000000',
            },
          },
        ],
        waived_at: null,
        receipts: [],
      },
      {
        request_id: 'req-unknown-5678',
        billing_account_id: 'ba-2',
        billing_account_name: '个人人民币账户',
        currency: 'CNY',
        model: 'gpt-4o',
        operation: 'chat',
        state: 'UNKNOWN',
        created_at: '2026-12-09T00:00:00.000Z',
        held_atoms: '1000000000000000000',
        supplier_holds: [],
        waived_at: null,
        receipts: [],
      },
    ]
    adminServer.on('GET /finance/reconciliation/cases', ({ params }) => {
      const filtered =
        params.filter === 'overrun'
          ? allCases.filter((item) =>
              item.supplier_holds.some((h) => h.overrun?.state === 'PENDING')
            )
          : allCases
      return {
        body: {
          data: filtered,
          total: filtered.length,
          limit: 20,
          offset: 0,
          counts: { total: 2, unknown: 1, overrun: 1, review: 0, released: 0 },
        },
      }
    })

    const { screen } = await renderApp('/finance/reconciliation?filter=overrun')
    await expect
      .element(screen.getByText('星河企业美元账户（USD）'))
      .toBeVisible()
    for (const amount of [
      /客户预扣：\s*0\.60\s*USD/,
      /上游预扣：\s*0\.50\s*USD/,
      /上游入账：\s*0\.80\s*USD/,
      /上游超出：\s*0\.30\s*USD/,
    ]) {
      await expect.element(screen.getByText(amount)).toBeVisible()
    }
    expect(screen.getByText('个人人民币账户（CNY）').query()).toBeNull()
    expect(
      adminServer
        .requestsTo('GET /finance/reconciliation/cases')
        .some((req) => req.params.filter === 'overrun')
    ).toBe(true)
    await expect
      .element(screen.getByRole('tab', { name: '企业超额' }))
      .toBeVisible()
  })

  it('allows resetting another active user password from UsersPage while hiding credit tab on enterprise wallets and showing depleted allocations', async () => {
    const targetUserId = '99999999-9999-4999-8999-999999999901'
    adminServer.on('GET /users', () => ({
      body: {
        items: [
          {
            id: targetUserId,
            email: 'member@example.test',
            display_name: '测试客户',
            is_platform_admin: false,
            status: 'ACTIVE',
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
        total: 1,
      },
    }))
    adminServer.on(`POST /users/${targetUserId}/reset-password`, () => ({
      body: { ok: true, id: targetUserId },
    }))

    const { screen, router } = await renderApp('/users')
    await expect.element(screen.getByText('测试客户')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重置密码' }))
    await userEvent.fill(
      screen.getByLabelText('新密码', { exact: true }),
      'AdminReset!2026'
    )
    await userEvent.fill(
      screen.getByLabelText('确认新密码', { exact: true }),
      'AdminReset!2026'
    )
    await userEvent.click(screen.getByRole('button', { name: '确认重置' }))
    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(`POST /users/${targetUserId}/reset-password`)
      ).toHaveLength(1)
    )

    const entAcct = '50000000-0000-4000-8000-000000000088'
    adminServer.on(`GET /finance/billing-accounts/${entAcct}/wallet`, () => ({
      body: {
        billing_account_id: entAcct,
        synced: true,
        currency: 'USD',
        policy: 'GIFT_FIRST',
        credit_policy_version: '1',
        manual_frozen: false,
        evidence_disputed: false,
        freeze_reason: null,
        available_atoms: '0',
        reserved_atoms: '0',
        spent_atoms: '2000000000000000000',
        expired_atoms: '0',
        debt_atoms: '0',
        credit_limit_atoms: '0',
        credit_reserved_atoms: '0',
        enterprise_managed: true,
        assignable_atoms: '1000000000000000000',
        member_available_atoms: '0',
        enterprise_total_available_atoms: '1000000000000000000',
        lots: [],
      },
    }))
    adminServer.on(
      `GET /finance/billing-accounts/${entAcct}/member-allocations`,
      () => ({
        body: {
          currency: 'USD',
          total: 1,
          items: [
            {
              id: 'alloc-depleted',
              member_id: '40000000-0000-4000-8000-000000000088',
              member_display_name: '测试客户',
              member_email: 'member@example.test',
              amount_atoms: '2000000000000000000',
              available_atoms: '0',
              reserved_atoms: '0',
              spent_atoms: '2000000000000000000',
              status: 'ACTIVE',
              expires_at: null,
              created_at: '2026-12-01T00:00:00.000Z',
              reason: '一次性额',
            },
          ],
        },
      })
    )
    await router.navigate({
      to: '/billing-accounts/$accountId',
      params: { accountId: entAcct },
    })
    await expect
      .element(screen.getByRole('button', { name: '扣款顺序' }))
      .toBeVisible()
    expect(screen.getByRole('tab', { name: '信用策略' }).query()).toBeNull()
    await userEvent.click(screen.getByRole('tab', { name: '成员额度分配' }))
    await expect.element(screen.getByText('已用完')).toBeVisible()

    adminServer.on('GET /plugins/builtins', () => ({
      body: {
        items: [
          {
            name: 'pii-guard',
            version: '1.0.0',
            capability: 'CONTENT',
            description: '内置脱敏',
          },
        ],
      },
    }))
    await router.navigate({ to: '/plugins' })
    await userEvent.click(screen.getByRole('button', { name: '可安装内置' }))
    await expect.element(screen.getByText('pii-guard')).toBeVisible()
  })
})

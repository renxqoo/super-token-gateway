import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
    expect(allItems).toHaveLength(20)
    expect(allItems.every((item) => !item.items && Boolean(item.url))).toBe(
      true
    )
    const urls = allItems.map((item) => item.url)
    expect(urls).not.toContain('/account')
    expect(urls).not.toContain('/requests')
  })

  it.each([
    ['/invitations', '/users', { tab: 'invitations' }],
    ['/enterprise-applications', '/organizations', { tab: 'applications' }],
    ['/enterprise-openings', '/organizations', { tab: 'openings' }],
    ['/enterprise-overruns', '/organizations', { tab: 'overruns' }],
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
    ['/pricing-templates', '/pricing/templates', {}],
    ['/pricing-modifiers', '/pricing/rules', {}],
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
      '/finance/ledger',
      { tab: 'async-tasks', status: 'RUNNING', refund_eligibility: 'ELIGIBLE' },
    ],
    [
      '/ledger-entries?entity_id=ent-2',
      '/finance/ledger',
      { tab: 'entries', entity_id: 'ent-2' },
    ],
    ['/credit-policy', '/finance/reconciliation', { tab: 'credit-policy' }],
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

  it('hides migration tab on personal org detail page and shows it on enterprise org detail page', async () => {
    const personalId = '77777777-7777-4777-8777-777777777701'
    const enterpriseId = '77777777-7777-4777-8777-777777777702'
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
        members: [],
        billing_accounts: [],
      },
    }))
    adminServer.on(`GET /orgs/${enterpriseId}`, () => ({
      body: {
        id: enterpriseId,
        slug: 'e-org',
        name: 'Enterprise Org',
        kind: 'ENTERPRISE',
        status: 'ACTIVE',
        owner_user_id: 'u-2',
        inference_sync_pending: false,
        member_count: 2,
        billing_account_count: 1,
        enterprise_managed: true,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
        members: [],
        billing_accounts: [],
      },
    }))

    const personal = await renderApp(`/organizations/${personalId}`)
    await expect
      .element(personal.screen.getByRole('tab', { name: '概览与状态' }))
      .toBeVisible()
    expect(
      personal.screen.getByRole('tab', { name: '企业迁移' }).query()
    ).toBeNull()

    const enterprise = await renderApp(`/organizations/${enterpriseId}`)
    await expect
      .element(enterprise.screen.getByRole('tab', { name: '企业迁移' }))
      .toBeVisible()
  })
})

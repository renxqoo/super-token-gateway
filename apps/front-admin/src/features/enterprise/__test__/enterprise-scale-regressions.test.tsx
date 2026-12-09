import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const orgId = '10000000-0000-4000-8000-000000000101'
const acctId = '20000000-0000-4000-8000-000000000201'

describe('front-admin enterprise scale regressions', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('shows per-member quota amounts in the organization table and switches the billing scope', async () => {
    const alternate = '20000000-0000-4000-8000-000000000231'
    adminServer.on(`GET /orgs/${orgId}`, () => ({
      body: {
        id: orgId,
        name: '额度核对企业',
        kind: 'ENTERPRISE',
        member_count: 1,
        billing_accounts: [
          {
            id: acctId,
            name: '积分钱包',
            enterprise_managed: true,
            enabled: true,
            currency: 'POINTS',
          },
          {
            id: alternate,
            name: '美元钱包',
            enterprise_managed: true,
            enabled: true,
            currency: 'USD',
          },
        ],
      },
    }))
    adminServer.on(`GET /orgs/${orgId}/members`, ({ params }) => {
      const isPoints = params.billing_account_id === acctId
      const isUsd = params.billing_account_id === alternate
      if (!isPoints && !isUsd) {
        return { status: 400, body: { error: { message: '缺少计费账户' } } }
      }
      return {
        body: {
          quota_currency: isPoints ? 'POINTS' : 'USD',
          total: 1,
          items: [
            {
              user_id: '30000000-0000-4000-8000-000000000077',
              member_id: '40000000-0000-4000-8000-000000000088',
              display_name: '额度测试成员',
              email: 'quota-member@example.test',
              role: 'DEVELOPER',
              joined_at: '2026-12-09T00:00:00Z',
              quota: {
                available_atoms: isPoints
                  ? '37000000000000000000'
                  : '6000000000000000000',
                spent_atoms: isPoints
                  ? '8000000000000000000'
                  : '2000000000000000000',
                total_granted_atoms: isPoints
                  ? '60000000000000000000'
                  : '12000000000000000000',
              },
            },
          ],
        },
      }
    })

    const { screen } = await renderApp(`/organizations/${orgId}?tab=members`)
    await expect
      .element(screen.getByText('成员额度', { exact: true }))
      .toBeInTheDocument()
    const member = screen.getByRole('row', { name: /额度测试成员/ })
    await expect.element(member).toHaveTextContent(/可用\s*37\.00\s*积分/)
    await expect.element(member).toHaveTextContent(/已用\s*8\.00\s*积分/)
    await expect.element(member).toHaveTextContent(/总额度\s*60\.00\s*积分/)
    await userEvent.click(
      screen.getByRole('combobox', { name: '额度计费账户' })
    )
    await userEvent.click(
      screen.getByRole('option', { name: '美元钱包（USD）' })
    )
    await expect.element(member).toHaveTextContent(/可用\s*6\.00\s*USD/)
    await expect.element(member).toHaveTextContent(/已用\s*2\.00\s*USD/)
    await expect.element(member).toHaveTextContent(/总额度\s*12\.00\s*USD/)
  })

  it('symptom: OrganizationDirectory hid enterprises behind personal workspaces and lacked pagination', async () => {
    adminServer.on('GET /orgs', ({ params }) => {
      const offset = Number(params.offset ?? 0)
      if (params.kind === 'ENTERPRISE') {
        return {
          body: {
            items: [
              {
                id:
                  offset === 0 ? orgId : '10000000-0000-4000-8000-000000000102',
                slug: offset === 0 ? 'ent-page-1' : 'ent-page-2',
                name: offset === 0 ? '云帆数据企业01' : '云帆数据企业21',
                kind: 'ENTERPRISE',
                status: 'ACTIVE',
                enterprise_managed: true,
                owner_user_id: '30000000-0000-4000-8000-000000000001',
                member_count: 200,
                billing_account_count: 1,
                created_at: '2026-12-01T00:00:00.000Z',
                updated_at: '2026-12-01T00:00:00.000Z',
              },
            ],
            total: 25,
          },
        }
      }
      return {
        body: {
          items: [
            {
              id: '10000000-0000-4000-8000-000000000199',
              slug: 'personal-1',
              name: '个人工作区01',
              kind: 'PERSONAL',
              status: 'ACTIVE',
              enterprise_managed: false,
              owner_user_id: '30000000-0000-4000-8000-000000000099',
              member_count: 1,
              billing_account_count: 0,
              created_at: '2026-12-01T00:00:00.000Z',
              updated_at: '2026-12-01T00:00:00.000Z',
            },
          ],
          total: 1,
        },
      }
    })

    const { screen } = await renderApp('/organizations')
    await expect.element(screen.getByText('云帆数据企业01')).toBeVisible()
    await expect.element(screen.getByText('共 25 条')).toBeVisible()
    expect(adminServer.requestsTo('GET /orgs')[0]?.params).toMatchObject({
      kind: 'ENTERPRISE',
      limit: 20,
      offset: 0,
    })

    await userEvent.click(screen.getByRole('button', { name: '下一页' }))
    await expect.element(screen.getByText('云帆数据企业21')).toBeVisible()
    expect(adminServer.requestsTo('GET /orgs').at(-1)?.params).toMatchObject({
      kind: 'ENTERPRISE',
      offset: 20,
    })
  })

  it('symptom: BillingAccountFilter sent invalid non-UUID text and missed accounts beyond top 100', async () => {
    adminServer.on('GET /billing-accounts', ({ params }) => ({
      body: {
        items:
          params.search === '云帆'
            ? [
                {
                  id: acctId,
                  orgId,
                  name: '云帆数据企业02 CNY',
                  currency: 'CNY',
                  enterpriseManaged: true,
                  enabled: true,
                },
              ]
            : [],
        total: params.search === '云帆' ? 1 : 0,
      },
    }))
    adminServer.on('GET /finance/charges', () => ({
      body: { items: [], total: 0 },
    }))
    adminServer.on('GET /finance/transactions', () => ({
      body: { items: [], total: 0 },
    }))

    const { screen } = await renderApp('/finance/flows')
    await userEvent.click(screen.getByRole('button', { name: /计费账户/ }))
    const searchInput = screen.getByPlaceholder('搜索或直接输入')
    await userEvent.fill(searchInput, '云帆')
    await expect
      .element(screen.getByText('云帆数据企业02 CNY（CNY · 企业）'))
      .toBeVisible()
    await expect.element(screen.getByText('使用“云帆”')).not.toBeInTheDocument()
    await userEvent.click(screen.getByText('云帆数据企业02 CNY（CNY · 企业）'))
    await userEvent.click(screen.getByRole('button', { name: '查询' }))
    await expect
      .poll(() =>
        adminServer
          .requestsTo('GET /finance/charges')
          .some((req) => req.params.billing_account_id === acctId)
      )
      .toBe(true)
  })

  it('symptom: enterprise wallet hid pool breakdown and dedicated paginated member allocations tab', async () => {
    adminServer.on(`GET /finance/billing-accounts/${acctId}/wallet`, () => ({
      body: {
        billing_account_id: acctId,
        synced: true,
        currency: 'CNY',
        policy: 'GIFT_FIRST',
        credit_policy_version: '1',
        manual_frozen: false,
        evidence_disputed: false,
        freeze_reason: null,
        enterprise_managed: true,
        enterprise_total_available_atoms: '38500000000000000000000',
        assignable_atoms: '18500000000000000000000',
        member_available_atoms: '20000000000000000000000',
        member_reserved_atoms: '0',
        available_atoms: '18500000000000000000000',
        reserved_atoms: '0',
        spent_atoms: '1500000000000000000000',
        expired_atoms: '0',
        debt_atoms: '0',
        credit_limit_atoms: '0',
        credit_reserved_atoms: '0',
        lots: [
          {
            id: 'lot-cash-1',
            external_ref: 'cash-topup-1',
            kind: 'CASH',
            priority: 100,
            issued_atoms: '35000000000000000000000',
            available_atoms: '15000000000000000000000',
            reserved_atoms: '0',
            spent_atoms: '1500000000000000000000',
            expired_atoms: '0',
            adjusted_atoms: '0',
            expires_at: null,
          },
        ],
      },
    }))
    adminServer.on('GET /billing-accounts', () => ({
      body: {
        items: [
          {
            id: acctId,
            orgId,
            name: '云帆数据企业02',
            currency: 'CNY',
            enterpriseManaged: true,
            enabled: true,
          },
        ],
        total: 1,
      },
    }))
    adminServer.on(
      `GET /finance/billing-accounts/${acctId}/member-allocations`,
      () => ({
        body: {
          currency: 'CNY',
          items: [
            {
              id: 'alloc-1',
              member_id: '40000000-0000-4000-8000-000000000001',
              member_display_name: '研发成员001',
              member_email: 'dev001@yunfan.test',
              amount_atoms: '100000000000000000000',
              available_atoms: '85000000000000000000',
              spent_atoms: '15000000000000000000',
              status: 'ACTIVE',
              expires_at: null,
              created_at: '2026-12-01T00:00:00.000Z',
            },
          ],
          total: 200,
        },
      })
    )

    const { screen } = await renderApp(`/billing-accounts/${acctId}`)
    await expect.element(screen.getByText('企业总可用余额')).toBeVisible()
    await expect.element(screen.getByText(/38,500\.00\s*CNY/)).toBeVisible()
    await expect.element(screen.getByText('企业未分配池')).toBeVisible()
    await expect.element(screen.getByText('成员已分配可用')).toBeVisible()
    await expect
      .element(screen.getByText('企业资金批次（充值与赠金）'))
      .toBeVisible()
    expect(
      adminServer
        .requestsTo('GET /billing-accounts')
        .every((req) => req.params.search === acctId)
    ).toBe(true)

    await userEvent.click(screen.getByRole('tab', { name: '成员额度分配' }))
    await expect.element(screen.getByText('研发成员001')).toBeVisible()
    await expect.element(screen.getByText('共 200 条')).toBeVisible()
  })

  it('symptom: pending sync table lacked entity filter and pagination', async () => {
    adminServer.on('GET /sync/pending', ({ params }) => ({
      body: {
        items: [
          {
            entity_type: params.entity_type ?? 'api_key',
            entity_id: '50000000-0000-4000-8000-000000000001',
            sync_status: 'FAILED',
            desired_revision: 3,
            applied_revision: 2,
            last_sync_error: 'gateway timeout',
            updated_at: '2026-12-08T00:00:00.000Z',
          },
        ],
        total: 42,
      },
    }))

    const { screen } = await renderApp('/ops/health?tab=sync')
    await expect.element(screen.getByText('gateway timeout')).toBeVisible()
    await expect.element(screen.getByText('共 42 条')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '下一页' }))
    await expect
      .poll(() =>
        adminServer
          .requestsTo('GET /sync/pending')
          .some((req) => req.params.offset === 20)
      )
      .toBe(true)
  })

  it('allows platform admins to directly open a points enterprise', async () => {
    const ownerUserId = '30000000-0000-4000-8000-000000000077'
    const pointsAcctId = '20000000-0000-4000-8000-000000000277'
    adminServer.on('GET /orgs', () => ({ body: { items: [], total: 0 } }))
    adminServer.on('GET /currencies', () => ({
      body: {
        items: [
          { code: 'USD', name: '美元', minor_digits: 2 },
          { code: 'CNY', name: '人民币', minor_digits: 2 },
        ],
      },
    }))
    adminServer.on('GET /users', () => ({
      body: {
        items: [
          {
            id: ownerUserId,
            email: 'points-owner@acme.test',
            display_name: '积分企业主',
            status: 'ACTIVE',
            is_platform_admin: false,
          },
        ],
        total: 1,
      },
    }))
    adminServer.on('POST /enterprise-openings', ({ body }) => ({
      status: 201,
      body: {
        ...(body as object),
        status: 'OPEN',
        organization_id: orgId,
        billing_account_id: pointsAcctId,
        created_at: '2026-12-08T00:00:00.000Z',
        decided_at: '2026-12-08T00:00:01.000Z',
      },
    }))
    adminServer.on('GET /enterprise-openings', () => ({
      body: { items: [] },
    }))

    const { screen } = await renderApp('/organizations')
    await userEvent.click(screen.getByRole('button', { name: '平台开通企业' }))
    const sheet = screen.getByRole('dialog', { name: '平台开通企业' })
    await userEvent.fill(sheet.getByLabelText('企业名称'), '积分企业测试')
    await userEvent.click(sheet.getByLabelText('计费单位'))
    await userEvent.click(screen.getByText('积分', { exact: true }))
    await userEvent.fill(sheet.getByLabelText('用途'), '企业积分预付测试')
    await userEvent.click(sheet.getByLabelText('用户'))
    await userEvent.click(
      screen.getByText('积分企业主（points-owner@acme.test）')
    )
    await userEvent.click(sheet.getByRole('button', { name: '开通企业' }))
    await expect
      .poll(() => adminServer.requestsTo('POST /enterprise-openings'))
      .toEqual([
        expect.objectContaining({
          body: expect.objectContaining({
            name: '积分企业测试',
            billing_currency: 'POINTS',
            owner_user_id: ownerUserId,
          }),
        }),
      ])
  })

  it('renders enterprise points wallet with prepaid controls and points batch labels', async () => {
    const pointsAcctId = '20000000-0000-4000-8000-000000000277'
    adminServer.on(
      `GET /finance/billing-accounts/${pointsAcctId}/wallet`,
      () => ({
        body: {
          billing_account_id: pointsAcctId,
          synced: true,
          currency: 'POINTS',
          policy: 'GIFT_FIRST',
          credit_policy_version: '0',
          manual_frozen: false,
          evidence_disputed: false,
          freeze_reason: null,
          enterprise_managed: true,
          enterprise_total_available_atoms: '12000000000000000000000',
          assignable_atoms: '10000000000000000000000',
          member_available_atoms: '2000000000000000000000',
          member_reserved_atoms: '0',
          member_spent_atoms: '500000000000000000000',
          available_atoms: '10000000000000000000000',
          reserved_atoms: '0',
          spent_atoms: '500000000000000000000',
          expired_atoms: '0',
          debt_atoms: '0',
          credit_limit_atoms: '0',
          credit_reserved_atoms: '0',
          lots: [],
        },
      })
    )
    adminServer.on('GET /billing-accounts', () => ({
      body: {
        items: [
          {
            id: pointsAcctId,
            orgId,
            name: '积分企业测试',
            currency: 'POINTS',
            enterpriseManaged: true,
            enabled: true,
          },
        ],
        total: 1,
      },
    }))

    const { screen } = await renderApp(`/billing-accounts/${pointsAcctId}`)
    await expect.element(screen.getByText(/12,000\.00\s*积分/)).toBeVisible()
    await expect
      .element(screen.getByText('企业积分批次（付费积分与赠送积分）'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '发放赠送积分' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '充值' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '信用策略' }))
      .not.toBeInTheDocument()
  })

  it('shows unavailable quota banner and dash cells when quota_unavailable is true', async () => {
    adminServer.on(`GET /orgs/${orgId}`, () => ({
      body: {
        id: orgId,
        name: '降级企业',
        kind: 'ENTERPRISE',
        member_count: 1,
        billing_accounts: [
          {
            id: acctId,
            name: '积分钱包',
            enterprise_managed: true,
            enabled: true,
            currency: 'POINTS',
          },
        ],
      },
    }))
    adminServer.on(`GET /orgs/${orgId}/members`, () => ({
      body: {
        quota_currency: 'POINTS',
        quota_unavailable: true,
        total: 1,
        items: [
          {
            user_id: '30000000-0000-4000-8000-000000000077',
            member_id: '40000000-0000-4000-8000-000000000088',
            display_name: '降级测试成员',
            email: 'degraded-member@example.test',
            role: 'DEVELOPER',
            joined_at: '2026-12-09T00:00:00Z',
          },
        ],
      },
    }))

    const { screen } = await renderApp(`/organizations/${orgId}?tab=members`)
    await expect.element(screen.getByText(/额度暂不可用/)).toBeVisible()
    const row = screen.getByRole('row', { name: /降级测试成员/ })
    await expect.element(row).toHaveTextContent('—')
  })
})

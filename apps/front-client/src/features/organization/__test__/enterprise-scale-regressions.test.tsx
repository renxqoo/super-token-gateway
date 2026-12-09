import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type OrgRole } from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000088'
const acctId = '30000000-0000-4000-8000-000000000088'

function seedEnterprise(role: OrgRole, walletBody?: Record<string, unknown>) {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(orgId, acctId)
  clientServer.on('GET /orgs', () => ({
    body: {
      items: [
        {
          id: orgId,
          slug: 'yunfan-ent-02',
          name: '云帆数据企业02',
          kind: 'ENTERPRISE',
          status: 'ACTIVE',
          role,
          default_billing_account_id: acctId,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${orgId}`, () => ({
    body: {
      id: orgId,
      slug: 'yunfan-ent-02',
      name: '云帆数据企业02',
      kind: 'ENTERPRISE',
      status: 'ACTIVE',
      role,
      default_billing_account_id: acctId,
      created_at: '2026-12-01T00:00:00.000Z',
    },
  }))
  clientServer.on(`GET /orgs/${orgId}/billing-accounts`, () => ({
    body: {
      items: [
        {
          id: acctId,
          orgId,
          name: '云帆企业钱包',
          currency: 'CNY',
          rpm: 1000,
          tpm: 2_000_000,
          concurrency: 50,
          developerKeySpendLimitAtoms: null,
          developerMaxActiveKeys: null,
          enabled: true,
          enterpriseManaged: true,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on(`GET /billing-accounts/${acctId}/wallet`, () => ({
    body: {
      billing_account_id: acctId,
      currency: 'CNY',
      enterprise_managed: true,
      available_atoms: '18500000000000000000000',
      assignable_atoms: '18500000000000000000000',
      member_available_atoms: '19978656000000000000000',
      member_reserved_atoms: '0',
      enterprise_total_available_atoms: '38478656000000000000000',
      self_member_available_atoms: '99733200000000000000',
      self_member_reserved_atoms: '0',
      self_member_spent_atoms: '266800000000000000',
      reserved_atoms: '0',
      spent_atoms: '21344000000000000000',
      lots: [],
      ...walletBody,
    },
  }))
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
})

describe('front-client enterprise scale and RBAC regressions', () => {
  it('symptom: enterprise OWNER overview and header showed aggregate all-member balance instead of personal quota', async () => {
    seedEnterprise('OWNER')
    clientServer.on(`GET /billing-accounts/${acctId}/usage/summary`, () => ({
      body: {
        currency: 'CNY',
        request_count: 10,
        customer_atoms: '21344000000000000000',
        customer_decimal: '21.344',
        input_tokens: 1000,
        output_tokens: 500,
        cached_input_tokens: 0,
        reasoning_tokens: 0,
      },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/usage/timeseries`, () => ({
      body: { granularity: 'hour', currency: 'CNY', items: [] },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/usage/by-model`, () => ({
      body: { currency: 'CNY', items: [] },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/usage/by-key`, () => ({
      body: { currency: 'CNY', items: [] },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/charges`, () => ({
      body: { items: [], total: 0 },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/transactions`, () => ({
      body: { items: [], total: 0 },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}`, () => ({
      body: {
        id: acctId,
        orgId,
        name: '云帆企业钱包',
        currency: 'CNY',
        rpm: 1000,
        tpm: 2_000_000,
        concurrency: 50,
        developerKeySpendLimitAtoms: null,
        developerMaxActiveKeys: null,
        enabled: true,
        enterpriseManaged: true,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/billing-profile`, () => ({
      body: {
        org_id: orgId,
        legal_name: '',
        tax_id: '',
        billing_email: '',
        address_line1: '',
        city: '',
        country: '',
        updated_at: null,
      },
    }))

    const { screen, router } = await renderApp('/')
    await expect
      .element(screen.getByText(/99\.7332\s*CNY/).first())
      .toBeVisible()
    await expect.element(screen.getByText('所有者')).toBeVisible()

    await router.navigate({ to: '/billing' })
    await expect.element(screen.getByText('企业总可用余额')).toBeVisible()
    await expect.element(screen.getByText('企业可分配池')).toBeVisible()
    await expect.element(screen.getByText('全员已分配剩余')).toBeVisible()
    await expect.element(screen.getByText('我的个人额度')).toBeVisible()
  })

  it('symptom: DEVELOPER billing page displayed misleading zero assignable pool and unauthorized tabs', async () => {
    seedEnterprise('DEVELOPER', {
      assignable_atoms: undefined,
      enterprise_total_available_atoms: undefined,
      self_member_available_atoms: undefined,
      member_available_atoms: '88000000000000000000',
    })
    clientServer.on(`GET /billing-accounts/${acctId}`, () => ({ body: {} }))
    clientServer.on(`GET /billing-accounts/${acctId}/charges`, () => ({
      body: { items: [], total: 0 },
    }))

    const { screen } = await renderApp('/billing')
    await expect.element(screen.getByText('我的可用额度')).toBeVisible()
    await expect
      .element(screen.getByText('企业可分配余额'))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('tab', { name: '充值与流水' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('tab', { name: '账户配额设置' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('tab', { name: '发票与账单资料' }))
      .not.toBeInTheDocument()
  })

  it('symptom: enterprise ADMIN saw unauthorized ADMIN/FINANCE role management actions', async () => {
    seedEnterprise('ADMIN')
    clientServer.on(`GET /orgs/${orgId}/members`, () => ({
      body: {
        items: [
          {
            user_id: '70000000-0000-4000-8000-000000000001',
            member_id: '60000000-0000-4000-8000-000000000001',
            email: 'owner@yunfan.test',
            display_name: '企业主',
            role: 'OWNER',
            joined_at: '2026-12-01T00:00:00.000Z',
            membership_active: true,
          },
          {
            user_id: '70000000-0000-4000-8000-000000000002',
            member_id: '60000000-0000-4000-8000-000000000002',
            email: 'finance@yunfan.test',
            display_name: '企业财务',
            role: 'FINANCE',
            joined_at: '2026-12-01T00:00:00.000Z',
            membership_active: true,
          },
          {
            user_id: '70000000-0000-4000-8000-000000000003',
            member_id: '60000000-0000-4000-8000-000000000003',
            email: 'dev@yunfan.test',
            display_name: '普通开发',
            role: 'DEVELOPER',
            joined_at: '2026-12-01T00:00:00.000Z',
            membership_active: true,
          },
        ],
        total: 3,
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/invitations`, () => ({
      body: { items: [], total: 0 },
    }))
    clientServer.on('GET /enterprise-applications', () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /orgs/${orgId}/audit-logs`, () => ({
      body: { items: [], total: 0 },
    }))
    clientServer.on(
      `GET /billing-accounts/${acctId}/member-allocations`,
      () => ({ body: { items: [], total: 0 } })
    )

    const { screen } = await renderApp('/organization')
    await expect.element(screen.getByText('普通开发')).toBeVisible()
    expect(
      screen.getByRole('button', { name: '更多操作' }).elements()
    ).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await expect
      .element(screen.getByRole('menuitem', { name: '设为只读成员' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('menuitem', { name: '设为管理员' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('menuitem', { name: '设为财务' }))
      .not.toBeInTheDocument()
    expect(
      clientServer.requestsTo(`GET /orgs/${orgId}/invitations`)[0]?.params
    ).toMatchObject({ status: 'PENDING' })
  })

  it('symptom: usage by-member lacked summary mode, UTC date label, and pagination', async () => {
    seedEnterprise('OWNER')
    clientServer.on(`GET /billing-accounts/${acctId}/usage/summary`, () => ({
      body: {
        currency: 'CNY',
        request_count: 150,
        customer_atoms: '50000000000000000000',
        customer_decimal: '50',
        input_tokens: 10000,
        output_tokens: 5000,
        cached_input_tokens: 0,
        reasoning_tokens: 0,
      },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/usage/timeseries`, () => ({
      body: { granularity: 'day', currency: 'CNY', items: [] },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/usage/by-model`, () => ({
      body: { currency: 'CNY', items: [] },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/usage/by-key`, () => ({
      body: { currency: 'CNY', items: [], total: 0 },
    }))
    clientServer.on(
      `GET /billing-accounts/${acctId}/usage/by-member`,
      ({ params }) => ({
        body: {
          currency: 'CNY',
          group_by: params.group_by ?? 'detail',
          items:
            params.group_by === 'member'
              ? [
                  {
                    user_id: '70000000-0000-4000-8000-000000000010',
                    display_name: '成员010',
                    email: 'm010@yunfan.test',
                    model_count: 2,
                    request_count: '5',
                    customer_atoms: '1000000000000000000',
                    input_tokens: '500',
                    output_tokens: '200',
                  },
                ]
              : [
                  {
                    user_id: '70000000-0000-4000-8000-000000000010',
                    display_name: '成员010',
                    email: 'm010@yunfan.test',
                    model: 'gpt-4o',
                    bucket_day: '2026-12-08',
                    request_count: '5',
                    customer_atoms: '1000000000000000000',
                    input_tokens: '500',
                    output_tokens: '200',
                  },
                ],
          total: 130,
        },
      })
    )

    const { screen } = await renderApp('/usage')
    await userEvent.click(screen.getByRole('tab', { name: '按企业成员' }))
    await expect.element(screen.getByText('使用模型数')).toBeVisible()
    await expect.element(screen.getByText('共 130 条')).toBeVisible()
    expect(
      clientServer.requestsTo(
        `GET /billing-accounts/${acctId}/usage/by-member`
      )[0]?.params
    ).toMatchObject({ group_by: 'member' })

    await userEvent.click(screen.getByRole('button', { name: '按日模型明细' }))
    await expect.element(screen.getByText('日期 (UTC)')).toBeVisible()
    expect(
      clientServer
        .requestsTo(`GET /billing-accounts/${acctId}/usage/by-member`)
        .at(-1)?.params
    ).toMatchObject({ group_by: 'detail' })
  })

  it('symptom: accepting an org invitation on /join did not auto-switch workspace when personal org was cached', async () => {
    const personalOrgId = '20000000-0000-4000-8000-000000000001'
    const personalAcctId = '30000000-0000-4000-8000-000000000001'
    const joinedOrgId = '20000000-0000-4000-8000-000000000777'
    const joinedAcctId = '30000000-0000-4000-8000-000000000777'
    let joined = false
    useAuthStore.getState().setSession(testSession)
    useWorkspaceStore.getState().setOrg(personalOrgId, personalAcctId)
    clientServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: personalOrgId,
            slug: 'personal-me',
            name: '个人工作空间',
            kind: 'PERSONAL',
            status: 'ACTIVE',
            role: 'OWNER',
            default_billing_account_id: personalAcctId,
            created_at: '2026-12-01T00:00:00.000Z',
          },
          ...(joined
            ? [
                {
                  id: joinedOrgId,
                  slug: 'joined-ent',
                  name: '新加入企业',
                  kind: 'ENTERPRISE',
                  status: 'ACTIVE',
                  role: 'DEVELOPER',
                  default_billing_account_id: joinedAcctId,
                  created_at: '2026-12-02T00:00:00.000Z',
                },
              ]
            : []),
        ],
      },
    }))
    clientServer.on(`GET /orgs/${personalOrgId}/billing-accounts`, () => ({
      body: {
        items: [
          {
            id: personalAcctId,
            orgId: personalOrgId,
            name: '个人钱包',
            currency: 'USD',
            enabled: true,
            enterpriseManaged: false,
          },
        ],
      },
    }))
    clientServer.on(`GET /orgs/${joinedOrgId}/billing-accounts`, () => ({
      body: {
        items: [
          {
            id: joinedAcctId,
            orgId: joinedOrgId,
            name: '新加入企业钱包',
            currency: 'CNY',
            enabled: true,
            enterpriseManaged: true,
          },
        ],
      },
    }))
    clientServer.on(`GET /billing-accounts/${personalAcctId}/wallet`, () => ({
      body: {
        billing_account_id: personalAcctId,
        currency: 'USD',
        available_atoms: '0',
        reserved_atoms: '0',
        spent_atoms: '0',
      },
    }))
    clientServer.on(`GET /billing-accounts/${joinedAcctId}/wallet`, () => ({
      body: {
        billing_account_id: joinedAcctId,
        currency: 'CNY',
        enterprise_managed: true,
        member_available_atoms: '50000000000000000000',
        member_reserved_atoms: '0',
        available_atoms: '50000000000000000000',
        reserved_atoms: '0',
        spent_atoms: '0',
      },
    }))
    clientServer.on(
      `GET /billing-accounts/${personalAcctId}/usage/summary`,
      () => ({
        body: {
          currency: 'USD',
          request_count: 0,
          customer_atoms: '0',
          customer_decimal: '0',
          input_tokens: 0,
          output_tokens: 0,
          cached_input_tokens: 0,
          reasoning_tokens: 0,
        },
      })
    )
    clientServer.on(
      `GET /billing-accounts/${joinedAcctId}/usage/summary`,
      () => ({
        body: {
          currency: 'CNY',
          request_count: 0,
          customer_atoms: '0',
          customer_decimal: '0',
          input_tokens: 0,
          output_tokens: 0,
          cached_input_tokens: 0,
          reasoning_tokens: 0,
        },
      })
    )
    clientServer.on(
      `GET /billing-accounts/${personalAcctId}/usage/timeseries`,
      () => ({
        body: { granularity: 'hour', currency: 'USD', items: [] },
      })
    )
    clientServer.on(
      `GET /billing-accounts/${joinedAcctId}/usage/timeseries`,
      () => ({
        body: { granularity: 'hour', currency: 'CNY', items: [] },
      })
    )
    clientServer.on(
      `GET /billing-accounts/${personalAcctId}/usage/by-model`,
      () => ({
        body: { currency: 'USD', items: [] },
      })
    )
    clientServer.on(
      `GET /billing-accounts/${joinedAcctId}/usage/by-model`,
      () => ({
        body: { currency: 'CNY', items: [] },
      })
    )
    clientServer.on(
      `GET /billing-accounts/${personalAcctId}/usage/by-key`,
      () => ({
        body: { currency: 'USD', items: [] },
      })
    )
    clientServer.on(
      `GET /billing-accounts/${joinedAcctId}/usage/by-key`,
      () => ({
        body: { currency: 'CNY', items: [] },
      })
    )
    clientServer.on('POST /invitations/stg_inv_auto_switch/accept', () => {
      joined = true
      return {
        body: {
          ok: true,
          org_id: joinedOrgId,
          role: 'DEVELOPER',
          member_id: '60000000-0000-4000-8000-000000000777',
        },
      }
    })

    const { screen, router } = await renderApp('/')
    await expect.element(screen.getByText('个人工作空间 (个人)')).toBeVisible()
    await router.navigate({
      to: '/join',
      search: { token: 'stg_inv_auto_switch' },
    })
    await userEvent.click(
      screen.getByRole('button', { name: '接受邀请并加入' })
    )
    await expect.element(screen.getByText('已加入组织')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '进入控制台' }))
    await expect
      .element(screen.getByText('当前账户：新加入企业钱包（CNY）'))
      .toBeVisible()
    expect(useWorkspaceStore.getState().orgId).toBe(joinedOrgId)
  })

  it('symptom: opening MemberSelectField in allocation dialog crashed and batch allocation retries were non-idempotent', async () => {
    seedEnterprise('OWNER')
    const memberA = '60000000-0000-4000-8000-000000000101'
    const memberB = '60000000-0000-4000-8000-000000000102'
    clientServer.on(`GET /orgs/${orgId}/members`, ({ params }) => ({
      body: {
        items:
          params.search === 'Beta'
            ? [
                {
                  user_id: '70000000-0000-4000-8000-000000000102',
                  member_id: memberB,
                  email: 'beta@yunfan.test',
                  display_name: 'Beta Dev',
                  role: 'DEVELOPER',
                  joined_at: '2026-12-01T00:00:00.000Z',
                  membership_active: true,
                },
              ]
            : [
                {
                  user_id: '70000000-0000-4000-8000-000000000101',
                  member_id: memberA,
                  email: 'alpha@yunfan.test',
                  display_name: 'Alpha Dev',
                  role: 'DEVELOPER',
                  joined_at: '2026-12-01T00:00:00.000Z',
                  membership_active: true,
                },
              ],
        total: 2,
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/invitations`, () => ({
      body: { items: [], total: 0 },
    }))
    clientServer.on('GET /enterprise-applications', () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /orgs/${orgId}/audit-logs`, () => ({
      body: { items: [], total: 0 },
    }))
    clientServer.on(
      `GET /billing-accounts/${acctId}/member-allocations`,
      () => ({ body: { items: [], total: 0 } })
    )
    const seenOpIds: string[] = []
    let failFirst = true
    clientServer.on(
      `POST /billing-accounts/${acctId}/member-allocations/batch`,
      ({ body }) => {
        const items = (body as { items: { operation_id: string }[] }).items
        seenOpIds.push(items[0]!.operation_id)
        if (failFirst) {
          failFirst = false
          return 'network-error'
        }
        return {
          status: 201,
          body: {
            succeeded: items.map((item) => ({
              operation_id: item.operation_id,
              status: 'APPLIED',
            })),
            failed: [],
          },
        }
      }
    )

    const { screen } = await renderApp('/organization')
    await userEvent.click(screen.getByRole('tab', { name: '成员额度分配' }))
    await userEvent.click(
      screen.getByRole('button', { name: '分配额度', exact: true })
    )
    const memberPicker = screen.getByRole('button', { name: '目标成员' })
    await expect.element(memberPicker).toHaveTextContent(/Alpha Dev/)
    await userEvent.click(memberPicker)
    await userEvent.fill(screen.getByRole('combobox'), 'Beta')
    await expect
      .element(screen.getByText(/Beta Dev \(beta@yunfan\.test\)/))
      .toBeVisible()
    await userEvent.click(screen.getByText(/Beta Dev \(beta@yunfan\.test\)/))
    await expect.element(memberPicker).toHaveTextContent(/Beta Dev/)
    await userEvent.click(screen.getByRole('button', { name: '取消' }))

    await userEvent.click(screen.getByRole('button', { name: '批量分配' }))
    await userEvent.click(screen.getByRole('button', { name: '勾选当前列表' }))
    await userEvent.fill(screen.getByLabelText('分配原因'), '季度批量发放')
    await userEvent.click(
      screen.getByRole('button', { name: /确认向 1 位成员分配/ })
    )
    await expect.element(screen.getByText('批量分配失败')).toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: /确认向 1 位成员分配/ })
    )
    await expect
      .element(screen.getByText('提交结果：成功 1 位，失败 0 位'))
      .toBeVisible()
    expect(seenOpIds).toHaveLength(2)
    expect(seenOpIds[0]).toBe(seenOpIds[1])
  })

  it.each([
    { unconfirmed: 'PENDING_CONFIRMATION', reopen: false, subset: false },
    { unconfirmed: 'PENDING_CONFIRMATION', reopen: true, subset: false },
    { unconfirmed: 'PENDING_CONFIRMATION', reopen: true, subset: true },
    { unconfirmed: 'FAILED', reopen: false, subset: false },
  ] as const)(
    'property: a $unconfirmed batch keeps its identity after subset=$subset and reopen=$reopen',
    async ({ unconfirmed, reopen, subset }) => {
      seedEnterprise('OWNER')
      const members = ['Alpha', 'Beta'].map((name, index) => ({
        user_id: `70000000-0000-4000-8000-00000000010${index}`,
        member_id: `60000000-0000-4000-8000-00000000010${index}`,
        email: `${name.toLowerCase()}@yunfan.test`,
        display_name: name,
        role: 'DEVELOPER',
        joined_at: '2026-12-01T00:00:00.000Z',
        membership_active: true,
      }))
      clientServer.on(`GET /orgs/${orgId}/members`, () => ({
        body: { items: members, total: members.length },
      }))
      clientServer.on(
        `GET /billing-accounts/${acctId}/member-allocations`,
        () => ({ body: { items: [], total: 0 } })
      )
      const paid = new Map<string, string>()
      let first = true
      clientServer.on(
        `POST /billing-accounts/${acctId}/member-allocations/batch`,
        ({ body }) => {
          const { items } = body as {
            items: { member_id: string; operation_id: string }[]
          }
          const incomplete = first
            ? items.find((item) => item.member_id === members[1]!.member_id)
            : undefined
          first = false
          const succeeded = items
            .filter((item) => item !== incomplete || unconfirmed !== 'FAILED')
            .map((item) => {
              if (
                item !== incomplete ||
                unconfirmed === 'PENDING_CONFIRMATION'
              ) {
                paid.set(item.operation_id, item.member_id)
              }
              return {
                operation_id: item.operation_id,
                status:
                  item === incomplete ? 'PENDING_CONFIRMATION' : 'APPLIED',
              }
            })
          return {
            status: 201,
            body: {
              succeeded,
              failed:
                incomplete && unconfirmed === 'FAILED'
                  ? [
                      {
                        ...incomplete,
                        code: 'allocation_insufficient_funds',
                        message: '额度不足',
                      },
                    ]
                  : [],
            },
          }
        }
      )

      const { screen } = await renderApp('/organization')
      await userEvent.click(screen.getByRole('tab', { name: '成员额度分配' }))
      const openAndFill = async (reverse = false) => {
        await userEvent.click(screen.getByRole('button', { name: '批量分配' }))
        await expect
          .element(screen.getByText('Beta', { exact: true }))
          .toBeVisible()
        if (reverse) {
          await userEvent.click(screen.getByText('Beta', { exact: true }))
          await userEvent.click(screen.getByText('Alpha', { exact: true }))
        } else {
          await userEvent.click(
            screen.getByRole('button', { name: '勾选当前列表' })
          )
        }
        await userEvent.fill(screen.getByLabelText('分配原因'), '季度发放')
      }
      await openAndFill()
      const submit = screen.getByRole('button', { name: /确认向 2 位成员分配/ })
      await userEvent.click(submit)
      await expect.element(screen.getByText(/^提交结果：/)).toBeVisible()
      const partial = screen.getByText(/^提交结果：/).element().textContent
      if (subset) {
        await userEvent.click(screen.getByText('Beta', { exact: true }))
        await userEvent.click(
          screen.getByRole('button', { name: /确认向 1 位成员分配/ })
        )
        await expect
          .element(screen.getByText('提交结果：成功 1 位，失败 0 位'))
          .toBeVisible()
      }
      const paidBeforeRetry = [...paid.values()].sort()
      if (reopen) {
        await userEvent.keyboard('{Escape}')
        await openAndFill(true)
      }
      await userEvent.click(submit)
      await expect
        .element(screen.getByText('提交结果：成功 2 位，失败 0 位'))
        .toBeVisible()
      expect([...paid.values()].sort()).toEqual(
        subset ? paidBeforeRetry : members.map((member) => member.member_id)
      )
      expect(partial).toMatch(
        unconfirmed === 'PENDING_CONFIRMATION'
          ? /成功 1 位，失败 0 位，待确认 1 位/
          : /成功 1 位，失败 1 位/
      )
    }
  )
})

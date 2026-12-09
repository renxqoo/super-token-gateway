import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const timestamp = '2026-12-01T00:00:00.000Z'
const user = {
  id: '10000000-0000-4000-8000-000000000010',
  display_name: '详情测试成员',
  email: 'detail@example.test',
  status: 'ACTIVE',
  is_platform_admin: false,
  created_at: timestamp,
}

const personalAccount = '20000000-0000-4000-8000-000000000010'
const firstOrg = '30000000-0000-4000-8000-000000000011'
const secondOrg = '30000000-0000-4000-8000-000000000012'
const firstMember = '40000000-0000-4000-8000-000000000011'
const secondMember = '40000000-0000-4000-8000-000000000012'
const formerMember = '40000000-0000-4000-8000-000000000013'
const firstAccount = '20000000-0000-4000-8000-000000000011'
const secondAccount = '20000000-0000-4000-8000-000000000012'
const allocationQuery = (id: string) =>
  `GET /finance/billing-accounts/${id}/member-allocations`

function points(value: number) {
  return String(BigInt(value) * 10n ** 18n)
}

beforeEach(() => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  adminServer.on('GET /users', () => ({ body: { items: [user], total: 1 } }))
  adminServer.on(`GET /users/${user.id}`, () => ({
    body: {
      user,
      organizations: [
        {
          id: '30000000-0000-4000-8000-000000000010',
          name: '个人工作区',
          kind: 'PERSONAL',
          billing_accounts: [
            {
              id: personalAccount,
              name: '个人美元钱包',
              currency: 'USD',
              enabled: true,
              enterprise_managed: false,
            },
          ],
        },
        ...[
          [firstOrg, '第一企业', firstAccount, firstMember],
          [secondOrg, '第二企业', secondAccount, secondMember],
        ].map(([id, name, account, member]) => ({
          id,
          name,
          kind: 'ENTERPRISE',
          status: 'ACTIVE',
          memberships: [
            {
              member_id: member,
              role: 'DEVELOPER',
              status: 'ACTIVE',
              joined_at: timestamp,
            },
            ...(id === secondOrg
              ? [{ member_id: formerMember, role: null, status: 'FORMER' }]
              : []),
          ],
          billing_accounts: [
            {
              id: account,
              name: `${name}积分钱包`,
              currency: 'POINTS',
              enabled: true,
              enterprise_managed: true,
            },
          ],
        })),
      ],
    },
  }))
  adminServer.on(`GET /orgs/${secondOrg}`, () => ({
    body: {
      id: secondOrg,
      name: '第二企业',
      kind: 'ENTERPRISE',
      status: 'ACTIVE',
      member_count: 1,
      billing_accounts: [],
    },
  }))
  adminServer.on(`GET /orgs/${secondOrg}/members`, () => ({
    body: {
      items: [
        {
          ...user,
          user_id: user.id,
          member_id: secondMember,
          role: 'DEVELOPER',
          joined_at: timestamp,
        },
      ],
      total: 1,
    },
  }))

  for (const [account, member, amount, reason] of [
    [firstAccount, firstMember, 2, '第一企业发放'],
    [secondAccount, secondMember, 13, '第二企业发放'],
  ] as const) {
    adminServer.on(allocationQuery(account), ({ params }) => {
      const former =
        account === secondAccount && params.member_id === formerMember
      const value = former ? 5 : amount
      if (!former && params.member_id !== member) {
        return { status: 400, body: { error: { message: '未按成员查询' } } }
      }
      return {
        body: {
          currency: 'POINTS',
          total: 1,
          total_granted_atoms: points(value + 100),
          items: [
            {
              id: `allocation-${value}`,
              member_id: params.member_id,
              amount_atoms: points(value),
              available_atoms: former ? '0' : points(value - 1),
              spent_atoms: points(1),
              expires_at: null,
              status: former ? 'REVOKED' : 'ACTIVE',
              reason: former ? '第二企业历史发放' : reason,
              created_at: timestamp,
            },
          ],
        },
      }
    })
  }
})

it('opens user details from the user list and keeps personal and enterprise account values distinct', async () => {
  const { screen, router } = await renderApp('/users')
  await userEvent.click(screen.getByRole('link', { name: user.display_name }))
  await expect
    .element(screen.getByRole('link', { name: '个人美元钱包' }))
    .toHaveAttribute('href', `/billing-accounts/${personalAccount}`)
  await expect.element(screen.getByText('第一企业发放')).toBeVisible()
  await expect
    .element(screen.getByRole('cell', { name: /2\.00积分/ }))
    .toBeVisible()
  await expect.element(screen.getByText(/102\.00积分/)).toBeVisible()
  expect(router.state.location.pathname).toBe(`/users/${user.id}`)
  expect(adminServer.requestsTo(allocationQuery(personalAccount))).toHaveLength(
    0
  )
  expect(adminServer.requestsTo(allocationQuery(secondAccount))).toHaveLength(0)

  await userEvent.click(screen.getByRole('combobox', { name: '选择企业' }))
  await userEvent.click(screen.getByRole('option', { name: '第二企业' }))
  await expect.element(screen.getByText('第二企业发放')).toBeVisible()
  await expect.element(screen.getByText('第一企业发放')).not.toBeInTheDocument()
  expect(
    adminServer.requestsTo(allocationQuery(secondAccount)).at(-1)?.params
      .member_id
  ).toBe(secondMember)
})

it('opens the same user from an enterprise with that enterprise selected and can show a former membership', async () => {
  const { screen, router } = await renderApp(
    `/organizations/${secondOrg}?tab=members`
  )
  await userEvent.click(screen.getByRole('link', { name: user.display_name }))
  await expect.element(screen.getByText('第二企业发放')).toBeVisible()
  await expect
    .element(screen.getByRole('combobox', { name: '选择企业' }))
    .toHaveTextContent('第二企业')
  expect(router.state.location.pathname).toBe(`/users/${user.id}`)
  expect(router.state.location.search).toMatchObject({ orgId: secondOrg })
  expect(adminServer.requestsTo(allocationQuery(firstAccount))).toHaveLength(0)

  await userEvent.click(screen.getByRole('combobox', { name: '成员资格' }))
  await userEvent.click(
    screen.getByRole('option', { name: `历史资格 ${formerMember}` })
  )
  await expect.element(screen.getByText('第二企业历史发放')).toBeVisible()
  await expect
    .element(screen.getByRole('cell', { name: '已收回' }))
    .toBeVisible()
  await expect
    .element(screen.getByText('第二企业发放', { exact: true }))
    .not.toBeInTheDocument()
  expect(
    adminServer.requestsTo(allocationQuery(secondAccount)).at(-1)?.params
      .member_id
  ).toBe(formerMember)
})

it('lets administrators distinguish enterprises with identical display names before switching allocations', async () => {
  const name = '同名团队'
  adminServer.on(`GET /users/${user.id}`, () => ({
    body: {
      user,
      organizations: [
        [firstOrg, 'team-north', firstMember, firstAccount],
        [secondOrg, 'team-south', secondMember, secondAccount],
      ].map(([id, slug, member, account]) => ({
        id,
        name,
        slug,
        kind: 'ENTERPRISE',
        status: 'ACTIVE',
        memberships: [
          { member_id: member, role: 'DEVELOPER', status: 'ACTIVE' },
        ],
        billing_accounts: [
          {
            id: account,
            name: '积分钱包',
            currency: 'POINTS',
            enabled: true,
            enterprise_managed: true,
          },
        ],
      })),
    },
  }))
  const { screen } = await renderApp(`/users/${user.id}`)
  await expect
    .element(screen.getByRole('combobox', { name: '选择企业' }))
    .toHaveTextContent('同名团队（team-north）')
  await userEvent.click(screen.getByRole('combobox', { name: '选择企业' }))
  await userEvent.click(
    screen.getByRole('option', { name: '同名团队（team-south）' })
  )
  await expect.element(screen.getByText('第二企业发放')).toBeVisible()
})

it('shows legacy non-managed enterprise account links, normalizes uppercase orgId, and resets account state across users in the same org', async () => {
  const secondUser = {
    ...user,
    id: '10000000-0000-4000-8000-000000000099',
    display_name: '另一位企业成员',
    email: 'other@example.test',
  }
  const altAccount = '20000000-0000-4000-8000-000000000099'
  const legacyOrg = '30000000-0000-4000-8000-000000000098'
  const legacyAccount = '20000000-0000-4000-8000-000000000098'

  adminServer.on(`GET /users/${user.id}`, () => ({
    body: {
      user,
      organizations: [
        {
          id: legacyOrg,
          name: '传统企业',
          kind: 'ENTERPRISE',
          status: 'ACTIVE',
          memberships: [
            {
              member_id: '40000000-0000-4000-8000-000000000098',
              role: 'OWNER',
              status: 'ACTIVE',
              joined_at: timestamp,
            },
          ],
          billing_accounts: [
            {
              id: legacyAccount,
              name: '传统企业美元钱包',
              currency: 'USD',
              enabled: true,
              enterprise_managed: false,
            },
          ],
        },
        {
          id: secondOrg,
          name: '第二企业',
          kind: 'ENTERPRISE',
          status: 'ACTIVE',
          memberships: [
            {
              member_id: secondMember,
              role: 'DEVELOPER',
              status: 'ACTIVE',
              joined_at: timestamp,
            },
          ],
          billing_accounts: [
            {
              id: secondAccount,
              name: '第二企业主钱包',
              currency: 'POINTS',
              enabled: true,
              enterprise_managed: true,
            },
            {
              id: altAccount,
              name: '第二企业辅钱包',
              currency: 'USD',
              enabled: true,
              enterprise_managed: true,
            },
          ],
        },
      ],
    },
  }))
  adminServer.on(`GET /users/${secondUser.id}`, () => ({
    body: {
      user: secondUser,
      organizations: [
        {
          id: secondOrg,
          name: '第二企业',
          kind: 'ENTERPRISE',
          status: 'ACTIVE',
          memberships: [
            {
              member_id: secondMember,
              role: 'DEVELOPER',
              status: 'ACTIVE',
              joined_at: timestamp,
            },
          ],
          billing_accounts: [
            {
              id: secondAccount,
              name: '第二企业主钱包',
              currency: 'POINTS',
              enabled: true,
              enterprise_managed: true,
            },
            {
              id: altAccount,
              name: '第二企业辅钱包',
              currency: 'USD',
              enabled: true,
              enterprise_managed: true,
            },
          ],
        },
      ],
    },
  }))
  adminServer.on(allocationQuery(altAccount), () => ({
    body: {
      currency: 'USD',
      total: 1,
      total_granted_atoms: points(7),
      items: [
        {
          id: 'allocation-alt',
          member_id: secondMember,
          amount_atoms: points(7),
          available_atoms: points(7),
          spent_atoms: '0',
          expires_at: null,
          status: 'ACTIVE',
          reason: '辅钱包发放',
          created_at: timestamp,
        },
      ],
    },
  }))

  const { screen, router } = await renderApp(
    `/users/${user.id}?orgId=${legacyOrg.toUpperCase()}`
  )
  await expect.element(screen.getByText('该企业暂无托管计费账户')).toBeVisible()
  await expect
    .element(screen.getByRole('link', { name: '传统企业美元钱包' }))
    .toHaveAttribute('href', `/billing-accounts/${legacyAccount}`)

  await router.navigate({
    to: '/users/$userId',
    params: { userId: user.id },
    search: { orgId: secondOrg.toUpperCase() },
  })
  await expect.element(screen.getByText('第二企业发放')).toBeVisible()
  await userEvent.click(screen.getByRole('combobox', { name: '企业计费账户' }))
  await userEvent.click(
    screen.getByRole('option', { name: '第二企业辅钱包（USD）' })
  )
  await expect.element(screen.getByText('辅钱包发放')).toBeVisible()

  await router.navigate({
    to: '/users/$userId',
    params: { userId: secondUser.id },
    search: { orgId: secondOrg },
  })
  await expect.element(screen.getByText('第二企业发放')).toBeVisible()
  await expect
    .element(screen.getByRole('combobox', { name: '企业计费账户' }))
    .toHaveTextContent('第二企业主钱包（积分）')
})

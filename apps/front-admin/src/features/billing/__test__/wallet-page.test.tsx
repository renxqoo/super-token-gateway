import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const accountId = '50000000-0000-4000-8000-000000000001'

const wallet = {
  billing_account_id: accountId,
  synced: true,
  currency: 'USD',
  policy: 'GIFT_FIRST',
  credit_policy_version: '1',
  manual_frozen: false,
  evidence_disputed: false,
  freeze_reason: null,
  available_atoms: '0',
  reserved_atoms: '0',
  spent_atoms: '0',
  expired_atoms: '0',
  debt_atoms: '0',
  credit_limit_atoms: '0',
  credit_reserved_atoms: '0',
  lots: [],
}

describe('restricted wallets', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it.each([
    [
      'a manual freeze',
      { manual_frozen: true, freeze_reason: 'MANUAL' },
      '已人工冻结',
    ],
    [
      'disputed evidence',
      { evidence_disputed: true, freeze_reason: 'EVIDENCE_CONFLICT' },
      '存在争议',
    ],
    [
      'a manual freeze during a dispute',
      {
        manual_frozen: true,
        evidence_disputed: true,
        freeze_reason: 'EVIDENCE_CONFLICT',
      },
      '已人工冻结；存在争议',
    ],
    [
      'debt above the credit limit',
      { freeze_reason: 'DEBT_EXCEEDS_CREDIT_LIMIT' },
      '欠款超过信用额度',
    ],
    [
      'debt and reservations above the credit limit',
      { freeze_reason: 'CREDIT_LIMIT_EXCEEDED' },
      '欠款和信用预占合计超过信用额度',
    ],
    ['an unknown reason', { freeze_reason: 'NEW_REASON' }, 'NEW_REASON'],
  ])('explains %s once', async (_, restriction, explanation) => {
    adminServer.on(`GET /finance/billing-accounts/${accountId}/wallet`, () => ({
      body: { ...wallet, ...restriction },
    }))
    const { screen } = await renderApp(`/billing-accounts/${accountId}`)
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent(new RegExp(`^钱包使用受限\\s*${explanation}$`))
  })
})

describe('credit policy mode and conflict reconciliation', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('shows independent mode badges and submits manual conflict reconciliation', async () => {
    let reconcileBody: unknown = null
    adminServer.on(`GET /finance/billing-accounts/${accountId}/wallet`, () => ({
      body: {
        ...wallet,
        credit_limit_atoms: '5000000000000000000',
        credit_limit_mode: 'CUSTOM',
        wallet_policy_mode: 'INHERIT',
        platform_default_credit_limit_atoms: '1000000000000000000',
        platform_default_wallet_policy: 'GIFT_FIRST',
        credit_sync_status: 'CONFLICT',
        credit_sync_error: 'Gateway wallet credit_policy_version diverged',
      },
    }))
    adminServer.on(
      `POST /finance/billing-accounts/${accountId}/credit-policy/reconcile`,
      ({ body }) => {
        reconcileBody = body
        return {
          body: {
            ...wallet,
            credit_limit_atoms: '5000000000000000000',
            credit_limit_mode: 'CUSTOM',
            wallet_policy_mode: 'CUSTOM',
            credit_sync_status: 'SYNCED',
            credit_sync_error: null,
          },
        }
      }
    )

    const { screen } = await renderApp(`/billing-accounts/${accountId}`)
    await expect.element(screen.getByText('个人单独配置')).toBeVisible()
    await expect.element(screen.getByText('跟随平台默认')).toBeVisible()
    await expect.element(screen.getByText('信用策略存在同步冲突')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '立即对账处理' }))
    await expect.element(screen.getByText('处理信用策略同步冲突')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '确认处理' }))

    await expect
      .poll(() => reconcileBody)
      .toEqual({ resolution: 'ADOPT_GATEWAY_AS_CUSTOM' })
  })
})

describe('wallet actions', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it.each([
    ['a USD wallet', 'USD', 1],
    ['a prepaid points wallet', 'POINTS', 0],
  ])(
    'offers credit policy for %s only when it can take credit',
    async (_, currency, buttons) => {
      adminServer.on(
        `GET /finance/billing-accounts/${accountId}/wallet`,
        () => ({
          body: { ...wallet, currency },
        })
      )
      const { screen } = await renderApp(`/billing-accounts/${accountId}`)
      await expect
        .element(screen.getByRole('button', { name: '冻结或解冻' }))
        .toBeVisible()
      expect(
        screen.getByRole('button', { name: '信用策略' }).all()
      ).toHaveLength(buttons)
    }
  )

  it('symptom: ?tab=allocations on a non-managed account falls back to wallet tab', async () => {
    adminServer.on(`GET /finance/billing-accounts/${accountId}/wallet`, () => ({
      body: { ...wallet, enterprise_managed: false },
    }))
    const { screen } = await renderApp(
      `/billing-accounts/${accountId}?tab=allocations`
    )
    await expect
      .element(screen.getByRole('tab', { name: '成员额度分配' }))
      .not.toBeInTheDocument()
    await expect
      .element(
        screen.getByRole('tab', {
          name: '钱包与额度批次',
          selected: true,
        })
      )
      .toBeVisible()
  })

  it('symptom: switching accountId on allocations tab resets AccountMemberAllocations search state', async () => {
    const secondAccountId = '50000000-0000-4000-8000-000000000002'
    adminServer.on(`GET /finance/billing-accounts/${accountId}/wallet`, () => ({
      body: {
        ...wallet,
        billing_account_id: accountId,
        enterprise_managed: true,
        assignable_atoms: '1000000000000000000',
        member_available_atoms: '2000000000000000000',
        enterprise_total_available_atoms: '3000000000000000000',
      },
    }))
    adminServer.on(
      `GET /finance/billing-accounts/${secondAccountId}/wallet`,
      () => ({
        body: {
          ...wallet,
          billing_account_id: secondAccountId,
          enterprise_managed: true,
          assignable_atoms: '4000000000000000000',
          member_available_atoms: '5000000000000000000',
          enterprise_total_available_atoms: '9000000000000000000',
        },
      })
    )
    adminServer.on(
      `GET /finance/billing-accounts/${accountId}/member-allocations`,
      () => ({
        body: {
          currency: 'USD',
          total: 1,
          items: [
            {
              id: 'alloc-a',
              member_id: '40000000-0000-4000-8000-000000000001',
              member_email: 'a@example.test',
              amount_atoms: '2000000000000000000',
              available_atoms: '2000000000000000000',
              spent_atoms: '0',
              status: 'ACTIVE',
              reason: '账户一发放',
              expires_at: null,
              created_at: '2026-12-09T00:00:00Z',
            },
          ],
        },
      })
    )
    adminServer.on(
      `GET /finance/billing-accounts/${secondAccountId}/member-allocations`,
      () => ({
        body: {
          currency: 'USD',
          total: 1,
          items: [
            {
              id: 'alloc-b',
              member_id: '40000000-0000-4000-8000-000000000002',
              member_email: 'b@example.test',
              amount_atoms: '5000000000000000000',
              available_atoms: '5000000000000000000',
              spent_atoms: '0',
              status: 'ACTIVE',
              reason: '账户二发放',
              expires_at: null,
              created_at: '2026-12-09T00:00:00Z',
            },
          ],
        },
      })
    )

    const { screen, router } = await renderApp(
      `/billing-accounts/${accountId}?tab=allocations`
    )
    await expect.element(screen.getByText('账户一发放')).toBeVisible()
    await userEvent.fill(
      screen.getByPlaceholder('搜索成员名称或邮箱…'),
      'alpha'
    )
    await router.navigate({
      to: '/billing-accounts/$accountId',
      params: { accountId: secondAccountId },
      search: { tab: 'allocations' },
    })
    await expect.element(screen.getByText('账户二发放')).toBeVisible()
    await expect
      .element(screen.getByPlaceholder('搜索成员名称或邮箱…'))
      .toHaveValue('')
  })
})

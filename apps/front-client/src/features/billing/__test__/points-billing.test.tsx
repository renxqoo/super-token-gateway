import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000011'
const usdId = '30000000-0000-4000-8000-000000000011'
const pointsId = '30000000-0000-4000-8000-000000000012'
const POINT = 10n ** 18n

function account(id: string, currency: string) {
  return {
    id,
    orgId,
    name: `${currency} Wallet`,
    currency,
    rpm: 600,
    tpm: 1_000_000,
    concurrency: 20,
    developerKeySpendLimitAtoms: null,
    developerMaxActiveKeys: null,
    enabled: true,
    enterpriseManaged: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  }
}

function seed(unit: string, accounts: ReturnType<typeof account>[]) {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(orgId, accounts[0]!.id)
  clientServer.on('GET /meta', () => ({
    body: {
      gateway_public_url: 'https://api.stg.test',
      protocols: ['chat'],
      registration_enabled: true,
      mail_enabled: false,
      self_service_billing_unit: unit,
    },
  }))
  clientServer.on('GET /orgs', () => ({
    body: {
      items: [
        {
          id: orgId,
          slug: 'personal-bob',
          name: 'Bob Personal',
          kind: 'PERSONAL',
          status: 'ACTIVE',
          role: 'OWNER',
          default_billing_account_id: accounts[0]!.id,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${orgId}/billing-accounts`, () => ({
    body: { items: accounts },
  }))
  for (const { id, currency } of [...accounts, account(pointsId, 'POINTS')]) {
    clientServer.on(`GET /billing-accounts/${id}/wallet`, () => ({
      body: {
        billing_account_id: id,
        currency,
        available_atoms: (12n * POINT).toString(),
        reserved_atoms: '0',
        spent_atoms: '0',
        credit_limit_atoms: '0',
        lots: [],
      },
    }))
  }
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
})

describe('points accounts on the billing page', () => {
  it('lets a personal owner open one points account when sign-up uses points', async () => {
    const accounts = [account(usdId, 'USD')]
    seed('POINTS', accounts)
    const opened = account(pointsId, 'POINTS')
    clientServer.on(`POST /orgs/${orgId}/billing-accounts`, () => {
      accounts.push(opened)
      return { status: 201, body: opened }
    })
    const { screen } = await renderApp('/billing')
    const offer = screen.getByRole('button', { name: '开通积分账户' })
    await userEvent.click(offer)
    await expect
      .poll(() =>
        clientServer.requestsTo(`POST /orgs/${orgId}/billing-accounts`)
      )
      .toEqual([expect.objectContaining({ body: { currency: 'POINTS' } })])
    await expect.element(offer).not.toBeInTheDocument()
    await expect.element(screen.getByText('购买积分')).toBeVisible()
  })

  it('hides credit limit and uses points lot labels on personal points billing', async () => {
    const sampleLots = [
      {
        id: 'lot-cash',
        kind: 'CASH',
        issued_atoms: (1200n * POINT).toString(),
        available_atoms: (1200n * POINT).toString(),
        reserved_atoms: '0',
        spent_atoms: '0',
        adjusted_atoms: '0',
        expires_at: null,
        external_ref: 'points-order:1',
      },
      {
        id: 'lot-grant',
        kind: 'GRANT',
        issued_atoms: (60n * POINT).toString(),
        available_atoms: (60n * POINT).toString(),
        reserved_atoms: '0',
        spent_atoms: '0',
        adjusted_atoms: '0',
        expires_at: null,
        external_ref: 'points-bonus:1',
      },
    ]

    seed('POINTS', [account(pointsId, 'POINTS')])
    clientServer.on('GET /point-packages', () => ({ body: { items: [] } }))
    clientServer.on(`GET /billing-accounts/${pointsId}/point-orders`, () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /billing-accounts/${pointsId}/wallet`, () => ({
      body: {
        billing_account_id: pointsId,
        currency: 'POINTS',
        available_atoms: (1260n * POINT).toString(),
        reserved_atoms: '0',
        spent_atoms: '0',
        credit_limit_atoms: '0',
        lots: sampleLots,
      },
    }))

    const { screen } = await renderApp('/billing')
    const main = screen.getByRole('main')
    await expect
      .element(main.getByText('积分批次（付费积分与赠送积分）'))
      .toBeVisible()
    await expect
      .element(main.getByText('付费积分', { exact: true }))
      .toBeVisible()
    await expect
      .element(main.getByText('赠送积分', { exact: true }))
      .toBeVisible()
    expect(main.getByText('信用额度').query()).toBeNull()
    expect(main.getByText('现金充值').query()).toBeNull()
    expect(main.getByText('赠金', { exact: true }).query()).toBeNull()
  })

  it('keeps credit limit and fiat lot labels on personal fiat billing', async () => {
    const sampleLots = [
      {
        id: 'lot-cash',
        kind: 'CASH',
        issued_atoms: (12n * POINT).toString(),
        available_atoms: (12n * POINT).toString(),
        reserved_atoms: '0',
        spent_atoms: '0',
        expires_at: null,
        external_ref: 'topup:1',
      },
      {
        id: 'lot-grant',
        kind: 'GRANT',
        issued_atoms: (3n * POINT).toString(),
        available_atoms: (3n * POINT).toString(),
        reserved_atoms: '0',
        spent_atoms: '0',
        expires_at: null,
        external_ref: 'grant:1',
      },
    ]

    seed('USD', [account(usdId, 'USD')])
    clientServer.on(`GET /billing-accounts/${usdId}/wallet`, () => ({
      body: {
        billing_account_id: usdId,
        currency: 'USD',
        available_atoms: (15n * POINT).toString(),
        reserved_atoms: '0',
        spent_atoms: '0',
        credit_limit_atoms: (5n * POINT).toString(),
        lots: sampleLots,
      },
    }))

    const { screen } = await renderApp('/billing')
    const main = screen.getByRole('main')
    await expect.element(main.getByText('信用额度')).toBeVisible()
    await expect.element(main.getByText('资金与赠金批次')).toBeVisible()
    await expect.element(main.getByText('现金充值')).toBeVisible()
    await expect.element(main.getByText('赠金', { exact: true })).toBeVisible()
  })

  it('does not offer a points account when sign-up uses fiat', async () => {
    seed('USD', [account(usdId, 'USD')])
    const { screen, queryClient } = await renderApp('/billing')
    await vi.waitFor(() =>
      expect(queryClient.getQueryState(['portal-meta'])?.status).toBe('success')
    )
    await expect
      .element(screen.getByRole('main').getByText('可用余额'))
      .toBeVisible()
    expect(
      screen.getByRole('button', { name: '开通积分账户' }).query()
    ).toBeNull()
  })
})

const deadline = new Date(2026, 11, 8, 18, 0)

function creditedOrder(refund: {
  refunded_minor: string
  refund_in_progress: boolean
  refundable_minor: string
  refund_limit_reason?: 'enterprise_bonus_allocated'
}) {
  return {
    id: '40000000-0000-4000-8000-000000000011',
    package_id: '50000000-0000-4000-8000-000000000011',
    package_name: '百元积分包',
    payment_currency: 'CNY',
    payment_minor_digits: 2,
    payment_minor: '10000',
    points_atoms: (10_000n * POINT).toString(),
    bonus_points_atoms: (2000n * POINT).toString(),
    bonus_valid_days: 30,
    bonus_expires_at: '2026-12-31T10:00:00.000Z',
    bonus_credited: true,
    state: 'CREDITED',
    created_at: '2026-12-01T10:00:00.000Z',
    expires_at: '2026-12-01T10:15:00.000Z',
    paid_at: '2026-12-01T10:00:00.000Z',
    credited_at: '2026-12-01T10:00:01.000Z',
    refund_deadline: deadline.toISOString(),
    checkout_url: null,
    ...refund,
  }
}

async function renderOrder(order: ReturnType<typeof creditedOrder>) {
  seed('POINTS', [account(pointsId, 'POINTS')])
  clientServer.on('GET /point-packages', () => ({ body: { items: [] } }))
  clientServer.on(`GET /billing-accounts/${pointsId}/point-orders`, () => ({
    body: { items: [order] },
  }))
  const { screen } = await renderApp('/billing')
  return screen
}

describe('points purchase history', () => {
  it('shows bonus points, the refundable amount and its deadline for a credited order', async () => {
    const screen = await renderOrder(
      creditedOrder({
        refunded_minor: '0',
        refund_in_progress: false,
        refundable_minor: '9000',
      })
    )
    await expect
      .element(
        screen.getByText(/可退\s*CNY\s*90\.00，\s*2026-12-08 18:00:00 前申请/)
      )
      .toBeVisible()
    await expect.element(screen.getByText(/赠送\s*2,000/)).toBeVisible()
  })

  it('still shows the remaining refundable amount after a partial refund', async () => {
    const screen = await renderOrder(
      creditedOrder({
        refunded_minor: '3000',
        refund_in_progress: false,
        refundable_minor: '6000',
      })
    )
    await expect
      .element(screen.getByText(/已退款\s*CNY\s*30\.00/))
      .toBeVisible()
    await expect.element(screen.getByText(/可退\s*CNY\s*60\.00/)).toBeVisible()
  })

  it('shows a second refund in progress after a partial refund', async () => {
    const screen = await renderOrder(
      creditedOrder({
        refunded_minor: '3000',
        refund_in_progress: true,
        refundable_minor: '0',
      })
    )
    await expect
      .element(screen.getByText(/已退款\s*CNY\s*30\.00/))
      .toBeVisible()
    await expect.element(screen.getByText('退款处理中')).toBeVisible()
  })

  it('shows why allocated bonus points reduce the amount that can be refunded', async () => {
    const screen = await renderOrder(
      creditedOrder({
        refunded_minor: '0',
        refund_in_progress: false,
        refundable_minor: '166',
        refund_limit_reason: 'enterprise_bonus_allocated',
      })
    )
    await expect.element(screen.getByText(/可退\s*CNY\s*1\.66/)).toBeVisible()
    await expect
      .element(screen.getByText(/请先收回未使用的成员额度/))
      .toBeVisible()
  })
})

describe('points wallet after a purchase', () => {
  it('refreshes the balance when an older order is credited after a newer one', async () => {
    seed('POINTS', [account(pointsId, 'POINTS')])
    let purchased = false
    const offer = {
      id: '50000000-0000-4000-8000-000000000012',
      name: '百元积分包',
      payment_currency: 'CNY',
      payment_minor_digits: 2,
      amount_mode: 'FIXED',
      payment_minor: '10000',
      points_atoms: (10_000n * POINT).toString(),
      bonus_points_atoms: '0',
      bonus_valid_days: null,
      anchor: { points_numerator: '100', points_denominator: '1' },
    }
    const order = (id: string, state: string, createdAt: string) => ({
      ...creditedOrder({
        refunded_minor: '0',
        refund_in_progress: false,
        refundable_minor: '0',
      }),
      id,
      state,
      created_at: createdAt,
      bonus_points_atoms: '0',
      refund_deadline: null,
    })
    const newer = order(
      '40000000-0000-4000-8000-000000000021',
      'CREDITED',
      '2026-12-02T10:00:00.000Z'
    )
    const older = (state: string) =>
      order(
        '40000000-0000-4000-8000-000000000022',
        state,
        '2026-12-01T10:00:00.000Z'
      )
    clientServer.on('GET /point-packages', () => ({ body: { items: [offer] } }))
    clientServer.on(`GET /billing-accounts/${pointsId}/point-orders`, () => ({
      body: {
        items: purchased
          ? [
              order(
                '40000000-0000-4000-8000-000000000023',
                'PENDING',
                '2026-12-03T10:00:00.000Z'
              ),
              newer,
              older('CREDITED'),
            ]
          : [newer, older('PAID')],
      },
    }))
    clientServer.on(`POST /billing-accounts/${pointsId}/point-orders`, () => {
      purchased = true
      return {
        status: 201,
        body: order(
          '40000000-0000-4000-8000-000000000023',
          'PENDING',
          '2026-12-03T10:00:00.000Z'
        ),
      }
    })
    clientServer.on(`GET /billing-accounts/${pointsId}/wallet`, () => ({
      body: {
        billing_account_id: pointsId,
        currency: 'POINTS',
        available_atoms: ((purchased ? 1_112n : 12n) * POINT).toString(),
        reserved_atoms: '0',
        spent_atoms: '0',
        credit_limit_atoms: '0',
        lots: [],
      },
    }))
    const { screen } = await renderApp('/billing')
    const main = screen.getByRole('main')
    await expect.element(main.getByText(/^12\.00\s*积分$/)).toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: '购买百元积分包，CNY 100.00' })
    )
    await expect.element(main.getByText(/^1,112\.00\s*积分$/)).toBeVisible()
  })
})

describe('enterprise applications', () => {
  it('allows selecting points as the billing unit of an enterprise application', async () => {
    seed('POINTS', [account(usdId, 'USD')])
    clientServer.on('GET /enterprise-applications', () => ({
      body: { items: [] },
    }))
    clientServer.on('POST /enterprise-applications', ({ body }) => ({
      status: 201,
      body: {
        ...(body as object),
        status: 'PENDING',
        created_at: '2026-12-08T00:00:00.000Z',
      },
    }))
    const { screen } = await renderApp('/organization')
    await userEvent.click(screen.getByRole('tab', { name: '企业开通申请' }))
    await userEvent.click(
      screen.getByRole('button', { name: '申请开通企业版' })
    )
    const dialog = screen.getByRole('dialog', { name: '申请开通企业工作空间' })
    await userEvent.fill(dialog.getByLabelText('企业名称'), 'Acme Points')
    await userEvent.click(dialog.getByRole('combobox', { name: '计费单位' }))
    await userEvent.click(
      screen.getByRole('option', { name: '积分（POINTS · 预付制）' })
    )
    await userEvent.fill(
      dialog.getByLabelText('使用场景与说明'),
      '团队积分采购'
    )
    await userEvent.click(dialog.getByRole('button', { name: '提交申请' }))
    await expect
      .poll(() => clientServer.requestsTo('POST /enterprise-applications'))
      .toEqual([
        expect.objectContaining({
          body: expect.objectContaining({ billing_currency: 'POINTS' }),
        }),
      ])
  })

  it('shows point purchases and enterprise breakdown for enterprise points OWNER', async () => {
    const entOrgId = '20000000-0000-4000-8000-000000000099'
    const entPtsId = '30000000-0000-4000-8000-000000000099'
    useAuthStore.getState().setSession(testSession)
    useWorkspaceStore.getState().setOrg(entOrgId, entPtsId)
    clientServer.on('GET /meta', () => ({
      body: {
        gateway_public_url: 'https://api.stg.test',
        protocols: ['chat'],
        registration_enabled: true,
        mail_enabled: false,
        self_service_billing_unit: 'POINTS',
      },
    }))
    clientServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: entOrgId,
            slug: 'ent-points',
            name: '积分企业测试',
            kind: 'ENTERPRISE',
            status: 'ACTIVE',
            role: 'OWNER',
            default_billing_account_id: entPtsId,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    clientServer.on(`GET /orgs/${entOrgId}/billing-accounts`, () => ({
      body: {
        items: [
          {
            ...account(entPtsId, 'POINTS'),
            orgId: entOrgId,
            name: '积分企业主账户',
            enterpriseManaged: true,
          },
        ],
      },
    }))
    clientServer.on('GET /point-packages', () => ({
      body: {
        items: [
          {
            id: '50000000-0000-4000-8000-000000000012',
            name: '百元积分包',
            payment_currency: 'CNY',
            payment_minor_digits: 2,
            amount_mode: 'FIXED',
            payment_minor: '10000',
            points_atoms: (10_000n * POINT).toString(),
            bonus_points_atoms: '0',
            bonus_valid_days: null,
            anchor: { points_numerator: '100', points_denominator: '1' },
          },
        ],
      },
    }))
    clientServer.on(`GET /billing-accounts/${entPtsId}/point-orders`, () => ({
      body: { items: [], limit: 30, offset: 0 },
    }))
    clientServer.on(`GET /billing-accounts/${entPtsId}/wallet`, () => ({
      body: {
        billing_account_id: entPtsId,
        currency: 'POINTS',
        enterprise_managed: true,
        enterprise_total_available_atoms: (12_000n * POINT).toString(),
        assignable_atoms: (9_000n * POINT).toString(),
        member_available_atoms: (3_000n * POINT).toString(),
        member_reserved_atoms: '0',
        self_member_available_atoms: (1_000n * POINT).toString(),
        self_member_reserved_atoms: '0',
        self_member_spent_atoms: '0',
        available_atoms: (9_000n * POINT).toString(),
        reserved_atoms: '0',
        spent_atoms: '0',
        credit_limit_atoms: '0',
      },
    }))

    const { screen } = await renderApp('/billing')
    await expect.element(screen.getByText('购买积分')).toBeVisible()
    await expect
      .element(screen.getByText(/购买的积分与赠分将进入企业可分配池/))
      .toBeVisible()
    await expect.element(screen.getByText('企业总可用余额')).toBeVisible()
    await expect.element(screen.getByText(/12,000\.00\s*积分/)).toBeVisible()
  })

  it('hides point purchases for an enterprise points DEVELOPER', async () => {
    const entOrgId = '20000000-0000-4000-8000-000000000099'
    const entPtsId = '30000000-0000-4000-8000-000000000099'
    useAuthStore.getState().setSession(testSession)
    useWorkspaceStore.getState().setOrg(entOrgId, entPtsId)
    clientServer.on('GET /meta', () => ({
      body: {
        gateway_public_url: 'https://api.stg.test',
        protocols: ['chat'],
        registration_enabled: true,
        mail_enabled: false,
        self_service_billing_unit: 'POINTS',
      },
    }))
    clientServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: entOrgId,
            slug: 'ent-points',
            name: '积分企业测试',
            kind: 'ENTERPRISE',
            status: 'ACTIVE',
            role: 'DEVELOPER',
            default_billing_account_id: entPtsId,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    clientServer.on(`GET /orgs/${entOrgId}/billing-accounts`, () => ({
      body: {
        items: [
          {
            ...account(entPtsId, 'POINTS'),
            orgId: entOrgId,
            name: '积分企业主账户',
            enterpriseManaged: true,
          },
        ],
      },
    }))
    clientServer.on(`GET /billing-accounts/${entPtsId}/wallet`, () => ({
      body: {
        billing_account_id: entPtsId,
        currency: 'POINTS',
        enterprise_managed: true,
        member_available_atoms: (1_000n * POINT).toString(),
        member_reserved_atoms: '0',
        member_spent_atoms: '0',
        available_atoms: (1_000n * POINT).toString(),
        reserved_atoms: '0',
        spent_atoms: '0',
        credit_limit_atoms: '0',
      },
    }))

    const { screen } = await renderApp('/billing')
    await expect.element(screen.getByText('我的可用额度')).toBeVisible()
    await expect.element(screen.getByText('购买积分')).not.toBeInTheDocument()
  })
})

describe('points order history paging', () => {
  it('loads orders beyond the first page of 30 only when asked', async () => {
    const historic = (index: number, name: string) => ({
      ...creditedOrder({
        refunded_minor: '0',
        refund_in_progress: false,
        refundable_minor: '0',
      }),
      id: `40000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      package_name: name,
    })
    seed('POINTS', [account(pointsId, 'POINTS')])
    clientServer.on('GET /point-packages', () => ({ body: { items: [] } }))
    clientServer.on(
      `GET /billing-accounts/${pointsId}/point-orders`,
      ({ params }) => ({
        body: {
          items:
            params.offset === 0
              ? Array.from({ length: 30 }, (_, index) =>
                  historic(index, `近期积分包 ${index}`)
                )
              : [historic(30, '最早的积分包')],
        },
      })
    )
    const { screen } = await renderApp('/billing')
    const main = screen.getByRole('main')
    await expect.element(main.getByText('近期积分包 29 · 已入账')).toBeVisible()
    expect(main.getByText('最早的积分包 · 已入账').all()).toHaveLength(0)

    await userEvent.click(main.getByRole('button', { name: '加载更多订单' }))
    await expect.element(main.getByText('最早的积分包 · 已入账')).toBeVisible()
    expect(
      clientServer
        .requestsTo(`GET /billing-accounts/${pointsId}/point-orders`)
        .map(({ params }) => params)
    ).toEqual([
      { limit: 30, offset: 0 },
      { limit: 30, offset: 30 },
    ])
    expect(
      main.getByRole('button', { name: '加载更多订单' }).all()
    ).toHaveLength(0)
  })
})

describe('custom-amount points purchase', () => {
  const customOffer = {
    id: '50000000-0000-4000-8000-000000000031',
    name: '按需充值',
    payment_currency: 'CNY',
    payment_minor_digits: 2,
    amount_mode: 'CUSTOM',
    min_payment_minor: '1000',
    max_payment_minor: '5000000',
    bonus_points_atoms: '0',
    bonus_valid_days: null,
    anchor: { points_numerator: '100', points_denominator: '1' },
  }

  async function renderCustomOffer(offer: typeof customOffer = customOffer) {
    seed('POINTS', [account(pointsId, 'POINTS')])
    clientServer.on('GET /point-packages', () => ({
      body: { items: [offer] },
    }))
    clientServer.on(`GET /billing-accounts/${pointsId}/point-orders`, () => ({
      body: { items: [] },
    }))
    const { screen } = await renderApp('/billing')
    return {
      screen,
      input: screen.getByLabelText(`充值金额（${offer.payment_currency}）`),
      buy: screen.getByRole('button', { name: '购买按需充值' }),
    }
  }

  it.each([
    ['9.99', '单笔不低于 CNY 10.00'],
    ['50000.01', '单笔不超过 CNY 50,000.00'],
    ['12.345', '请输入正确的金额，最多 2 位小数'],
  ])(
    'refuses %s locally with "%s" and creates no order',
    async (amount, message) => {
      const { screen, input, buy } = await renderCustomOffer()
      await userEvent.fill(input, '10')
      await expect.element(buy).toBeEnabled()

      await userEvent.fill(input, amount)
      await expect.element(screen.getByText(message)).toBeVisible()
      await expect.element(buy).toBeDisabled()
      expect(
        clientServer.requestsTo(
          `POST /billing-accounts/${pointsId}/point-orders`
        )
      ).toEqual([])
    }
  )

  it('accepts only whole units for a currency without a minor unit and quotes its points', async () => {
    const yen = {
      ...customOffer,
      id: '50000000-0000-4000-8000-000000000032',
      payment_currency: 'JPY',
      payment_minor_digits: 0,
      min_payment_minor: '100',
      max_payment_minor: '100000',
      anchor: { points_numerator: '7', points_denominator: '10' },
    }
    const { screen, input, buy } = await renderCustomOffer(yen)
    clientServer.on(`POST /billing-accounts/${pointsId}/point-orders`, () => ({
      status: 201,
      body: {
        ...creditedOrder({
          refunded_minor: '0',
          refund_in_progress: false,
          refundable_minor: '0',
        }),
        state: 'PENDING',
      },
    }))
    await expect
      .element(screen.getByText(/单笔 JPY 100 – JPY 100,000/))
      .toBeVisible()
    await userEvent.fill(input, '1000.5')
    await expect
      .element(screen.getByText('请输入正确的金额，只能填写整数'))
      .toBeVisible()
    await expect.element(buy).toBeDisabled()
    await userEvent.fill(input, '1000')
    await expect
      .element(screen.getByText(/可得\s*700\.00\s*积分/))
      .toBeVisible()
    await userEvent.click(buy)
    await expect
      .poll(() =>
        clientServer.requestsTo(
          `POST /billing-accounts/${pointsId}/point-orders`
        )
      )
      .toEqual([
        expect.objectContaining({
          body: expect.objectContaining({ payment_minor: '1000' }),
        }),
      ])
  })

  it('previews the points for the entered amount and orders exactly that amount', async () => {
    const { screen, input, buy } = await renderCustomOffer()
    clientServer.on(`POST /billing-accounts/${pointsId}/point-orders`, () => ({
      status: 201,
      body: {
        ...creditedOrder({
          refunded_minor: '0',
          refund_in_progress: false,
          refundable_minor: '0',
        }),
        state: 'PENDING',
      },
    }))
    await expect
      .element(screen.getByText(/1 CNY =\s*100\.00\s*积分/))
      .toBeVisible()
    await userEvent.fill(input, '123.45')
    await expect
      .element(screen.getByText(/可得\s*12,345\.00\s*积分/))
      .toBeVisible()
    await userEvent.click(buy)
    await expect
      .poll(() =>
        clientServer.requestsTo(
          `POST /billing-accounts/${pointsId}/point-orders`
        )
      )
      .toEqual([
        expect.objectContaining({
          body: {
            id: expect.stringMatching(/^[0-9a-f-]{36}$/),
            package_id: customOffer.id,
            payment_minor: '12345',
          },
        }),
      ])
    await expect.element(input).toHaveValue('')
  })
})

import { adminServer, errorReply, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const orderId = '60000000-0000-4000-8000-000000000001'
const accountId = '50000000-0000-4000-8000-000000000001'
const points = (whole: string) => `${whole}${'0'.repeat(18)}`
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const creditedOrder = {
  id: orderId,
  billing_account_id: accountId,
  package_id: '61000000-0000-4000-8000-000000000001',
  package_name: '入门包',
  payment_currency: 'CNY',
  payment_minor_digits: 2,
  payment_minor: '10000',
  points_atoms: points('10000'),
  bonus_points_atoms: points('2000'),
  bonus_valid_days: 30,
  bonus_expires_at: '2027-01-07T00:00:00.000Z',
  bonus_credited: true,
  state: 'CREDITED',
  created_at: '2026-12-08T00:00:00.000Z',
  expires_at: '2026-12-08T00:30:00.000Z',
  paid_at: '2026-12-08T00:05:00.000Z',
  credited_at: '2026-12-08T00:05:01.000Z',
  refunded_minor: '0',
  refund_in_progress: false,
  refundable_minor: '9000',
  refund_deadline: '2026-12-15T00:05:00.000Z',
  anchor: {
    fx_rate_id: '62000000-0000-4000-8000-000000000001',
    points_numerator: '100',
    points_denominator: '1',
  },
  payment_ref: 'wechat:pay-1',
  bonus_credit_error: null,
  credit_hold_reason: null,
  settlement: null,
  refunds: [],
  payment_exceptions: [],
}

const pendingOrder = {
  ...creditedOrder,
  state: 'PENDING',
  created_at: new Date(2026, 11, 8, 9, 20).toISOString(),
  expires_at: new Date(2026, 11, 8, 9, 35).toISOString(),
  paid_at: null,
  credited_at: null,
  payment_ref: null,
  refundable_minor: '0',
  refund_deadline: null,
}

const catalog = [
  { code: 'CNY', name: '人民币', symbol: '¥', minor_digits: 2 },
  { code: 'JPY', name: '日元', symbol: '¥', minor_digits: 0 },
  { code: 'USD', name: '美元', symbol: '$', minor_digits: 2 },
]

function serve(order: Record<string, unknown>) {
  adminServer.on('GET /finance/point-orders', () => ({
    body: {
      items: [order],
      attention: {
        awaiting_credit: 0,
        payment_review: 0,
        bonus_failures: 0,
        payment_exceptions: 0,
        refunds_in_progress: 0,
      },
      limit: 21,
      offset: 0,
    },
  }))
  adminServer.on(`GET /finance/point-orders/${orderId}`, () => ({
    body: order,
  }))
  adminServer.on('GET /finance/points-summary', () => ({
    body: { from: null, to: null, items: [] },
  }))
  adminServer.on('GET /finance/point-anchors', () => ({ body: { items: [] } }))
  adminServer.on('GET /finance/point-packages', () => ({
    body: { items: [] },
  }))
  adminServer.on('GET /currencies', () => ({ body: { items: catalog } }))
}

async function openOrder(order: Record<string, unknown>) {
  serve(order)
  const { screen, router } = await renderApp('/points')
  await userEvent.click(screen.getByRole('link', { name: orderId }))
  await expect
    .element(screen.getByRole('heading', { name: '积分订单详情' }))
    .toBeVisible()
  return { screen, router, sheet: screen.getByRole('main') }
}

describe('points operations', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('filters from an attention card and returns from a shareable order to the same queue', async () => {
    serve(creditedOrder)
    const { screen, router } = await renderApp('/points/orders')
    await userEvent.click(screen.getByRole('link', { name: /退款处理中/ }))
    await expect
      .poll(() =>
        new URLSearchParams(router.state.location.searchStr).get('state')
      )
      .toBe('REFUND_IN_PROGRESS')
    await userEvent.click(screen.getByRole('link', { name: orderId }))
    await expect
      .element(screen.getByRole('heading', { name: '积分订单详情' }))
      .toBeVisible()
    expect(router.state.location.pathname).toBe('/points/orders/' + orderId)
    await userEvent.click(screen.getByRole('link', { name: '返回订单列表' }))
    await expect
      .poll(() =>
        new URLSearchParams(router.state.location.searchStr).get('state')
      )
      .toBe('REFUND_IN_PROGRESS')
    expect(router.state.location.pathname).toBe('/finance/points')
  })
  it('includes the original receipt for an uncredited payment returned to the channel in the timeline', async () => {
    const { screen } = await openOrder({
      ...pendingOrder,
      state: 'REFUNDED',
      uncredited_refund: {
        refunded_at: '2026-12-08T17:00:00Z',
        provider_ref: 'channel:uncredited',
      },
    })
    await expect
      .element(
        screen
          .getByRole('region', { name: '订单时间线' })
          .getByText(/channel:uncredited/)
      )
      .toBeVisible()
  })

  it('returns a shared order detail to its sales metric, payment period and page', async () => {
    serve(creditedOrder)
    const { screen, router } = await renderApp(
      '/points/orders/' +
        orderId +
        '?source=sales&metric=refunded_minor&currency=CNY&digits=2&from=2026-12-01T00:00:00Z&page=3'
    )
    await userEvent.click(screen.getByRole('link', { name: '返回销售明细' }))
    await expect
      .poll(() => router.state.location.pathname)
      .toBe('/finance/points')
    expect(router.state.location.search).toMatchObject({
      tab: 'sales',
      metric: 'refunded_minor',
      currency: 'CNY',
      digits: '2',
      from: '2026-12-01T00:00:00Z',
      page: 3,
    })
  })
  it.each([0, 2])(
    'symptom: more than one sales breakdown appears selected for CNY with %i recorded minor digits',
    async (digits) => {
      const summaryItem = (payment_minor_digits: number) => ({
        payment_currency: 'CNY',
        payment_minor_digits,
        order_count: 1,
        paid_minor: '1234',
        refunded_minor: '0',
        refunding_minor: '0',
        deferred_minor: '0',
        recognized_minor: '1234',
        bonus: {
          issued_atoms: '0',
          remaining_atoms: '0',
          expired_atoms: '0',
          clawed_back_atoms: '0',
          other_adjusted_atoms: '0',
          consumed_atoms: '0',
          consumed_minor: '0',
        },
      })
      adminServer.on('GET /finance/points-summary', () => ({
        body: { items: [summaryItem(2), summaryItem(0)] },
      }))
      const { screen } = await renderApp(
        `/finance/points?tab=sales&metric=paid_minor&currency=CNY&digits=${digits}`
      )
      await expect
        .element(screen.getByText('CNY 12.34', { exact: true }).first())
        .toBeVisible()
      const current = screen.getByRole('link', { name: /当前明细视图/ }).all()
      expect(current).toHaveLength(1)
      await expect
        .element(current[0]!)
        .toHaveTextContent(digits === 0 ? 'CNY 1,234' : 'CNY 12.34')
      expect(
        adminServer.requestsTo('GET /finance/points-summary')[0]?.params
      ).toMatchObject({ digits: String(digits) })
    }
  )

  it('records a payment only after the channel payment time is entered', async () => {
    const { screen, sheet } = await openOrder(pendingOrder)
    adminServer.on(`POST /finance/point-orders/${orderId}/payment`, () => ({
      body: creditedOrder,
    }))
    await userEvent.click(sheet.getByRole('button', { name: '登记实付' }))
    const dialog = screen.getByRole('dialog', { name: '登记积分订单实付' })
    await userEvent.fill(dialog.getByLabelText('支付交易号'), 'wechat:pay-9')
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await expect.element(dialog.getByText('请填写有效时间')).toBeVisible()
    expect(
      adminServer.requestsTo(`POST /finance/point-orders/${orderId}/payment`)
    ).toHaveLength(0)

    await userEvent.fill(
      dialog.getByLabelText('渠道付款时间'),
      '2026-12-08T09:30'
    )
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await expect
      .poll(() =>
        adminServer.requestsTo(`POST /finance/point-orders/${orderId}/payment`)
      )
      .toEqual([
        expect.objectContaining({
          body: {
            payment_ref: 'wechat:pay-9',
            payment_currency: 'CNY',
            payment_minor: '10000',
            paid_at: new Date(2026, 11, 8, 9, 30).toISOString(),
          },
        }),
      ])
  })

  it.each([
    [
      'an underpaid receipt on an open order',
      pendingOrder,
      '登记实付',
      '登记积分订单实付',
      '99.99',
      '9999',
    ],
    [
      'a second payment on a credited order',
      creditedOrder,
      '登记重复付款',
      '登记重复付款',
      '100.00',
      '10000',
    ],
  ])(
    'archives %s as a payment exception only after the operator confirms it',
    async (_, order, action, title, major, minor) => {
      const { screen, sheet } = await openOrder(order)
      adminServer.on(`POST /finance/point-orders/${orderId}/payment`, () =>
        errorReply(409, 'payment_amount_mismatch')
      )
      await userEvent.click(sheet.getByRole('button', { name: action }))
      const dialog = screen.getByRole('dialog', { name: title })
      await userEvent.fill(
        dialog.getByLabelText('支付交易号'),
        'wechat:pay-extra'
      )
      await userEvent.fill(dialog.getByLabelText('实付金额'), major)
      await userEvent.fill(
        dialog.getByLabelText('渠道付款时间'),
        '2026-12-08T09:30'
      )
      await userEvent.click(dialog.getByRole('button', { name: '保存' }))
      await expect
        .element(dialog.getByText(/请确认按异常付款保存/))
        .toBeVisible()
      expect(
        adminServer.requestsTo(`POST /finance/point-orders/${orderId}/payment`)
      ).toHaveLength(0)

      await userEvent.click(dialog.getByLabelText('确认按异常付款保存'))
      await userEvent.click(dialog.getByRole('button', { name: '保存' }))
      await expect
        .poll(() =>
          adminServer.requestsTo(
            `POST /finance/point-orders/${orderId}/payment`
          )
        )
        .toEqual([
          expect.objectContaining({
            body: {
              payment_ref: 'wechat:pay-extra',
              payment_currency: 'CNY',
              payment_minor: minor,
              paid_at: new Date(2026, 11, 8, 9, 30).toISOString(),
            },
          }),
        ])
    }
  )

  it('refreshes the sales summary after a payment is recorded', async () => {
    const { screen, sheet, router } = await openOrder(pendingOrder)
    let credited = false
    adminServer.on(`POST /finance/point-orders/${orderId}/payment`, () => {
      credited = true
      return { body: creditedOrder }
    })
    adminServer.on('GET /finance/points-summary', () => ({
      body: {
        from: null,
        to: null,
        items: credited
          ? [
              {
                payment_currency: 'CNY',
                payment_minor_digits: 2,
                order_count: 1,
                paid_minor: '10000',
                refunded_minor: '0',
                refunding_minor: '0',
                deferred_minor: '10000',
                recognized_minor: '0',
                bonus: {
                  issued_atoms: '0',
                  remaining_atoms: '0',
                  expired_atoms: '0',
                  clawed_back_atoms: '0',
                  other_adjusted_atoms: '0',
                  consumed_atoms: '0',
                  consumed_minor: '0',
                },
              },
            ]
          : [],
      },
    }))
    await router.navigate({ to: '/points/sales' })
    await expect
      .element(screen.getByText('所选时间内没有已入账订单'))
      .toBeVisible()
    await router.navigate({
      to: '/points/orders/$orderId',
      params: { orderId },
    })
    await userEvent.click(sheet.getByRole('button', { name: '登记实付' }))
    const dialog = screen.getByRole('dialog', { name: '登记积分订单实付' })
    await userEvent.fill(dialog.getByLabelText('支付交易号'), 'wechat:pay-9')
    await userEvent.fill(
      dialog.getByLabelText('渠道付款时间'),
      '2026-12-08T09:30'
    )
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await expect.poll(() => credited).toBe(true)
    await router.navigate({ to: '/points/sales' })
    await expect
      .element(screen.getByText('CNY · 1 笔已入账订单'))
      .toBeInTheDocument()
  })

  it('shows a settlement by the minor digits recorded with it', async () => {
    const { sheet } = await openOrder({
      ...creditedOrder,
      settlement: {
        reference: 'wechat:settle-1',
        currency: 'JPY',
        net_minor: '12345',
        fee_minor: '5',
        settled_at: '2026-12-08T02:00:00.000Z',
        minor_digits: 0,
      },
    })
    await expect
      .element(sheet.getByText(/JPY\s*12,345 净到账 · 手续费 JPY\s*5 ·/))
      .toBeVisible()
  })

  it('shows an exception receipt in a currency missing from the catalog by its raw amount', async () => {
    const { sheet } = await openOrder({
      ...creditedOrder,
      payment_exceptions: [
        {
          payment_ref: 'crypto:tx-1',
          reason: 'payment_amount_mismatch',
          receipt: { payment_currency: 'USDT', payment_minor: '12345' },
          refund_receipt: null,
          minor_digits: null,
          created_at: '2026-12-08T02:00:00.000Z',
        },
      ],
    })
    await expect
      .element(sheet.getByText(/12345 USDT（最小货币单位）/))
      .toBeVisible()
  })

  it('refuses a transaction number without a channel before recording the payment', async () => {
    const { screen, sheet } = await openOrder(pendingOrder)
    await userEvent.click(sheet.getByRole('button', { name: '登记实付' }))
    const dialog = screen.getByRole('dialog', { name: '登记积分订单实付' })
    await userEvent.fill(dialog.getByLabelText('支付交易号'), '4200001234')
    await userEvent.fill(
      dialog.getByLabelText('渠道付款时间'),
      '2026-12-08T09:30'
    )
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await expect
      .element(dialog.getByText(/格式为“渠道标识:渠道单号”/))
      .toBeVisible()
    expect(
      adminServer.requestsTo(`POST /finance/point-orders/${orderId}/payment`)
    ).toHaveLength(0)
  })

  it('retries the credit of a held payment after confirmation and refreshes the order', async () => {
    const heldOrder = {
      ...creditedOrder,
      state: 'PAYMENT_REVIEW',
      credited_at: null,
      refundable_minor: '0',
      credit_hold_reason: 'wallet_balance_limit_exceeded',
    }
    const { screen, sheet } = await openOrder(heldOrder)
    let retried = false
    adminServer.on(`GET /finance/point-orders/${orderId}`, () => ({
      body: retried ? creditedOrder : heldOrder,
    }))
    adminServer.on(`POST /finance/point-orders/${orderId}/credit-retry`, () => {
      retried = true
      return { body: creditedOrder }
    })
    await userEvent.click(sheet.getByRole('button', { name: '重试入账' }))
    const dialog = screen.getByRole('alertdialog', { name: '重试入账' })
    await expect.element(dialog.getByText(/调高钱包余额上限/)).toBeVisible()
    await userEvent.click(dialog.getByRole('button', { name: '重试' }))
    await expect.element(sheet.getByText('已入账')).toBeVisible()
    expect(
      adminServer.requestsTo(
        `POST /finance/point-orders/${orderId}/credit-retry`
      )
    ).toHaveLength(1)
    expect(sheet.getByRole('button', { name: '重试入账' }).all()).toHaveLength(
      0
    )
  })

  it.each([
    [
      'the paid credit',
      {
        state: 'PAYMENT_REVIEW',
        credited_at: null,
        refundable_minor: '0',
        credit_hold_reason: 'credit_reference_conflict',
      },
    ],
    [
      'the bonus',
      {
        bonus_credited: false,
        bonus_credit_error: 'credit_reference_conflict',
      },
    ],
  ])(
    'offers no credit retry when Gateway already holds a different credit under the reference of %s',
    async (_, conflict) => {
      const { sheet } = await openOrder({ ...creditedOrder, ...conflict })
      await expect
        .element(sheet.getByText(/credit_reference_conflict|需人工核对账本/))
        .toBeVisible()
      expect(sheet.getByRole('button', { name: /^重试/ }).all()).toHaveLength(0)
    }
  )

  it('shows the refusal reason inside the bonus retry dialog when Gateway refuses it again', async () => {
    const { screen, sheet } = await openOrder({
      ...creditedOrder,
      bonus_credited: false,
      bonus_credit_error: 'wallet_balance_limit_exceeded',
    })
    adminServer.on(`POST /finance/point-orders/${orderId}/credit-retry`, () =>
      errorReply(409, 'wallet_balance_limit_exceeded')
    )
    await userEvent.click(
      sheet.getByRole('button', { name: '重试发放赠送积分' })
    )
    const dialog = screen.getByRole('alertdialog', {
      name: '重试发放赠送积分',
    })
    await userEvent.click(dialog.getByRole('button', { name: '重试' }))
    await expect
      .element(dialog.getByText('钱包超出余额上限，请调高上限后重试'))
      .toBeVisible()
    await expect
      .element(dialog.getByRole('button', { name: '重试' }))
      .toBeVisible()
  })

  it('tells the operator the outcome is pending when the retried credit gets no Gateway response', async () => {
    const heldOrder = {
      ...creditedOrder,
      state: 'PAYMENT_REVIEW',
      credited_at: null,
      refundable_minor: '0',
      credit_hold_reason: 'wallet_balance_limit_exceeded',
    }
    const { screen, sheet } = await openOrder(heldOrder)
    adminServer.on(
      `POST /finance/point-orders/${orderId}/credit-retry`,
      () => ({
        status: 202,
        body: { ...heldOrder, state: 'PAID', credit_hold_reason: null },
      })
    )
    await userEvent.click(sheet.getByRole('button', { name: '重试入账' }))
    await userEvent.click(
      screen
        .getByRole('alertdialog', { name: '重试入账' })
        .getByRole('button', { name: '重试' })
    )
    await expect
      .element(
        screen.getByText('已提交重试，Gateway 暂无响应，入账结果以订单状态为准')
      )
      .toBeVisible()
  })

  it('explains a refund rejected for insufficient paid points instead of confirming it', async () => {
    const { screen, sheet } = await openOrder(creditedOrder)
    adminServer.on(`POST /finance/point-orders/${orderId}/refunds`, () => ({
      body: {
        id: '63000000-0000-4000-8000-000000000002',
        refund_minor: '9000',
        points_atoms: points('9000'),
        bonus_points_atoms: null,
        state: 'REJECTED',
        created_at: '2026-12-08T01:00:00.000Z',
      },
    }))
    await userEvent.click(sheet.getByRole('button', { name: '发起退款' }))
    const dialog = screen.getByRole('dialog', { name: '发起积分订单退款' })
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await expect
      .element(dialog.getByText(/订单剩余付费积分不足，本次退款已拒绝/))
      .toBeVisible()
  })

  it.each([
    ['a wallet balance limit', 'wallet_balance_limit_exceeded', 1],
    ['a conflicting Gateway credit', 'credit_reference_conflict', 0],
  ])(
    'offers a refund of a held payment for %s only when it is safe',
    async (_, reason, buttons) => {
      const { sheet } = await openOrder({
        ...creditedOrder,
        state: 'PAYMENT_REVIEW',
        credited_at: null,
        refundable_minor: '0',
        refund_deadline: null,
        credit_hold_reason: reason,
      })
      await expect.element(sheet.getByText(/入账暂停/)).toBeVisible()
      expect(
        sheet.getByRole('button', { name: '准备原路退款' }).all()
      ).toHaveLength(buttons)
    }
  )

  it('prepares a held payment before showing the refund receipt action', async () => {
    const held = {
      ...creditedOrder,
      state: 'PAYMENT_REVIEW',
      credited_at: null,
      credit_hold_reason: 'wallet_balance_limit_exceeded',
    }
    const { screen, sheet } = await openOrder(held)
    let prepared = false
    adminServer.on(`GET /finance/point-orders/${orderId}`, () => ({
      body: prepared
        ? { ...held, credit_hold_reason: 'uncredited_refund_prepared' }
        : held,
    }))
    const path = `/finance/point-orders/${orderId}/uncredited-refund`
    adminServer.on(`POST ${path}`, () => {
      prepared = true
      return {
        body: {
          id: orderId,
          payment_ref: held.payment_ref,
          payment_currency: 'CNY',
          payment_minor_digits: 2,
          refund_minor: held.payment_minor,
        },
      }
    })
    await expect
      .element(sheet.getByRole('button', { name: '登记原路退款' }))
      .not.toBeInTheDocument()
    await userEvent.click(sheet.getByRole('button', { name: '准备原路退款' }))
    await userEvent.click(
      screen
        .getByRole('alertdialog', { name: '准备原路退款' })
        .getByRole('button', { name: '确认准备' })
    )
    await expect
      .element(sheet.getByRole('button', { name: '登记原路退款' }))
      .toBeVisible()
    await expect
      .element(sheet.getByRole('button', { name: '重试入账' }))
      .not.toBeInTheDocument()
    expect(adminServer.requestsTo(`POST ${path}`)).toHaveLength(1)
    expect(adminServer.requestsTo(`PUT ${path}`)).toHaveLength(0)
  })

  it('starts a refund for the refundable amount', async () => {
    const { screen, sheet } = await openOrder(creditedOrder)
    adminServer.on(`POST /finance/point-orders/${orderId}/refunds`, () => ({
      body: {
        id: '63000000-0000-4000-8000-000000000001',
        refund_minor: '9000',
        points_atoms: points('9000'),
        bonus_points_atoms: points('1800'),
        state: 'READY',
        created_at: '2026-12-08T01:00:00.000Z',
      },
    }))
    await expect.element(sheet.getByText(/可退\s*CNY\s*90\.00/)).toBeVisible()
    await userEvent.click(sheet.getByRole('button', { name: '发起退款' }))
    const dialog = screen.getByRole('dialog', { name: '发起积分订单退款' })
    await expect
      .element(dialog.getByLabelText('原币退款金额'))
      .toHaveValue('90.00')
    await expect
      .element(dialog.getByText('确认金额：CNY 90.00（最小货币单位 9000）'))
      .toBeVisible()
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await expect
      .poll(() =>
        adminServer.requestsTo(`POST /finance/point-orders/${orderId}/refunds`)
      )
      .toEqual([
        expect.objectContaining({
          body: {
            id: expect.stringMatching(uuidPattern),
            refund_minor: '9000',
          },
        }),
      ])
  })

  it.each([
    ['a refund is in progress', { refund_in_progress: true }],
    ['nothing is refundable', { refundable_minor: '0' }],
  ])('blocks a new refund while %s', async (_, overrides) => {
    const { sheet } = await openOrder({ ...creditedOrder, ...overrides })
    await expect
      .element(sheet.getByRole('button', { name: '发起退款' }))
      .toBeDisabled()
  })

  it('explains the blocked refund when all usable bonus points are allocated', async () => {
    const { sheet } = await openOrder({
      ...creditedOrder,
      refundable_minor: '0',
      refund_limit_reason: 'enterprise_bonus_allocated',
    })
    await expect
      .element(sheet.getByRole('button', { name: '发起退款' }))
      .toBeDisabled()
    await expect
      .element(sheet.getByText(/请先收回未使用的成员额度/))
      .toBeVisible()
  })

  it('suggests 100 points per CNY and derives the USD anchor from the current USD to CNY rate', async () => {
    serve(creditedOrder)
    adminServer.on('GET /finance/point-anchors', () => ({
      body: {
        items: [
          {
            id: '64000000-0000-4000-8000-000000000001',
            base_currency: 'CNY',
            rate_numerator: '100',
            rate_denominator: '1',
            effective_from: '2026-01-01T00:00:00.000Z',
            effective_to: null,
            active: true,
          },
        ],
      },
    }))
    adminServer.on('GET /fx-rates', () => ({
      body: {
        items: [
          {
            id: '65000000-0000-4000-8000-000000000001',
            base_currency: 'USD',
            quote_currency: 'CNY',
            rate_numerator: '7183',
            rate_denominator: '1000',
            effective_from: '2026-01-01T00:00:00.000Z',
            effective_to: null,
          },
        ],
      },
    }))
    adminServer.on('POST /finance/point-anchors', ({ body }) => ({
      status: 201,
      body: {
        ...(body as object),
        rate_numerator: '718',
        rate_denominator: '1',
        effective_from: '2026-12-08T00:00:00.000Z',
        effective_to: null,
        active: true,
      },
    }))
    const { screen } = await renderApp('/points/products?tab=anchors')
    await userEvent.click(screen.getByRole('button', { name: '新增锚定价' }))
    const dialog = screen.getByRole('dialog', { name: '新增积分锚定价' })
    const rate = dialog.getByLabelText('每单位可兑换积分')
    await expect.element(rate).toHaveValue('100')
    await userEvent.click(dialog.getByLabelText('付款币种', { exact: true }))
    await userEvent.click(screen.getByRole('option', { name: 'USD · 美元' }))
    await expect.element(rate).toHaveValue('718')
    await userEvent.click(dialog.getByRole('button', { name: '保存锚定价' }))
    await expect
      .poll(() => adminServer.requestsTo('POST /finance/point-anchors'))
      .toEqual([
        expect.objectContaining({
          body: expect.objectContaining({
            base_currency: 'USD',
            points_numerator: '718',
            points_denominator: '1',
          }),
        }),
      ])
  })

  it('derives the suggested anchor of any catalog currency from its rate to CNY', async () => {
    serve(creditedOrder)
    adminServer.on('GET /fx-rates', ({ params }) => ({
      body: {
        items:
          params.base_currency === 'JPY'
            ? [
                {
                  id: '65000000-0000-4000-8000-000000000002',
                  base_currency: 'JPY',
                  quote_currency: 'CNY',
                  rate_numerator: '48',
                  rate_denominator: '1000',
                  effective_from: '2026-01-01T00:00:00.000Z',
                  effective_to: null,
                },
              ]
            : [],
      },
    }))
    const { screen } = await renderApp('/points/products?tab=anchors')
    await userEvent.click(screen.getByRole('button', { name: '新增锚定价' }))
    const dialog = screen.getByRole('dialog', { name: '新增积分锚定价' })
    const rate = dialog.getByLabelText('每单位可兑换积分')
    await userEvent.click(dialog.getByLabelText('付款币种', { exact: true }))
    await userEvent.click(screen.getByRole('option', { name: 'JPY · 日元' }))
    await expect.element(rate).toHaveValue('5')
    await expect.element(dialog.getByText(/JPY → CNY 汇率/)).toBeVisible()

    await userEvent.click(dialog.getByLabelText('付款币种', { exact: true }))
    await userEvent.click(screen.getByRole('option', { name: 'USD · 美元' }))
    await expect.element(rate).toHaveValue('')
    await expect
      .element(dialog.getByText(/尚无生效的 USD → CNY 汇率/))
      .toBeVisible()
  })

  it('creates a points anchor from a decimal rate that takes effect immediately', async () => {
    serve(creditedOrder)
    adminServer.on('POST /finance/point-anchors', ({ body }) => ({
      status: 201,
      body: {
        ...(body as object),
        rate_numerator: '36',
        rate_denominator: '5',
        effective_from: '2026-12-08T00:00:00.000Z',
        effective_to: null,
        active: true,
      },
    }))
    const { screen } = await renderApp('/points/products?tab=anchors')
    await userEvent.click(screen.getByRole('button', { name: '新增锚定价' }))
    const dialog = screen.getByRole('dialog', { name: '新增积分锚定价' })
    await userEvent.click(dialog.getByLabelText('付款币种', { exact: true }))
    await userEvent.click(screen.getByRole('option', { name: 'USD · 美元' }))
    await userEvent.fill(dialog.getByLabelText('每单位可兑换积分'), '7.2')
    await userEvent.click(dialog.getByRole('button', { name: '保存锚定价' }))
    await expect
      .poll(() => adminServer.requestsTo('POST /finance/point-anchors'))
      .toEqual([
        expect.objectContaining({
          body: {
            id: expect.stringMatching(uuidPattern),
            base_currency: 'USD',
            points_numerator: '36',
            points_denominator: '5',
          },
        }),
      ])
  })

  it('requires bonus points before a bonus validity period is saved', async () => {
    serve(creditedOrder)
    adminServer.on('PUT /finance/point-packages', ({ body }) => ({
      body: { ...(body as object), points_atoms: points('10000') },
    }))
    const { screen } = await renderApp('/points/products')
    await userEvent.click(screen.getByRole('button', { name: '新建积分商品' }))
    const dialog = screen.getByRole('dialog', { name: '新建积分商品' })
    await userEvent.fill(dialog.getByLabelText('商品名称'), '入门包')
    await userEvent.fill(dialog.getByLabelText('实付金额'), '100')
    await expect
      .element(dialog.getByText('确认金额：CNY 100.00（最小货币单位 10000）'))
      .toBeVisible()
    await userEvent.fill(dialog.getByLabelText('赠送积分有效天数'), '30')
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await expect
      .element(dialog.getByText('赠送积分为 0 时不能设置有效期'))
      .toBeVisible()
    expect(adminServer.requestsTo('PUT /finance/point-packages')).toHaveLength(
      0
    )

    await userEvent.fill(
      dialog.getByLabelText('赠送积分', { exact: true }),
      '2000'
    )
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await expect
      .poll(() => adminServer.requestsTo('PUT /finance/point-packages'))
      .toEqual([
        expect.objectContaining({
          body: {
            id: expect.stringMatching(uuidPattern),
            name: '入门包',
            payment_currency: 'CNY',
            amount_mode: 'FIXED',
            payment_minor: '10000',
            bonus_points_atoms: points('2000'),
            bonus_valid_days: 30,
            enabled: true,
          },
        }),
      ])
  })

  it('symptom: payment and settlement dialogs force minor-unit mental math and lack a quick current-time action', async () => {
    const { screen, sheet } = await openOrder(creditedOrder)
    adminServer.on(`PUT /finance/point-orders/${orderId}/settlement`, () => ({
      body: creditedOrder,
    }))
    await userEvent.click(sheet.getByRole('button', { name: '登记渠道结算' }))
    const dialog = screen.getByRole('dialog', { name: '登记积分订单渠道结算' })
    await userEvent.fill(
      dialog.getByLabelText('渠道结算凭证号'),
      'wechat:settle-99'
    )
    await userEvent.fill(dialog.getByLabelText('净到账'), '99.40')
    await userEvent.fill(dialog.getByLabelText('手续费'), '0.60')
    await expect
      .element(dialog.getByText('确认金额：CNY 99.40（最小货币单位 9940）'))
      .toBeVisible()
    await expect
      .element(dialog.getByText('确认金额：CNY 0.60（最小货币单位 60）'))
      .toBeVisible()
    await userEvent.click(dialog.getByRole('button', { name: '此刻' }))
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await expect
      .poll(() =>
        adminServer.requestsTo(
          `PUT /finance/point-orders/${orderId}/settlement`
        )
      )
      .toEqual([
        expect.objectContaining({
          body: expect.objectContaining({
            reference: 'wechat:settle-99',
            currency: 'CNY',
            net_minor: '9940',
            fee_minor: '60',
            settled_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
          }),
        }),
      ])
  })
})

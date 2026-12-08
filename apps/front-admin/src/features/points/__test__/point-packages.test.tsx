import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function servePoints(packages: Record<string, unknown>[]) {
  adminServer.on('GET /finance/point-orders', () => ({
    body: {
      items: [],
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
  adminServer.on('GET /finance/points-summary', () => ({
    body: { from: null, to: null, items: [] },
  }))
  adminServer.on('GET /finance/point-anchors', () => ({ body: { items: [] } }))
  adminServer.on('GET /finance/point-packages', () => ({
    body: { items: packages },
  }))
  adminServer.on('GET /currencies', () => ({
    body: {
      items: [{ code: 'CNY', name: '人民币', symbol: '¥', minor_digits: 2 }],
    },
  }))
}

describe('custom-amount points packages', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('saves a custom-amount package with its range only after the range is in order', async () => {
    servePoints([])
    adminServer.on('PUT /finance/point-packages', ({ body }) => ({
      body: body as object,
    }))
    const { screen } = await renderApp('/points/products')
    await userEvent.click(screen.getByRole('button', { name: '新建积分商品' }))
    const dialog = screen.getByRole('dialog', { name: '新建积分商品' })
    await userEvent.fill(dialog.getByLabelText('商品名称'), '按需充值')
    await userEvent.click(dialog.getByLabelText('付款币种', { exact: true }))
    await userEvent.click(screen.getByRole('option', { name: 'CNY · 人民币' }))
    await userEvent.click(dialog.getByRole('combobox', { name: '金额类型' }))
    await userEvent.click(
      screen.getByRole('option', { name: '客户自定义金额' })
    )
    expect(
      dialog.getByLabelText('赠送积分', { exact: true }).query()
    ).toBeNull()
    await userEvent.fill(
      dialog.getByLabelText('单笔最低金额（最小货币单位）'),
      '1000'
    )
    await userEvent.fill(
      dialog.getByLabelText('单笔最高金额（最小货币单位）'),
      '999'
    )
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await expect
      .element(dialog.getByText('最高金额不能低于最低金额'))
      .toBeVisible()
    expect(adminServer.requestsTo('PUT /finance/point-packages')).toHaveLength(
      0
    )

    await userEvent.fill(
      dialog.getByLabelText('单笔最高金额（最小货币单位）'),
      '5000000'
    )
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await expect
      .poll(() => adminServer.requestsTo('PUT /finance/point-packages'))
      .toEqual([
        expect.objectContaining({
          body: {
            id: expect.stringMatching(uuidPattern),
            name: '按需充值',
            payment_currency: 'CNY',
            amount_mode: 'CUSTOM',
            min_payment_minor: '1000',
            max_payment_minor: '5000000',
            enabled: true,
          },
        }),
      ])
  })

  it('lists a custom-amount package by its range and current anchor', async () => {
    servePoints([
      {
        id: '61000000-0000-4000-8000-000000000002',
        name: '按需充值',
        payment_currency: 'USD',
        payment_minor_digits: 2,
        amount_mode: 'CUSTOM',
        payment_minor: null,
        min_payment_minor: '500',
        max_payment_minor: '100000',
        bonus_points_atoms: '0',
        bonus_valid_days: null,
        enabled: true,
        points_atoms: null,
        anchor: {
          fx_rate_id: '62000000-0000-4000-8000-000000000002',
          points_numerator: '718',
          points_denominator: '1',
        },
        updated_at: '2026-12-08T00:00:00.000Z',
      },
      {
        id: '61000000-0000-4000-8000-000000000003',
        name: '日元礼包',
        payment_currency: 'JPY',
        payment_minor_digits: 0,
        amount_mode: 'FIXED',
        payment_minor: '1000',
        min_payment_minor: null,
        max_payment_minor: null,
        bonus_points_atoms: '0',
        bonus_valid_days: null,
        enabled: true,
        points_atoms: '700000000000000000000',
        anchor: {
          fx_rate_id: '62000000-0000-4000-8000-000000000003',
          points_numerator: '7',
          points_denominator: '10',
        },
        updated_at: '2026-12-08T00:00:00.000Z',
      },
    ])
    const { screen } = await renderApp('/points/products')
    await expect
      .element(
        screen.getByRole('row', { name: /日元礼包/ }).getByText(/^JPY\s*1,000$/)
      )
      .toBeVisible()
    const row = screen.getByRole('row', { name: /按需充值/ })
    await expect
      .element(row.getByText(/自定义\s*USD\s*5\.00\s*–\s*USD\s*1,000\.00/))
      .toBeVisible()
    await expect.element(row.getByText('按 1 USD = 718 积分折算')).toBeVisible()
  })
})

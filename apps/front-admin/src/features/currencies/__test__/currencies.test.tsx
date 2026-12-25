import { adminServer, errorReply, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/money'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type FxRateVersionView } from '@/api/currencies'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const BASE_CURRENCIES = [
  {
    code: 'CNY',
    name: 'Chinese Yuan',
    symbol: '¥',
    decimals: 9,
    minor_digits: 2,
    kind: 'FIAT',
    settlement_enabled: true,
    fiat_payment_enabled: true,
    created_at: '2026-12-01T00:00:00.000Z',
  },
  {
    code: 'USD',
    name: 'US Dollar',
    symbol: '$',
    decimals: 9,
    minor_digits: 2,
    kind: 'FIAT',
    settlement_enabled: true,
    fiat_payment_enabled: true,
    created_at: '2026-12-01T00:00:00.000Z',
  },
  {
    code: 'POINTS',
    name: 'Service Points',
    symbol: 'pts',
    decimals: 6,
    minor_digits: 2,
    kind: 'VIRTUAL',
    settlement_enabled: true,
    fiat_payment_enabled: false,
    created_at: '2026-12-01T00:00:00.000Z',
  },
]

describe('Currencies & FX Management UI', () => {
  beforeEach(() => {
    adminServer.reset()
    resetCurrencyRegistry()
    useAuthStore.getState().setSession(testSession)
  })

  it('creates a currency and surfaces 409 currency_in_use feedback on delete', async () => {
    const items = [...BASE_CURRENCIES]
    adminServer.on('GET /currencies', () => ({ body: { items } }))
    adminServer.on('POST /currencies', ({ body }) => {
      const payload = body as {
        code: string
        name: string
        symbol: string
        decimals: number
        minor_digits: number
        kind: 'FIAT' | 'VIRTUAL'
        settlement_enabled: boolean
        fiat_payment_enabled: boolean
      }
      const created = {
        ...payload,
        created_at: '2026-12-22T00:00:00.000Z',
      }
      items.push(created)
      return { status: 201, body: { currency: created } }
    })
    adminServer.on('DELETE /currencies/CNY', () =>
      errorReply(
        409,
        'currency_in_use',
        'Currency CNY is referenced and cannot be deleted'
      )
    )

    const { screen } = await renderApp('/currencies')

    await expect.element(screen.getByText('Chinese Yuan')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '新增币种' }))
    await userEvent.fill(screen.getByLabelText('币种代码（code）'), 'eur')
    await userEvent.fill(screen.getByLabelText('币种名称'), 'Euro')
    await userEvent.fill(screen.getByLabelText('货币符号'), '€')
    await userEvent.click(screen.getByRole('button', { name: '保存币种' }))

    await expect.element(screen.getByText('Euro')).toBeVisible()
    const postReqs = adminServer.requestsTo('POST /currencies')
    expect(postReqs).toHaveLength(1)
    expect(postReqs[0]?.body).toMatchObject({
      code: 'EUR',
      name: 'Euro',
      symbol: '€',
      decimals: 9,
      minor_digits: 2,
      kind: 'FIAT',
    })

    await userEvent.click(screen.getByRole('button', { name: '删除币种 CNY' }))
    await userEvent.click(screen.getByRole('button', { name: '确认删除' }))
    await expect
      .element(
        screen.getByText('该币种已被业务数据或平台设置引用，无法删除或修改精度')
      )
      .toBeVisible()
  })

  it('creates an FX rate version from decimal input and cancels an active FX rate', async () => {
    const fxId = '11111111-1111-4111-8111-111111111111'
    const fxItems: FxRateVersionView[] = [
      {
        id: fxId,
        base_currency: 'USD',
        quote_currency: 'CNY',
        rate_numerator: '720',
        rate_denominator: '100',
        effective_from: '2026-12-01T00:00:00.000Z',
        effective_to: null,
        cancelled_at: null,
        source_digest: 'a'.repeat(64),
        created_at: '2026-12-01T00:00:00.000Z',
      },
    ]

    adminServer.on('GET /currencies', () => ({
      body: { items: BASE_CURRENCIES },
    }))
    adminServer.on('GET /fx-rates', () => ({ body: { items: fxItems } }))
    adminServer.on('POST /fx-rates', ({ body }) => {
      const payload = body as {
        base_currency: string
        quote_currency: string
        rate_numerator: string
        rate_denominator: string
      }
      const created = {
        id: '22222222-2222-4222-8222-222222222222',
        ...payload,
        effective_from: '2026-12-22T00:00:00.000Z',
        effective_to: null,
        cancelled_at: null,
        source_digest: 'b'.repeat(64),
        created_at: '2026-12-22T00:00:00.000Z',
      }
      fxItems.unshift(created)
      return { status: 201, body: { fx_rate: created } }
    })
    adminServer.on(`POST /fx-rates/${fxId}/cancel`, () => {
      const target = fxItems.find((item) => item.id === fxId)
      if (target) target.cancelled_at = '2026-12-22T01:00:00.000Z'
      return { body: { fx_rate: target } }
    })

    const { screen } = await renderApp('/currencies?tab=fx-rates')

    await expect.element(screen.getByText('1 USD = 7.2 CNY')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '新建汇率版本' }))
    await expect
      .element(screen.getByLabelText('生效开始时间（可选，留空立即生效）'))
      .toHaveAttribute('step', '1')
    await expect
      .element(screen.getByLabelText('生效结束时间（可选，留空长期有效）'))
      .toHaveAttribute('step', '1')
    await expect.element(screen.getByText(/29 \/ 4/)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '发布汇率版本' }))

    const createReqs = adminServer.requestsTo('POST /fx-rates')
    expect(createReqs).toHaveLength(1)
    expect(createReqs[0]?.body).toMatchObject({
      base_currency: 'USD',
      quote_currency: 'CNY',
      rate_numerator: '29',
      rate_denominator: '4',
    })

    await userEvent.click(screen.getByRole('button', { name: '作废' }).last())
    await userEvent.fill(
      screen.getByLabelText('作废原因（可选）'),
      '切换新季度牌价'
    )
    await userEvent.click(screen.getByRole('button', { name: '确认作废' }))

    const cancelReqs = adminServer.requestsTo(`POST /fx-rates/${fxId}/cancel`)
    expect(cancelReqs).toHaveLength(1)
    expect(cancelReqs[0]?.body).toEqual({ reason: '切换新季度牌价' })
  })

  it('omits unchanged decimals and minor_digits on PATCH and blocks minor_digits exceeding decimals client-side', async () => {
    const items = BASE_CURRENCIES.map((item) => ({ ...item }))
    adminServer.on('GET /currencies', () => ({ body: { items } }))
    adminServer.on('PATCH /currencies/CNY', ({ body }) => {
      const patch = body as { name?: string; symbol?: string }
      const target = items.find((item) => item.code === 'CNY')
      if (target) {
        if (patch.name !== undefined) target.name = patch.name
        if (patch.symbol !== undefined) target.symbol = patch.symbol
      }
      return { body: { currency: target } }
    })

    const { screen } = await renderApp('/currencies')

    await expect.element(screen.getByText('Chinese Yuan')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '编辑币种 CNY' }))
    await expect
      .element(
        screen.getByText(
          /已被钱包、订单、发票或定价引用的币种不可修改原子精度（decimals）与最小显示位数（minor_digits）/
        )
      )
      .toBeVisible()

    await userEvent.fill(screen.getByLabelText('币种名称'), '人民币')
    await userEvent.fill(screen.getByLabelText('货币符号'), 'CN¥')
    await userEvent.click(screen.getByRole('button', { name: '保存币种' }))

    await expect.element(screen.getByText('人民币')).toBeVisible()
    const patchReqs = adminServer.requestsTo('PATCH /currencies/CNY')
    expect(patchReqs).toHaveLength(1)
    const patchBody = patchReqs[0]?.body as Record<string, unknown>
    expect(patchBody).toEqual({
      name: '人民币',
      symbol: 'CN¥',
      settlement_enabled: true,
      fiat_payment_enabled: true,
    })
    expect(Object.hasOwn(patchBody, 'decimals')).toBe(false)
    expect(Object.hasOwn(patchBody, 'minor_digits')).toBe(false)

    await userEvent.click(screen.getByRole('button', { name: '新增币种' }))
    await userEvent.fill(screen.getByLabelText('币种代码（code）'), 'JPY')
    await userEvent.fill(screen.getByLabelText('币种名称'), 'Japanese Yen')
    await userEvent.fill(screen.getByLabelText('货币符号'), '¥')
    await userEvent.fill(
      screen.getByLabelText('原子精度（decimals，0–9）'),
      '1'
    )
    await userEvent.fill(
      screen.getByLabelText('法币最小位（minor_digits，0–4）'),
      '2'
    )
    await userEvent.click(screen.getByRole('button', { name: '保存币种' }))

    await expect
      .element(screen.getByText('最小显示位数不可大于原子精度'))
      .toBeVisible()
    expect(adminServer.requestsTo('POST /currencies')).toHaveLength(0)
  })

  it('symptom: P2-5 disables delete button and marks USD, default_settlement_currency, and reporting_base_currency as protected', async () => {
    adminServer.on('GET /currencies', () => ({
      body: { items: BASE_CURRENCIES },
    }))
    adminServer.on('GET /settings', () => ({
      body: {
        settings: {
          default_settlement_currency: 'CNY',
          reporting_base_currency: 'USD',
        },
      },
    }))

    const { screen } = await renderApp('/currencies')

    await expect.element(screen.getByText('US Dollar')).toBeVisible()
    await expect.element(screen.getByText('系统受保护').first()).toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '删除币种 USD' }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('button', { name: '删除币种 CNY' }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('button', { name: '删除币种 POINTS' }))
      .toBeEnabled()
  })
})

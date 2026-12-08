import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type UpstreamBalance } from '@/api/upstream'
import { useAuthStore } from '@/stores/auth-store'
import {
  defaultUpstreamCurrency,
  sortUpstreamBalances,
} from '../upstream-balance-utils'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const minimaxId = '40000000-0000-4000-8000-000000000011'
const emptyId = '40000000-0000-4000-8000-000000000012'
const unavailableId = '40000000-0000-4000-8000-000000000013'
const ambiguousId = '40000000-0000-4000-8000-000000000014'

const balance = (
  currency: string,
  balanceAtoms: string,
  spentAtoms: string,
  reservedAtoms = '0'
): UpstreamBalance => ({
  currency,
  balance_atoms: balanceAtoms,
  reserved_atoms: reservedAtoms,
  spent_atoms: spentAtoms,
})

describe('upstream balance utilities', () => {
  it('suggests an active balance currency when the account has a clear preference', () => {
    const sorted = sortUpstreamBalances([
      balance('USD', '50000000000000000000', '0'),
      balance('EUR', '0', '0'),
      balance('CNY', '491762401900000000000', '8237598100000000000'),
    ])
    expect(sorted.map((item) => item.currency)).toEqual(['CNY', 'USD', 'EUR'])
    expect(defaultUpstreamCurrency(sorted)).toBe('CNY')
    expect(defaultUpstreamCurrency([])).toBe('')
    expect(defaultUpstreamCurrency(undefined)).toBe('')
  })
})

describe('upstream accounts multi-currency balances', () => {
  const minimaxBalances = [
    balance('USD', '50000000000000000000', '0'),
    balance('CNY', '491762401900000000000', '8237598100000000000'),
  ]

  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /currencies', () => ({
      body: { items: [{ code: 'EUR', name: '欧元', symbol: '€' }] },
    }))
    adminServer.on('GET /upstream-accounts', () => ({
      body: {
        items: [
          {
            id: minimaxId,
            name: 'MiniMax-Live',
            state: 'ACTIVE',
            console_state: 'ACTIVE',
            gateway_state: 'ACTIVE',
            syncStatus: 'SYNCED',
            updatedAt: '2026-12-05T10:00:00.000Z',
            balances: minimaxBalances,
          },
          {
            id: emptyId,
            name: 'Empty-Upstream',
            state: 'ACTIVE',
            console_state: 'ACTIVE',
            gateway_state: 'ACTIVE',
            syncStatus: 'SYNCED',
            updatedAt: '2026-12-05T10:00:00.000Z',
            balances: [],
          },
          {
            id: unavailableId,
            name: 'Offline-Upstream',
            state: 'ACTIVE',
            console_state: 'ACTIVE',
            syncStatus: 'SYNCED',
            updatedAt: '2026-12-05T10:00:00.000Z',
          },
          {
            id: ambiguousId,
            name: 'Multi-Active-Upstream',
            state: 'ACTIVE',
            syncStatus: 'SYNCED',
            updatedAt: '2026-12-05T10:00:00.000Z',
            balances: [
              balance('CNY', '9000000000000000000', '1'),
              balance('USD', '1000000000000000000', '5000000000000000000'),
            ],
          },
        ],
        limit: 20,
        offset: 0,
        gateway_state_available: true,
      },
    }))
    adminServer.on(`GET /upstream-accounts/${minimaxId}/balances`, () => ({
      body: {
        items: [...minimaxBalances, balance('GBP', '2000000000000000000', '0')],
      },
    }))
    adminServer.on(
      `GET /upstream-accounts/${minimaxId}/balance`,
      ({ params }) => ({
        body: balance(String(params.currency ?? 'EUR'), '0', '0'),
      })
    )
  })

  it('symptom: upstream accounts page hides CNY balances and defaults the balance sheet strictly to USD', async () => {
    const { screen } = await renderApp('/upstream-accounts')
    await expect.element(screen.getByText('MiniMax-Live')).toBeVisible()
    await expect.element(screen.getByText('491.7624')).toBeVisible()
    await expect
      .element(screen.getByText('491.7624'))
      .toHaveAttribute('title', '491.7624019')
    await expect.element(screen.getByText('8.2375')).toBeVisible()
    await expect.element(screen.getByText('50.00')).toBeVisible()
    await expect.element(screen.getByText('暂无余额')).toBeVisible()

    await userEvent.click(screen.getByText('491.7624'))

    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(`GET /upstream-accounts/${minimaxId}/balances`)
      ).toHaveLength(1)
    )
    expect(
      adminServer.requestsTo(`GET /upstream-accounts/${minimaxId}/balance`)
    ).toHaveLength(0)
    await expect.element(screen.getByText('全部已入账币种')).toBeVisible()
    const sheet = screen.getByRole('dialog', { name: '上游账户余额' })
    await expect.element(sheet.getByText('491.7624019')).toBeVisible()
    await expect.element(sheet.getByText('8.2375981')).toBeVisible()
    await expect.element(sheet.getByText('50.00')).toBeVisible()

    await userEvent.click(sheet.getByLabelText('查询其他币种'))
    await userEvent.fill(screen.getByPlaceholder('搜索'), 'eur')
    await userEvent.click(screen.getByRole('option', { name: 'EUR · 欧元' }))
    await userEvent.click(
      sheet.getByRole('button', { name: '查询', exact: true })
    )

    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(`GET /upstream-accounts/${minimaxId}/balance`)
      ).toHaveLength(1)
    )
    expect(
      adminServer.requestsTo(`GET /upstream-accounts/${minimaxId}/balance`)[0]
        .params.currency
    ).toBe('EUR')
  })

  it('prefills recharge dialog currency with the account active currency instead of hardcoded USD', async () => {
    const { screen } = await renderApp('/upstream-accounts')
    await expect.element(screen.getByText('MiniMax-Live')).toBeVisible()
    const row = screen.getByRole('row', { name: /MiniMax-Live/ })
    await userEvent.click(row.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '登记充值' }))
    await expect.element(screen.getByLabelText('币种')).toHaveTextContent('CNY')
  })

  it('offers currencies from the balance detail even if the account list and directory omit them', async () => {
    const { screen } = await renderApp('/upstream-accounts')
    await userEvent.click(screen.getByText('491.7624'))
    const sheet = screen.getByRole('dialog', { name: '上游账户余额' })
    await expect
      .element(sheet.getByText('GBP', { exact: true }).first())
      .toBeVisible()
    await userEvent.click(sheet.getByLabelText('查询其他币种'))
    await userEvent.click(
      screen.getByRole('option', { name: 'GBP', exact: true })
    )
    await userEvent.click(
      sheet.getByRole('button', { name: '查询', exact: true })
    )
    await vi.waitFor(() => {
      expect(
        adminServer.requestsTo(`GET /upstream-accounts/${minimaxId}/balance`)
      ).toEqual([expect.objectContaining({ params: { currency: 'GBP' } })])
    })
  })

  it.each([
    ['Multi-Active-Upstream', '登记充值'],
    ['Multi-Active-Upstream', '调账'],
    ['Offline-Upstream', '登记充值'],
    ['Offline-Upstream', '调账'],
    ['Empty-Upstream', '登记充值'],
  ])(
    'symptom: %s defaults a financial operation (%s) to an unconfirmed currency',
    async (account, action) => {
      const { screen } = await renderApp('/upstream-accounts')
      const row = screen.getByRole('row', { name: new RegExp(account) })
      await userEvent.click(row.getByRole('button', { name: '更多操作' }))
      await userEvent.click(screen.getByRole('menuitem', { name: action }))
      await expect
        .element(screen.getByLabelText('币种'))
        .toHaveTextContent('请选择')
    }
  )
})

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
const balanceChannelId = '40000000-0000-4000-8000-000000000015'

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
    const sheet = screen.getByRole('dialog', { name: '上游账户详情' })
    await expect.element(sheet.getByText('491.7624019').first()).toBeVisible()
    await expect.element(sheet.getByText('8.2375981')).toBeVisible()
    await expect.element(sheet.getByText('50.00').first()).toBeVisible()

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

  it('symptom: funds reserved for in-flight requests are shown as spendable', async () => {
    adminServer.on('GET /upstream-accounts', () => ({
      body: {
        items: [
          {
            id: minimaxId,
            name: 'MiniMax-Live',
            state: 'ACTIVE',
            gateway_state: 'ACTIVE',
            syncStatus: 'SYNCED',
            balances: [
              balance(
                'CNY',
                '88400000000000000000',
                '0',
                '7100000000000000000'
              ),
            ],
          },
        ],
        total: 1,
      },
    }))
    const { screen } = await renderApp('/upstream-accounts')
    const row = screen.getByRole('row', { name: /MiniMax-Live/ })
    await expect.element(row.getByText('81.30')).toBeVisible()
    await expect.element(row.getByText('7.10')).toBeVisible()
  })

  it('does not resend the account name when only its state is changed', async () => {
    const endpoint = `PATCH /upstream-accounts/${minimaxId}`
    adminServer.on(endpoint, () => ({
      body: { id: minimaxId, name: 'MiniMax-Live', state: 'DISABLED' },
    }))
    const { screen } = await renderApp('/upstream-accounts')
    const row = screen.getByRole('row', { name: /MiniMax-Live/ })
    await userEvent.click(row.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '编辑' }))
    const dialog = screen.getByRole('dialog', { name: '编辑上游账户' })
    await userEvent.click(dialog.getByRole('combobox', { name: '账户状态' }))
    await userEvent.click(screen.getByRole('option', { name: '已停用' }))
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await expect.element(dialog).not.toBeInTheDocument()
    expect(adminServer.requestsTo(endpoint).map(({ body }) => body)).toEqual([
      { state: 'DISABLED', expected_state: 'ACTIVE' },
    ])
  })

  it('queries the configured channel and shows zero supplier credits separately from ledger funds', async () => {
    adminServer.on('GET /channels', () => ({
      body: {
        items: [
          {
            id: balanceChannelId,
            name: 'Kie',
            baseUrl: 'https://api.kie.ai',
            state: 'DRAFT',
          },
        ],
        total: 1,
      },
    }))
    adminServer.on(
      `GET /upstream-accounts/${minimaxId}/accounting-connections`,
      () => ({
        body: {
          items: [
            {
              id: 'relay-balance',
              channel_id: balanceChannelId,
              active: true,
              revision: 1,
              balance: {
                path: '/api/v1/chat/credit',
                amount_path: 'data',
                unit: 'credits',
              },
            },
          ],
        },
      })
    )

    const creditsEndpoint = `GET /upstream-accounts/${minimaxId}/provider-balance`
    adminServer.on(creditsEndpoint, () => ({
      body: {
        channel_id: balanceChannelId,
        amount: '0',
        unit: 'credits',
        observed_at: '2026-12-10T02:00:00Z',
      },
    }))
    const { screen } = await renderApp('/upstream-accounts')
    await userEvent.click(screen.getByRole('button', { name: 'MiniMax-Live' }))
    const sheet = screen.getByRole('dialog', { name: '上游账户详情' })
    const checkCredits = sheet.getByRole('button', { name: '查询上游额度' })
    await expect.element(checkCredits).toBeEnabled()
    expect(adminServer.requestsTo(creditsEndpoint)).toHaveLength(0)
    await userEvent.click(checkCredits)
    await expect.element(sheet.getByText('0 credits')).toBeVisible()
    await expect.element(sheet.getByText('491.7624019').first()).toBeVisible()
    expect(adminServer.requestsTo(creditsEndpoint)).toEqual([
      expect.objectContaining({ params: { channel_id: balanceChannelId } }),
    ])
  })

  it('symptom: an upstream with a configured balance query is hidden unless it uses the Kie hostname', async () => {
    adminServer.on('GET /channels', () => ({
      body: {
        items: [
          {
            id: balanceChannelId,
            name: 'Configured Relay',
            baseUrl: 'https://relay.example.test',
            state: 'DRAFT',
          },
        ],
        total: 1,
      },
    }))
    adminServer.on(
      `GET /upstream-accounts/${minimaxId}/accounting-connections`,
      () => ({
        body: {
          items: [
            {
              id: 'relay-balance',
              channel_id: balanceChannelId,
              active: true,
              revision: 1,
              balance: {
                path: '/quota',
                amount_path: 'quota.remaining',
                unit: 'requests',
              },
            },
          ],
        },
      })
    )

    adminServer.on(
      `GET /upstream-accounts/${minimaxId}/provider-balance`,
      () => ({
        body: {
          channel_id: balanceChannelId,
          amount: '12.5',
          unit: 'requests',
          observed_at: '2026-12-10T02:00:00Z',
        },
      })
    )
    const { screen } = await renderApp('/upstream-accounts')
    await userEvent.click(screen.getByRole('button', { name: 'MiniMax-Live' }))
    const sheet = screen.getByRole('dialog', { name: '上游账户详情' })
    await userEvent.click(sheet.getByRole('button', { name: '查询上游额度' }))
    await expect.element(sheet.getByText('12.5 requests')).toBeVisible()
  })

  it('prefills recharge dialog currency with the account active currency instead of hardcoded USD', async () => {
    const { screen } = await renderApp('/upstream-accounts')
    await expect.element(screen.getByText('MiniMax-Live')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'MiniMax-Live' }))
    const funds = screen.getByRole('region', { name: /本地资金/ })
    await userEvent.click(funds.getByRole('button', { name: '登记充值' }))
    const recharge = screen.getByRole('dialog', { name: '登记上游充值' })
    await expect
      .element(recharge.getByLabelText('币种', { exact: true }))
      .toHaveTextContent('CNY')
  })

  it('registers a recharge from local funds and returns to the refreshed account detail', async () => {
    const endpoint = `POST /upstream-accounts/${minimaxId}/recharges`
    let posted = false
    adminServer.on(`GET /upstream-accounts/${minimaxId}/balances`, () => ({
      body: {
        items: [
          balance(
            'CNY',
            posted ? '20000000000000000000' : '12000000000000000000',
            '0'
          ),
        ],
      },
    }))
    adminServer.on(endpoint, () => {
      posted = true
      return { status: 201, body: {} }
    })
    const { screen } = await renderApp('/upstream-accounts')
    await userEvent.click(screen.getByRole('button', { name: 'MiniMax-Live' }))
    const funds = screen.getByRole('region', { name: /本地资金/ })
    await expect.element(funds.getByText('12.00').first()).toBeVisible()
    await userEvent.click(funds.getByRole('button', { name: '登记充值' }))
    const recharge = screen.getByRole('dialog', { name: '登记上游充值' })
    await userEvent.fill(recharge.getByLabelText('充值金额'), '8')
    await userEvent.fill(
      recharge.getByLabelText('付款单号或上游流水号'),
      'supplier-receipt-12'
    )
    await userEvent.click(recharge.getByRole('button', { name: '确认登记' }))
    await expect.element(recharge).not.toBeInTheDocument()
    await expect.element(funds.getByText('20.00').first()).toBeVisible()
    expect(adminServer.requestsTo(endpoint)).toEqual([
      expect.objectContaining({
        body: expect.objectContaining({
          amount_decimal: '8',
          currency: 'CNY',
          external_ref: 'supplier-receipt-12',
        }),
      }),
    ])
  })

  it('offers currencies from the balance detail even if the account list and directory omit them', async () => {
    const { screen } = await renderApp('/upstream-accounts')
    await userEvent.click(screen.getByText('491.7624'))
    const sheet = screen.getByRole('dialog', { name: '上游账户详情' })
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
      if (action === '登记充值') {
        await userEvent.click(screen.getByRole('button', { name: account }))
        const funds = screen.getByRole('region', { name: /本地资金/ })
        await userEvent.click(funds.getByRole('button', { name: action }))
      } else {
        const row = screen.getByRole('row', { name: new RegExp(account) })
        await userEvent.click(row.getByRole('button', { name: '更多操作' }))
        await userEvent.click(screen.getByRole('menuitem', { name: action }))
      }
      await expect
        .element(screen.getByLabelText('币种', { exact: true }))
        .toHaveTextContent('请选择')
    }
  )
})

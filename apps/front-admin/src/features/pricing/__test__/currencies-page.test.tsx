import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type Currency } from '@/api/currencies'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

beforeEach(() => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
})

it('opens currency management and creates, edits and confirms deletion of a currency', async () => {
  const items = new Map<string, Currency>()
  adminServer.on('GET /currencies', () => ({
    body: { items: [...items.values()] },
  }))
  adminServer.on('POST /currencies', ({ body }) => {
    const currency = body as Currency
    items.set(currency.code, currency)
    return { status: 201, body: currency }
  })
  adminServer.on('PUT /currencies/EUR', ({ body }) => {
    const currency = { code: 'EUR', ...(body as Omit<Currency, 'code'>) }
    items.set('EUR', currency)
    return { body: currency }
  })
  adminServer.on('DELETE /currencies/EUR', () => {
    items.delete('EUR')
    return { status: 204, body: null }
  })

  const { screen } = await renderApp('/currencies')
  await expect
    .element(screen.getByRole('heading', { name: '币种与汇率' }))
    .toBeVisible()
  await expect
    .element(screen.getByRole('tab', { name: '币种管理', selected: true }))
    .toBeVisible()
  await expect.element(screen.getByText('暂无币种')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: '新增币种' }))
  const createDialog = screen.getByRole('dialog', { name: '新增币种' })
  await userEvent.fill(createDialog.getByLabelText('币种代码'), 'eur')
  await userEvent.fill(createDialog.getByLabelText('币种名称'), 'Euro')
  await userEvent.fill(createDialog.getByLabelText(/显示符号/), '€')
  await userEvent.click(createDialog.getByRole('button', { name: '保存' }))
  const row = screen.getByRole('row', { name: /EUR/ })
  await expect.element(row.getByText('Euro')).toBeVisible()
  await expect.element(row.getByText('2 位')).toBeVisible()
  expect(adminServer.requestsTo('POST /currencies')).toEqual([
    expect.objectContaining({
      body: { code: 'EUR', name: 'Euro', symbol: '€', minor_digits: 2 },
    }),
  ])

  await userEvent.click(row.getByRole('button', { name: '更多操作' }))
  await userEvent.click(screen.getByRole('menuitem', { name: '编辑' }))
  const editDialog = screen.getByRole('dialog', { name: '编辑币种' })
  await expect.element(editDialog.getByLabelText('币种代码')).toBeDisabled()
  await userEvent.fill(editDialog.getByLabelText('币种名称'), '欧元')
  await userEvent.fill(editDialog.getByLabelText(/显示符号/), '')
  await userEvent.click(editDialog.getByRole('button', { name: '保存' }))
  await expect.element(row.getByText('欧元')).toBeVisible()
  expect(adminServer.requestsTo('PUT /currencies/EUR')).toEqual([
    expect.objectContaining({
      body: { name: '欧元', symbol: null, minor_digits: 2 },
    }),
  ])

  await userEvent.click(row.getByRole('button', { name: '更多操作' }))
  await userEvent.click(screen.getByRole('menuitem', { name: '删除' }))
  const confirmDialog = screen.getByRole('alertdialog', { name: '删除币种' })
  await expect.element(confirmDialog.getByText(/EUR/)).toBeVisible()
  expect(adminServer.requestsTo('DELETE /currencies/EUR')).toHaveLength(0)
  await userEvent.click(confirmDialog.getByRole('button', { name: '删除' }))
  await expect.element(screen.getByText('暂无币种')).toBeVisible()
  expect(adminServer.requestsTo('DELETE /currencies/EUR')).toHaveLength(1)
})

it('creates a currency without a minor unit when zero decimal places are chosen', async () => {
  adminServer.on('GET /currencies', () => ({ body: { items: [] } }))
  adminServer.on('POST /currencies', ({ body }) => ({ status: 201, body }))

  const { screen } = await renderApp('/currencies')
  await userEvent.click(screen.getByRole('button', { name: '新增币种' }))
  const dialog = screen.getByRole('dialog', { name: '新增币种' })
  await userEvent.fill(dialog.getByLabelText('币种代码'), 'JPY')
  await userEvent.fill(dialog.getByLabelText('币种名称'), '日元')
  await userEvent.click(
    dialog.getByRole('combobox', { name: '最小货币单位小数位' })
  )
  await userEvent.click(screen.getByRole('option', { name: '0 位（如 JPY）' }))
  await userEvent.click(dialog.getByRole('button', { name: '保存' }))
  await expect
    .poll(() => adminServer.requestsTo('POST /currencies'))
    .toEqual([
      expect.objectContaining({
        body: { code: 'JPY', name: '日元', symbol: null, minor_digits: 0 },
      }),
    ])
})

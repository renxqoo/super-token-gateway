import '@/styles/index.css'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

beforeEach(() => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
})

async function chooseSource() {
  adminServer.on('GET /finance/transfers', () => ({ body: { items: [] } }))
  adminServer.on('GET /users', () => ({
    body: {
      items: [
        { id: 'alice', display_name: 'Alice', email: 'alice@test.org' },
        { id: 'bob', display_name: 'Bob', email: 'bob@test.org' },
      ],
    },
  }))
  const first = {
    id: 'source',
    name: 'First',
    enabled: true,
    currency: 'POINTS',
  }
  adminServer.on('GET /billing-accounts', ({ params }) => {
    if (params.owner_user_id === 'alice') {
      return {
        body: { items: [first, { ...first, id: 'extra', name: 'Extra' }] },
      }
    }
    if (params.owner_user_id !== 'bob') return { body: { items: [] } }
    return {
      body: {
        items: [
          first,
          { ...first, id: 'target', name: 'Second' },
          { ...first, id: 'other', name: 'Foreign', currency: 'USD' },
        ],
      },
    }
  })
  for (const id of ['source', 'target']) {
    adminServer.on(
      'GET /finance/billing-accounts/' + id + '/transfer-balance',
      () => ({
        body: {
          currency: 'POINTS',
          available_atoms:
            id === 'source' ? '9000000000000000001' : '2000000000000000000',
          transferable_atoms: id === 'source' ? '3000000000000000001' : '0',
          blocked: null,
        },
      })
    )
  }
  const post = 'POST /finance/transfers'
  adminServer.on(post, () => 'network-error')
  const { screen } = await renderApp('/finance/transfers')
  const click = (name: string) =>
    userEvent.click(screen.getByRole('button', { name, exact: true }))
  await click('新建划转')
  async function select(label: string, name: RegExp) {
    await userEvent.click(screen.getByLabelText(label, { exact: true }))
    await userEvent.click(screen.getByRole('option', { name }))
  }
  await select('转出用户', /Alice/)
  await select('转出账户', /First/)
  return { screen, click, post, select }
}

it('excludes the source user from recipients even with multiple accounts', async () => {
  const { screen } = await chooseSource()
  await userEvent.click(screen.getByLabelText('转入用户', { exact: true }))
  await expect
    .element(screen.getByRole('option', { name: /Bob/ }))
    .toBeVisible()
  await expect
    .element(screen.getByRole('option', { name: /Alice/ }))
    .not.toBeInTheDocument()
})

async function chooseWallets() {
  const { screen, click, post, select } = await chooseSource()
  await select('转入用户', /Bob/)
  await userEvent.click(screen.getByLabelText('转入账户', { exact: true }))
  const second = screen.getByRole('option', { name: /Second/ })
  await expect.element(second).toBeVisible()
  await expect
    .element(screen.getByRole('option', { name: /First|Foreign/ }))
    .not.toBeInTheDocument()
  await userEvent.click(second)
  return { screen, click, post }
}

it('keeps confirmation reachable with a 500-character reason on a narrow screen', async () => {
  await page.viewport(320, 480)
  const { screen, click } = await chooseWallets()
  await click('全部划转')
  await userEvent.fill(screen.getByLabelText(/划转原因/), '结算'.repeat(250))
  await click('核对划转')
  const confirm = screen.getByRole('button', { name: '确认划转' })
  await expect.element(confirm).toBeVisible()
  await expect
    .element(screen.getByRole('alertdialog').getByText('结算'.repeat(250)))
    .toBeVisible()
  confirm.element().scrollIntoView({ block: 'nearest' })
  await expect
    .poll(() => confirm.element().getBoundingClientRect().bottom, {
      timeout: 1500,
    })
    .toBeLessThanOrEqual(window.innerHeight)
})

it('excludes self and foreign currencies, previews paid funds and retries with the same reference only after confirmation', async () => {
  const { screen, click, post } = await chooseWallets()
  await userEvent.fill(screen.getByLabelText('划转金额'), '4')
  await expect.element(screen.getByText('金额超过可划转余额')).toBeVisible()
  await click('全部划转')
  await expect
    .element(screen.getByLabelText('划转金额'))
    .toHaveValue('3.000000000000000001')
  await expect
    .element(screen.getByText(/2\.00 → 5\.000000000000000001/))
    .toBeVisible()
  await expect
    .element(screen.getByRole('button', { name: '核对划转' }))
    .toBeDisabled()
  await userEvent.fill(screen.getByLabelText(/划转原因/), '归并余额')
  await click('核对划转')
  await expect.element(screen.getByRole('alertdialog')).toBeVisible()
  expect(adminServer.requestsTo(post)).toHaveLength(0)
  await click('确认划转')
  await expect.element(screen.getByText('无法连接到服务器')).toBeVisible()
  const original = adminServer.requestsTo(post)[0].body
  expect(original).toMatchObject({
    currency: 'POINTS',
    source_account_id: 'source',
    target_account_id: 'target',
    source_user_id: 'alice',
    target_user_id: 'bob',
    reason: '归并余额',
    amount_decimal: '3.000000000000000001',
    external_ref: expect.any(String),
  })
  adminServer.on(post, () => ({ body: { id: 'receipt', replayed: true } }))
  await click('按原参考号重试')
  await click('确认划转')
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument()
  expect(adminServer.requestsTo(post).map((r) => r.body)).toEqual([
    original,
    original,
  ])
})

it('opens the exact double-entry journal from the selected transfer receipt', async () => {
  const id = '233d3e9b-6846-443d-96c7-b86174bb15ba'
  adminServer.on('GET /finance/transfers', () => ({
    body: {
      items: [
        {
          id,
          source_account_name: 'Alpha',
          target_account_name: 'Beta',
          source_email: 'alice@test.org',
          target_email: 'bob@test.org',
          actor_email: 'operator@test.org',
          amount_atoms: '1000000000000000000',
          currency: 'USD',
          reason: '迁移账户',
          created_at: '2026-12-01T00:00:00Z',
          source_before_atoms: '1000000000000000000',
          source_after_atoms: '0',
          target_before_atoms: '5000000000000000000',
          target_after_atoms: '6000000000000000000',
        },
      ],
    },
  }))
  const entries = 'GET /finance/ledger-entries'
  adminServer.on(entries, () => ({ body: { items: [] } }))
  const { screen } = await renderApp('/finance/transfers')
  await userEvent.click(screen.getByRole('button', { name: '查看详情' }))
  await expect.element(screen.getByText('迁移账户')).toBeVisible()
  await expect.element(screen.getByText(/^6\.00\s*USD$/)).toBeVisible()
  await userEvent.click(screen.getByRole('link', { name: '查看双方账本分录' }))
  await expect
    .poll(() => adminServer.requestsTo(entries).at(-1)?.params.journal_id)
    .toBe(id)
})

it('checks the original reference after a lost response and prevents resubmission of a completed transfer', async () => {
  const { screen, click, post } = await chooseWallets()
  await click('全部划转')
  await userEvent.fill(screen.getByLabelText(/划转原因/), '归并余额')
  await click('核对划转')
  const receipt = '47c92180-b65a-4136-9d7e-ddf5dd702dce'
  adminServer.on('GET /finance/transfers', ({ params }) => ({
    body: {
      items: params.reference
        ? [{ id: receipt, external_ref: params.reference }]
        : [],
    },
  }))
  await click('确认划转')
  await expect.element(screen.getByText('划转已完成')).toBeVisible()
  const submissions = adminServer.requestsTo(post)
  expect(submissions).toHaveLength(1)
  const order = submissions[0].body as { external_ref: string }
  expect(
    adminServer
      .requestsTo('GET /finance/transfers')
      .some(({ params }) => params.reference === order.external_ref)
  ).toBe(true)
  await expect
    .element(screen.getByRole('button', { name: '按原参考号重试' }))
    .not.toBeInTheDocument()
})

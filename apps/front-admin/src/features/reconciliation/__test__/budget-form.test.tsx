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

it('does not cover a save button at the bottom of the window with the success notification', async () => {
  await page.viewport(1000, 800)
  adminServer.on('GET /currencies', () => ({
    body: { items: [{ code: 'USD', name: '美元', symbol: '$' }] },
  }))
  adminServer.on('GET /finance/reconciliation/budgets', () => ({
    body: { items: [] },
  }))
  adminServer.on('GET /finance/reconciliation/policies', () => ({
    body: { items: [] },
  }))
  adminServer.on('PUT /finance/reconciliation/budgets/USD', () => ({
    body: {},
  }))
  const { screen } = await renderApp('/reconciliation')
  await userEvent.click(screen.getByRole('tab', { name: '自动核销规则' }))
  await userEvent.click(screen.getByLabelText('币种', { exact: true }))
  await userEvent.click(screen.getByRole('option', { name: 'USD · 美元' }))
  await userEvent.fill(screen.getByLabelText('核销额度上限'), '1')
  const save = screen.getByRole('button', { name: '保存额度' })
  await expect.element(save).toBeVisible()
  await page.viewport(
    1000,
    Math.ceil(save.element().getBoundingClientRect().bottom) + 24
  )
  await userEvent.click(save)

  const message = screen.getByText('自动核销额度已保存')
  await expect.element(message).toBeVisible()
  const notification = message.element().closest('li')!
  await expect.poll(() => getComputedStyle(notification).opacity).toBe('1')

  const covered = notification.getBoundingClientRect()
  const button = save.element().getBoundingClientRect()
  expect(
    covered.left < button.right &&
      covered.right > button.left &&
      covered.top < button.bottom &&
      covered.bottom > button.top
  ).toBe(false)
})

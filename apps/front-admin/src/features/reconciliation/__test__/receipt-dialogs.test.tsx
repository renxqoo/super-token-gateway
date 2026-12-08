import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { beforeEach, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { SubmitReceiptDialog } from '../receipt-dialogs'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

beforeEach(() => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
})

const requestId = 'aaaaaaaa-1111-4111-8111-111111111111'
const attemptId = 'aaaaaaaa-2222-4222-8222-222222222222'
const accountId = 'aaaaaaaa-3333-4333-8333-333333333333'
const channelId = 'aaaaaaaa-4444-4444-8444-444444444444'

it('symptom: a business-rejected receipt closes as if it were accepted', async () => {
  const endpoint = 'POST /finance/reconciliation/receipts'
  adminServer.on('GET /currencies', () => ({
    body: { items: [{ code: 'USD', name: '美元', symbol: '$' }] },
  }))
  adminServer.on(endpoint, ({ body }) => {
    const evidence = (body as { receipts: { evidence_ref: string }[] })
      .receipts[0]?.evidence_ref
    return {
      body: {
        results: [
          {
            attempt_id: attemptId,
            status:
              evidence === 'verified-receipt' ? 'accepted' : 'receipt_conflict',
          },
        ],
      },
    }
  })
  const closed = vi.fn()
  const screen = await render(
    <QueryClientProvider client={new QueryClient()}>
      <SubmitReceiptDialog onClose={closed} />
    </QueryClientProvider>
  )
  await userEvent.fill(
    screen.getByLabelText('请求 ID', { exact: true }),
    requestId
  )
  await userEvent.fill(screen.getByLabelText('上游调用 ID'), attemptId)
  await userEvent.fill(screen.getByLabelText('上游账户 ID'), accountId)
  await userEvent.fill(screen.getByLabelText('渠道 ID'), channelId)
  await userEvent.click(screen.getByLabelText('上游币种'))
  await userEvent.click(screen.getByRole('option', { name: 'USD · 美元' }))
  await userEvent.fill(screen.getByLabelText('上游请求 ID'), 'provider-1')
  await userEvent.fill(screen.getByLabelText('凭证编号'), 'conflicting-receipt')
  await userEvent.fill(screen.getByLabelText('上游成本金额'), '2')
  const submit = screen.getByRole('button', { name: '提交凭证' })
  await userEvent.click(submit)
  await expect
    .element(screen.getByRole('alert'), { timeout: 2500 })
    .toHaveTextContent(/receipt_conflict/)
  expect(closed).not.toHaveBeenCalled()

  await userEvent.fill(screen.getByLabelText('凭证编号'), 'verified-receipt')
  await userEvent.click(submit)
  await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce())
  expect(adminServer.requestsTo(endpoint)).toHaveLength(2)
})

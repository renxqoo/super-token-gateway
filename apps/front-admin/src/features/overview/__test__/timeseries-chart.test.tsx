import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { beforeEach, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { OverviewTimeseries } from '../timeseries-chart'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const usage = {
  bucket: '2026-12-02',
  request_count: 1,
  input_tokens: 7,
  output_tokens: 5,
  cached_input_tokens: 3,
  reasoning_tokens: 2,
}

beforeEach(() => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  adminServer.on('GET /analytics/timeseries', () => ({
    body: {
      items: [
        {
          ...usage,
          currency: 'USD',
          customer_atoms: '2000000000000000000',
          customer_decimal: '2',
        },
        {
          ...usage,
          currency: 'CNY',
          customer_atoms: '3000000000000000000',
          customer_decimal: '3',
        },
      ],
    },
  }))
})

function renderChart() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <OverviewTimeseries />
    </QueryClientProvider>
  )
}

it('symptom: the unfiltered revenue trend combines USD and CNY in one amount', async () => {
  const screen = await renderChart()
  await userEvent.click(screen.getByRole('button', { name: '按天' }))
  await userEvent.click(screen.getByRole('button', { name: '账单金额' }))
  await expect
    .element(screen.getByRole('img', { name: /账单金额.*USD/ }), {
      timeout: 2500,
    })
    .toBeVisible()
  await expect
    .element(screen.getByRole('img', { name: /账单金额.*CNY/ }))
    .toBeVisible()
  await expect.element(screen.getByText('2 USD', { exact: true })).toBeVisible()
  await expect.element(screen.getByText('3 CNY', { exact: true })).toBeVisible()
})

it('symptom: total Token usage adds reasoning already included in output', async () => {
  const screen = await renderChart()
  await userEvent.click(screen.getByRole('button', { name: '按天' }))
  await userEvent.click(screen.getByRole('button', { name: 'Token 用量' }))
  await expect
    .element(screen.getByText(/区间合计/), { timeout: 2500 })
    .toHaveTextContent(/^区间合计（Token 用量）：30$/)
  await expect
    .element(screen.getByRole('img', { name: 'Token 用量趋势图' }))
    .toBeVisible()
})

it.each([
  [3, 8],
  [12, 5],
])(
  'symptom: repeated local hour doubles the request total for counts %i and %i',
  async (first, second) => {
    adminServer.on('GET /analytics/timeseries', () => ({
      body: {
        granularity: 'hour',
        items: [first, second].map((request_count, index) => ({
          bucket: index === 0 ? '2026-11-01T05:00:00Z' : '2026-11-01T06:00:00Z',
          request_count,
          currency: 'USD',
          customer_atoms: '0',
          customer_decimal: '0',
          input_tokens: 0,
          output_tokens: 0,
          cached_input_tokens: 0,
          reasoning_tokens: 0,
        })),
      },
    }))
    const screen = await renderChart()
    await expect
      .element(screen.getByText(/区间合计/))
      .toHaveTextContent(new RegExp(`^区间合计（请求数）：${first + second}$`))
  }
)

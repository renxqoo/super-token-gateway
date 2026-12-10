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

it.each([89, 90, 91, 366, 730])(
  'property: day chart retains both ends of a %i-day usage history',
  async (span) => {
    const first = '2024-01-01'
    const last = new Date(Date.UTC(2024, 0, 1 + span))
      .toISOString()
      .slice(0, 10)
    adminServer.on('GET /analytics/timeseries', () => ({
      body: {
        items: [
          { ...usage, bucket: last, request_count: 23 },
          { ...usage, bucket: first, request_count: 11 },
        ].map((point) => ({
          ...point,
          currency: 'USD',
          customer_atoms: '0',
          customer_decimal: '0',
        })),
      },
    }))
    const screen = await renderChart()
    await userEvent.click(screen.getByRole('button', { name: '按天' }))
    const chart = screen.getByRole('img', { name: /请求数趋势图/ })
    await expect
      .element(screen.getByText(/区间合计/))
      .toHaveTextContent(/^区间合计（请求数）：34$/)
    const buckets = [...chart.element().querySelectorAll('[data-bucket]')]
    await userEvent.hover(buckets[0]!)
    await expect.element(screen.getByText(first, { exact: true })).toBeVisible()
    await expect.element(screen.getByText(/请求 11 · 输入/)).toBeVisible()
    await userEvent.hover(buckets.at(-1)!)
    await expect.element(screen.getByText(last, { exact: true })).toBeVisible()
    await expect.element(screen.getByText(/请求 23 · 输入/)).toBeVisible()
  }
)

it.each([
  {
    day: '2026-03-08',
    hours: 23,
    midnight: '00:00:00 -05:00',
    offsets: ['06:00:00Z', '07:00:00Z'],
    labels: ['01:00:00 -05:00', '03:00:00 -04:00'],
  },
  {
    day: '2026-11-01',
    hours: 25,
    midnight: '00:00:00 -04:00',
    offsets: ['05:00:00Z', '06:00:00Z'],
    labels: ['01:00:00 -04:00', '01:00:00 -05:00'],
  },
  {
    day: '2026-11-02',
    hours: 24,
    midnight: '00:00:00 -05:00',
    offsets: ['06:00:00Z', '07:00:00Z'],
    labels: ['01:00:00 -05:00', '02:00:00 -05:00'],
  },
])(
  'property: every physical hour has one plotted bucket on a $hours-hour local day',
  async ({ day, hours, midnight, offsets, labels }) => {
    const counts = [3, 8]
    const items = offsets
      .map((offset, index) => ({
        bucket: day + 'T' + offset,
        request_count: counts[index]!,
        customer_atoms: '0',
        customer_decimal: '0',
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        reasoning_tokens: 0,
        currency: 'USD',
      }))
      .reverse()
    adminServer.on('GET /analytics/timeseries', () => ({
      body: { granularity: 'hour', items },
    }))
    const screen = await renderChart()
    const chart = screen.getByRole('img', { name: '请求数趋势图' })
    await expect
      .element(screen.getByText(/区间合计/))
      .toHaveTextContent(/^区间合计（请求数）：11$/)
    const buckets = [...chart.element().querySelectorAll('[data-bucket]')]
    expect(buckets).toHaveLength(hours)
    await userEvent.hover(buckets[0]!)
    await expect
      .element(screen.getByText(day + ' ' + midnight, { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText(/请求 0 · 输入/)).toBeVisible()
    for (const [index, label] of labels.entries()) {
      await userEvent.hover(buckets[index + 1]!)
      await expect
        .element(screen.getByText(day + ' ' + label, { exact: true }))
        .toBeVisible()
      await expect
        .element(
          screen.getByText('请求 ' + counts[index] + ' · 输入', {
            exact: false,
          })
        )
        .toBeVisible()
    }
  }
)

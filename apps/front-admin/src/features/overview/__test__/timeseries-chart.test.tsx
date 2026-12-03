import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { parityApi } from '@/api'
import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { OverviewTimeseries } from '../timeseries-chart'

vi.mock('@/api', () => ({
  parityApi: { getAnalyticsTimeseries: vi.fn() },
}))

it.each([
  [3, 8],
  [12, 5],
])(
  'symptom: repeated local hour doubles the request total for counts %i and %i',
  async (first, second) => {
    vi.mocked(parityApi.getAnalyticsTimeseries).mockResolvedValue({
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
    })
    const queryClient = new QueryClient()
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <OverviewTimeseries currency='USD' />
      </QueryClientProvider>
    )
    await expect
      .element(screen.getByText(/区间合计/))
      .toHaveTextContent(new RegExp(`^区间合计（请求数）：${first + second}$`))
  }
)

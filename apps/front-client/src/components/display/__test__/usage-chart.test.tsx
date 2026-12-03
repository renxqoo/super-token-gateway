import { expect, it } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { UsageChart } from '../usage-chart'

it.each([
  [3, 8],
  [12, 5],
])(
  'symptom: repeated local hour doubles the request total for counts %i and %i',
  async (first, second) => {
    const items = [first, second].map((request_count, index) => ({
      bucket: index === 0 ? '2026-11-01T05:00:00Z' : '2026-11-01T06:00:00Z',
      request_count,
      customer_atoms: '0',
      customer_decimal: '0',
      input_tokens: 0,
      output_tokens: 0,
      cached_input_tokens: 0,
      reasoning_tokens: 0,
    }))
    const screen = await render(
      <UsageChart items={items} currency='USD' granularity='hour' />
    )
    await userEvent.click(screen.getByRole('button', { name: '请求数' }))
    await expect
      .element(screen.getByText(/区间合计/))
      .toHaveTextContent(new RegExp(`^区间合计（请求数）：${first + second}$`))
  }
)

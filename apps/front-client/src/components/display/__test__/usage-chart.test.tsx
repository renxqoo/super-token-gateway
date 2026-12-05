import { expect, it } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { UsageChart } from '../usage-chart'

it('symptom: the usage trend counts reasoning twice in total Tokens', async () => {
  const screen = await render(
    <UsageChart
      currency='USD'
      granularity='day'
      items={[
        {
          bucket: '2026-12-02',
          request_count: 1,
          input_tokens: 7,
          output_tokens: 5,
          cached_input_tokens: 3,
          reasoning_tokens: 2,
          customer_atoms: '2000000000000000000',
          customer_decimal: '2',
        },
      ]}
    />
  )
  await userEvent.click(screen.getByRole('button', { name: 'Token 用量' }))
  await expect
    .element(screen.getByText(/区间合计/), { timeout: 2500 })
    .toHaveTextContent(/^区间合计（Token 用量）：15$/)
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

it('symptom: the hourly chart omits returned usage outside its plotted window from the total', async () => {
  const items = [
    { bucket: '2026-10-22T05:00:00Z', request_count: 4 },
    { bucket: '2026-11-01T05:00:00Z', request_count: 9 },
  ].map((item) => ({
    ...item,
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
    .toHaveTextContent(/^区间合计（请求数）：13$/)
})

it.each(['1', '17'])(
  'symptom: a net spend of %s atoms disappears when a charge and refund nearly cancel',
  async (net) => {
    const charge = 10n ** 37n
    const items = [charge, BigInt(net) - charge].map((atoms, index) => ({
      bucket: '2026-12-0' + (index + 1),
      request_count: 1,
      input_tokens: 0,
      cached_input_tokens: 0,
      output_tokens: 0,
      reasoning_tokens: 0,
      customer_atoms: atoms.toString(),
      customer_decimal:
        index === 0
          ? '10000000000000000000'
          : '-9999999999999999999.' + (10n ** 18n - BigInt(net)).toString(),
    }))
    const screen = await render(
      <UsageChart currency='USD' granularity='day' items={items} />
    )
    await expect
      .element(screen.getByText(/区间合计/))
      .toHaveTextContent('0.' + net.padStart(18, '0') + ' USD')
  }
)

it.each([
  ['9007199254740993', '9,007,199,254,740,999'],
  ['4', '10'],
])('counts %s cache-write tokens exactly once', async (writes, total) => {
  const screen = await render(
    <UsageChart
      currency='USD'
      granularity='day'
      items={[
        {
          bucket: '2026-12-01',
          request_count: 1,
          customer_atoms: '0',
          customer_decimal: '0',
          input_tokens: 1,
          output_tokens: 2,
          cached_input_tokens: 3,
          reasoning_tokens: 1,
          cache_write_tokens: writes,
        },
      ]}
    />
  )
  await userEvent.click(screen.getByRole('button', { name: 'Token 用量' }))
  await expect
    .element(screen.getByText(/区间合计/))
    .toHaveTextContent('区间合计（Token 用量）：' + total)
})

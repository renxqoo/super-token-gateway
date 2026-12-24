import { expect, it } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { UsageChart } from '../usage-chart'

it.each([89, 90, 91, 366, 730])(
  'property: every %i-day usage history keeps its earliest and latest plotted totals',
  async (span) => {
    const first = '2024-01-01'
    const last = new Date(Date.UTC(2024, 0, 1 + span))
      .toISOString()
      .slice(0, 10)
    const items = [
      { bucket: last, request_count: 23 },
      { bucket: first, request_count: 11 },
    ].map((point) => ({
      ...point,
      customer_atoms: '0',
      customer_decimal: '0',
      input_tokens: 0,
      output_tokens: 0,
      cached_input_tokens: 0,
      reasoning_tokens: 0,
    }))
    const screen = await render(
      <UsageChart items={items} currency='USD' granularity='day' />
    )
    await userEvent.click(screen.getByRole('button', { name: '请求数' }))
    const chart = screen.getByRole('img', { name: '请求数趋势图' })
    await expect
      .element(screen.getByText(/区间合计/))
      .toHaveTextContent(/^区间合计（请求数）：34$/)
    const buckets = [...chart.element().querySelectorAll('rect')]
    await userEvent.hover(buckets[0]!)
    await expect.element(screen.getByText(first, { exact: true })).toBeVisible()
    await expect.element(screen.getByText(/请求 11 · 输入/)).toBeVisible()
    await userEvent.hover(buckets.at(-1)!)
    await expect.element(screen.getByText(last, { exact: true })).toBeVisible()
    await expect.element(screen.getByText(/请求 23 · 输入/)).toBeVisible()
  }
)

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
          customer_atoms: '2000000000',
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
      }))
      .reverse()
    const screen = await render(
      <UsageChart items={items} currency='USD' granularity='hour' />
    )
    await userEvent.click(screen.getByRole('button', { name: '请求数' }))
    const chart = screen.getByRole('img', { name: '请求数趋势图' })
    await expect
      .element(screen.getByText(/区间合计/))
      .toHaveTextContent(/^区间合计（请求数）：11$/)
    const buckets = [...chart.element().querySelectorAll('rect')]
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
    const charge = 10n ** 28n
    const items = [charge, BigInt(net) - charge].map((atoms, index) => ({
      bucket: '2026-12-0' + (index + 1),
      request_count: 1,
      input_tokens: 0,
      cached_input_tokens: 0,
      output_tokens: 0,
      reasoning_tokens: 0,
      customer_atoms: atoms.toString(),
      customer_decimal: '0',
    }))
    const screen = await render(
      <UsageChart currency='USD' granularity='day' items={items} />
    )
    await expect
      .element(screen.getByText(/区间合计/))
      .toHaveTextContent('$0.' + net.padStart(9, '0'))
  }
)

it.each([
  ['9007199254740993', '9,007,199,254,740,999'],
  ['4', '10'],
])('counts %s cache-write tokens exactly once', async (writes, total) => {
  const screen = await render(
    <UsageChart
      currency='POINTS'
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

it('aligns daily chart across the full selected UTC window when fromDay and toDay are provided', async () => {
  const screen = await render(
    <UsageChart
      currency='USD'
      granularity='day'
      fromDay='2026-11-22'
      toDay='2026-12-21'
      items={[
        {
          bucket: '2026-12-20',
          request_count: 5,
          input_tokens: 100,
          output_tokens: 50,
          cached_input_tokens: 0,
          reasoning_tokens: 0,
          customer_atoms: '1000000000',
          customer_decimal: '1',
        },
      ]}
    />
  )
  await expect.element(screen.getByText('按 UTC 自然日统计')).toBeVisible()
  const chart = screen.getByRole('img', { name: '消费金额趋势图' })
  const buckets = [...chart.element().querySelectorAll('rect')]
  expect(buckets).toHaveLength(30)
  await userEvent.hover(buckets[0]!)
  await expect
    .element(screen.getByText('2026-11-22', { exact: true }))
    .toBeVisible()
  await expect.element(screen.getByText('UTC', { exact: true })).toBeVisible()
})

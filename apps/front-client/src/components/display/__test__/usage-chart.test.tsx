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
    .element(screen.getByText('15', { exact: true }), { timeout: 2500 })
    .toBeVisible()
  await expect
    .element(screen.getByRole('img', { name: 'Token 用量趋势图' }))
    .toBeVisible()
})

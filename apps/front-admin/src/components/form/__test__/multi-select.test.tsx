import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { MultiSelect } from '../multi-select'

const first = { value: 'channel-1', label: '华东' }
const second = { value: 'channel-2', label: '华北' }
it.each([
  [first, second],
  [second, first],
])(
  'keeps the selected ID when removing by label with %j listed first',
  async (a, b) => {
    const onChange = vi.fn()
    const screen = await render(
      <MultiSelect
        value={[second.value, 'custom', first.value]}
        options={[a, b]}
        onChange={onChange}
        allowCustom
      />
    )
    await expect
      .element(screen.getByText('华北', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('custom', { exact: true }))
      .toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '移除 华东' }))
    expect(onChange).toHaveBeenCalledWith(['channel-2', 'custom'])
  }
)

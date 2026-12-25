import '@/styles/index.css'
import { ThemeProvider } from '@gateway/console-ui/context/theme-provider'
import { expect, it } from 'vitest'
import { render } from 'vitest-browser-react'

it.each(['light', 'dark'] as const)(
  'draws native date controls in the %s theme so their icons stay visible',
  async (theme) => {
    const screen = await render(
      <ThemeProvider defaultTheme={theme} storageKey={`test-theme-${theme}`}>
        <input type='datetime-local' aria-label='开始时间' />
      </ThemeProvider>
    )
    const input = screen.getByLabelText('开始时间').element()
    await expect.poll(() => getComputedStyle(input).colorScheme).toBe(theme)
  }
)

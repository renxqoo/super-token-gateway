import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { FrozenDebtBanner } from '../frozen-debt-banner'

describe('FrozenDebtBanner', () => {
  it('renders prominent frozen debt alert with USD formatted debt_atoms and Top-Up link', async () => {
    const onTopUp = vi.fn()
    const screen = await render(
      <FrozenDebtBanner
        wallet={{
          frozen_debt: true,
          debt_atoms: '15250000000',
          currency: 'USD',
        }}
        onTopUp={onTopUp}
      />
    )
    await expect.element(screen.getByTestId('frozen-debt-banner')).toBeVisible()
    await expect
      .element(screen.getByText('账户欠款冻结：推理服务已暂停'))
      .toBeVisible()
    await expect.element(screen.getByText('$15.25')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '前往充值解冻' }))
    expect(onTopUp).toHaveBeenCalledTimes(1)
  })

  it('formats outstanding debt in POINTS (6 decimals) and links to /billing?tab=topup by default', async () => {
    const screen = await render(
      <FrozenDebtBanner
        wallet={{
          frozen_debt: true,
          debt_atoms: '2500500000',
          currency: 'POINTS',
        }}
      />
    )
    await expect.element(screen.getByText('2,500.50 pts')).toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: '前往充值解冻' }))
      .toHaveAttribute('href', '/billing?tab=topup')
  })

  it('renders nothing when frozen_debt is false', async () => {
    const screen = await render(
      <FrozenDebtBanner
        wallet={{
          frozen_debt: false,
          debt_atoms: '0',
          currency: 'USD',
        }}
      />
    )
    expect(screen.getByTestId('frozen-debt-banner').query()).toBeNull()
  })
})

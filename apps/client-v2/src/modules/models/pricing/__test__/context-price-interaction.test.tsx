import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { PriceCell } from '../price-cell';
import { createPricingRates } from '../pricing-data';
import { renderPricing } from './pricing-test-fixture';

const rates = createPricingRates([
  {
    discounted: false,
    category: 'input' as const,
    discount: null,
    durationPrices: [],
    resolution: null,
    durations: [],
    generateAudio: null,
    code: 'input-0',
    tokenDirection: 'input',
    unit: 'million_tokens',
    priceMicro: '900000',
    contextRange: { minExclusive: 0, maxInclusive: 272000 },
  },
  {
    discounted: false,
    category: 'input' as const,
    discount: null,
    durationPrices: [],
    resolution: null,
    durations: [],
    generateAudio: null,
    code: 'input-1',
    tokenDirection: 'input',
    unit: 'million_tokens',
    priceMicro: '1800000',
    contextRange: { minExclusive: 272000, maxInclusive: 500000 },
  },
  {
    discounted: false,
    category: 'input' as const,
    discount: null,
    durationPrices: [],
    resolution: null,
    durations: [],
    generateAudio: null,
    code: 'input-2',
    tokenDirection: 'input',
    unit: 'million_tokens',
    priceMicro: '3600000',
    contextRange: { minExclusive: 500000 },
  },
]);

test('keyboard focus opens all context tiers and clicking the trigger can pin and close the price details', async () => {
  const user = userEvent.setup();
  renderPricing(
    <>
      <PriceCell
        name="GPT context pricing"
        rates={rates}
        summaries={[
          {
            discounted: false,
            category: 'input',
            unit: 'million_tokens',
            minimum: '900000',
            maximum: '3600000',
            discount: null,
            resolution: null,
          },
        ]}
        compact
      />
      <button>Continue</button>
    </>,
  );
  await user.tab();
  const trigger = screen.getByRole('button', { name: /Pricing · GPT context pricing/ });
  expect(trigger).toHaveFocus();
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('≤ 272,000')).toBeVisible();
  expect(within(dialog).getByText('> 272,000 · ≤ 500,000')).toBeVisible();
  expect(within(dialog).getByText('> 500,000')).toBeVisible();
  expect(within(dialog).getByText('90.0000 credits / 1M tokens')).toBeVisible();
  expect(within(dialog).getByText('180.0000 credits / 1M tokens')).toBeVisible();
  expect(within(dialog).getByText('360.0000 credits / 1M tokens')).toBeVisible();
  await user.click(trigger);
  await user.click(trigger);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(trigger).toHaveFocus();
});

test('leaving context price details by an outside click keeps focus on the chosen destination', async () => {
  const user = userEvent.setup();
  renderPricing(
    <>
      <PriceCell
        name="GPT context pricing"
        rates={rates}
        summaries={[
          {
            discounted: false,
            category: 'input',
            unit: 'million_tokens',
            minimum: '900000',
            maximum: '3600000',
            discount: null,
            resolution: null,
          },
        ]}
      />
      <button>Continue</button>
    </>,
  );
  await user.click(screen.getByRole('button', { name: /Pricing · GPT context pricing/ }));
  await screen.findByRole('dialog');
  const destination = screen.getByRole('button', { name: 'Continue' });
  await user.click(destination);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(destination).toHaveFocus();
});

import { modelPricingFixture } from '../../testing/model-pricing';
import { expect, test } from 'vitest';
import { screen, within } from '@testing-library/react';
import { PublishedModelPriceSummary } from '../published-model-price-summary';
import { renderRuntime } from './runtime-test-fixture';
import type { ModelCatalogResource } from '../../model-catalog-contract';

function catalog(standard?: string): ModelCatalogResource {
  return {
    status: 'available',
    detail: modelPricingFixture({
      modelName: 'image',
      kind: 'image',
      available: true,
      priceVersion: 1,
      textQuote: null,
      rows: [
        {
          discounted: true,
          category: 'image' as const,
          discount: 0.65,
          durationPrices: [],
          code: 'large',
          unit: 'image',
          priceMicro: '70000',
          standardPriceMicro: '200000',
          resolution: '2K',
          durations: [],
          generateAudio: null,
        },
        {
          discounted: false,
          category: 'image' as const,
          discount: null,
          durationPrices: [],
          code: 'small',
          unit: 'image',
          priceMicro: '35000',
          standardPriceMicro: standard,
          resolution: '1K',
          durations: [],
          generateAudio: null,
        },
      ],
    }),
  };
}

test('detail summary shows the minimum selling price with the standard price for that same configuration', () => {
  renderRuntime(<PublishedModelPriceSummary catalog={catalog('70000')} />);
  const summary = screen.getByRole('complementary', { name: 'Price' });
  expect(within(summary).getByText('3.5')).toBeVisible();
  expect(within(summary).getByText('7').closest('del')).toBeVisible();
  expect(within(summary).getByText('−50%')).toBeVisible();
  expect(within(summary).queryByText('20')).not.toBeInTheDocument();
  expect(summary).toHaveTextContent('credits per 1 image');
});

test('regression: input and output summaries do not repeat the standard price and discount below the unit', () => {
  renderRuntime(
    <PublishedModelPriceSummary
      catalog={{
        status: 'available',
        detail: modelPricingFixture({
          modelName: 'text',
          kind: 'text',
          available: true,
          textQuote: null,
          rows: [
            {
              discounted: true,
              category: 'input' as const,
              discount: 0.96,
              durationPrices: [],
              code: 'input',
              unit: 'million_tokens',
              priceMicro: '6000',
              standardPriceMicro: '150000',
              resolution: null,
              durations: [],
              generateAudio: null,
            },
            {
              discounted: true,
              category: 'output' as const,
              discount: 0.96,
              durationPrices: [],
              code: 'output',
              unit: 'million_tokens',
              priceMicro: '24000',
              standardPriceMicro: '600000',
              resolution: null,
              durations: [],
              generateAudio: null,
            },
          ],
        }),
      }}
    />,
  );
  const summary = screen.getByRole('complementary', { name: 'Price' });
  for (const [direction, amount, standard] of [
    ['Input', '0.6', '15'],
    ['Output', '2.4', '60'],
  ]) {
    const group = within(summary).getByText(direction).closest('div');
    if (!group) throw new Error('Missing price summary group');
    expect(within(group).getByText(amount)).toBeVisible();
    expect(within(group).getAllByText(standard)).toHaveLength(1);
    expect(within(group).getByText(standard).closest('del')).toBeVisible();
    expect(within(group).getAllByText('−96%')).toHaveLength(1);
    expect(group).toHaveTextContent('credits / 1M tokens');
  }
});

test.each([undefined, '35000', '20000'])(
  'standard price %s does not invent a saving or borrow the expensive configuration',
  (standard) => {
    const { container } = renderRuntime(<PublishedModelPriceSummary catalog={catalog(standard)} />);
    expect(screen.getByText('3.5')).toBeVisible();
    expect(container.querySelector('del')).not.toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  },
);

test.each([{ status: 'unavailable' }, { status: 'available', detail: null }] as const)(
  'missing detail quote %j is never rendered as zero',
  (value) => {
    renderRuntime(<PublishedModelPriceSummary catalog={value} />);
    if (value.status === 'unavailable') {
      expect(screen.getByRole('status')).toHaveTextContent('Unable to connect.');
      expect(screen.getByText('—', { exact: true })).toBeVisible();
    } else expect(screen.getByText('No public quote')).toBeVisible();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  },
);

test('regression: a single video rate groups the amount with its unit and keeps the Token rate out of the hero', () => {
  const fee = {
    key: 'duration',
    unit: 'second',
    unitQuantity: '1',
    priceCredits: '5',
    label: { en: 'Video generation' },
  } as const;
  const conditions = [{ key: 'resolution', value: '480p' }];
  renderRuntime(
    <PublishedModelPriceSummary
      catalog={{
        status: 'available',
        detail: {
          modelName: 'fixture/video',
          kind: 'video',
          available: true,
          textQuote: null,
          rows: [],
          priceGroups: [],
          summaries: [],
          pricingStatus: 'available',
          directoryPrice: { kind: 'details', discount: null },
          videoQuote: {
            minimums: [{ fee, conditions }],
            rows: [{ fees: [fee], conditions }],
          },
        },
      }}
    />,
  );
  expect(screen.getByRole('link', { name: 'Specifications' })).toHaveAttribute('href', '#pricing');
  expect(screen.getByText('5').parentElement).toHaveTextContent(/5\s*credits \/ seconds/);
  expect(screen.getByText('$0.05').parentElement).toHaveTextContent(/\$0.05\s*·\s*480p/);
  expect(screen.queryByText('OneAster price')).not.toBeInTheDocument();
  expect(screen.queryByText(/1,070 credits/)).not.toBeInTheDocument();
  expect(screen.queryByText(/%/)).not.toBeInTheDocument();
});

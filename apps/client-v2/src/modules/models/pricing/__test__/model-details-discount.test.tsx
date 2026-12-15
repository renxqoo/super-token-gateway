import { modelPricingFixture } from '../../testing/model-pricing';
import { expect, test } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { ModelPricingPanel } from '../model-pricing-panel';
import { renderPricing } from './pricing-test-fixture';
import { publishedModelFixture } from '../../testing/published-model';
import { parsePublishedModel } from '../../service/cms/parse-published-model.server';

const model = parsePublishedModel(publishedModelFixture(), {
  locale: 'en',
  slug: 'demo-orion-text-v1',
});

test('a price above its benchmark hides the market price and the negative discount', () => {
  renderPricing(
    <ModelPricingPanel
      model={model}
      formattingLocale="en"
      catalog={{
        status: 'available',
        detail: modelPricingFixture({
          modelName: 'video',
          kind: 'video',
          available: true,
          priceVersion: 1,
          textQuote: null,
          rows: [
            {
              discounted: false,
              category: 'video' as const,
              discount: null,
              durationPrices: [],
              code: 'video-720p',
              unit: 'second',
              priceMicro: '315000',
              standardPriceMicro: '140000',
              resolution: '720p',
              durations: [],
              generateAudio: null,
            },
          ],
        }),
      }}
    />,
  );
  const table = within(screen.getByRole('table'));
  expect(table.queryByRole('columnheader', { name: 'Market price' })).not.toBeInTheDocument();
  expect(table.queryByRole('columnheader', { name: 'Discount' })).not.toBeInTheDocument();
  expect(table.queryByText(/-125|−125/)).not.toBeInTheDocument();
  const row = table.getByRole('row', { name: /720p/ });
  expect(within(row).getAllByRole('cell')).toHaveLength(1);
  expect(within(row).getByTitle('31.5 credits / seconds')).toBeVisible();
});

test.each([
  { priceMicro: '100000', market: '100000', comparisons: true },
  { priceMicro: '100001', market: '100000', comparisons: false },
  { priceMicro: '1', market: '0', comparisons: false },
])(
  'a collapsed rate of $priceMicro against $market sets comparison visibility for the whole table',
  ({ priceMicro, market, comparisons }) => {
    const detail = modelPricingFixture({
      modelName: 'video',
      kind: 'video',
      available: true,
      textQuote: null,
      rows: ['240p', '360p', '480p', '540p', '720p', '1080p', '1440p'].map((resolution) => ({
        code: resolution,
        resolution,
        unit: 'second' as const,
        priceMicro: resolution === '1440p' ? priceMicro : '50000',
        standardPriceMicro: resolution === '1440p' ? market : '100000',
      })),
    });
    renderPricing(
      <ModelPricingPanel
        model={model}
        formattingLocale="en"
        catalog={{ status: 'available', detail }}
      />,
    );
    const table = within(screen.getByRole('table'));
    const headers = comparisons
      ? ['Specifications', 'Price', 'Market price', 'Discount']
      : ['Specifications', 'Price'];
    expect(table.queryByText('1440p')).not.toBeInTheDocument();
    expect(table.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(headers);
    fireEvent.click(screen.getByRole('button', { name: 'Show all rates' }));
    fireEvent.click(screen.getByRole('button', { name: 'USD' }));
    expect(table.getByText('1440p')).toBeVisible();
    expect(table.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(headers);
    expect(table.getAllByRole('cell')).toHaveLength(comparisons ? 21 : 7);
  },
);

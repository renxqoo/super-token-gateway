import { fireEvent, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { ModelPricingPanel } from '../../pricing/model-pricing-panel';
import { parsePublishedModel } from '../../service/cms/parse-published-model.server';
import { modelPricingFixture } from '../../testing/model-pricing';
import { publishedModelFixture } from '../../testing';
import { renderRuntime } from './runtime-test-fixture';

const published = parsePublishedModel(publishedModelFixture(), {
  locale: 'en',
  slug: 'demo-orion-text-v1',
});

function renderPriceTable(
  kind: 'image' | 'text',
  rows: Parameters<typeof modelPricingFixture>[0]['rows'],
) {
  const price = modelPricingFixture({ modelName: published.modelId, rows });
  renderRuntime(
    <ModelPricingPanel
      model={{ ...published, modelKind: kind }}
      catalog={{
        status: 'available',
        detail: { ...price, kind, available: true, textQuote: null },
      }}
      formattingLocale="en"
    />,
  );
}

test('regression: image pricing uses price and market price headings with compact per-image units', () => {
  renderPriceTable('image', [
    {
      code: '1k',
      unit: 'image',
      resolution: '1K',
      priceMicro: '14906',
      standardPriceMicro: '33600',
    },
  ]);

  const table = within(screen.getByRole('table', { name: 'Pricing' }));
  expect(table.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
    'Specifications',
    'Price',
    'Market price',
    'Discount',
  ]);
  const [current, official, discount] = within(table.getByRole('row', { name: /1K/ })).getAllByRole(
    'cell',
  );
  expect(current).toHaveTextContent('1.4906 credits / image');
  expect(official.querySelector('del')).toHaveTextContent('3.36 credits / image');
  expect(discount).toHaveTextContent('55.6%');
  fireEvent.click(screen.getByRole('button', { name: 'USD' }));
  expect(current).toHaveTextContent('$0.014906');
});

test('an above-market output rate hides both comparison columns even for a discounted input tier', () => {
  renderPriceTable('text', [
    {
      code: 'input',
      unit: 'million_tokens',
      priceMicro: '900000',
      officialPriceMicro: '2000000',
      contextRange: { minExclusive: 0, maxInclusive: 272000 },
    },
    {
      code: 'output',
      unit: 'million_tokens',
      priceMicro: '10000000',
      officialPriceMicro: '9000000',
    },
  ]);

  const table = within(screen.getByRole('table', { name: 'Pricing' }));
  const input = within(table.getByRole('row', { name: /272,000.*Input/ }));
  expect(input.getByText('90').parentElement).toHaveTextContent('90 credits / 1M tokens');
  expect(table.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
    'Specifications',
    'Price',
  ]);
  expect(input.getAllByRole('cell')).toHaveLength(1);

  const output = within(table.getByRole('row', { name: /Output/ }));
  expect(output.getByText('1,000').parentElement).toHaveTextContent('1,000 credits / 1M tokens');
  expect(output.getAllByRole('cell')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'USD' }));
  expect(input.getByText('$0.90')).toBeVisible();
  expect(output.getByText('$10.00')).toBeVisible();
  expect(table.getAllByRole('columnheader')).toHaveLength(2);
  expect(table.getAllByRole('cell')).toHaveLength(2);
});

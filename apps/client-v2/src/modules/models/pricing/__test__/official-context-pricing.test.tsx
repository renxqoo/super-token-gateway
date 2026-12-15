import { expect, test } from 'vitest';
import { screen, within } from '@testing-library/react';
import { parseModelCatalogDetail } from '../../service/core/read-model-catalog.server';
import { publishedModelViewFixture } from '../../testing';
import { ModelPricingPanel } from '../model-pricing-panel';
import { renderPricing } from './pricing-test-fixture';

test('each token direction and context tier shows its own reference price and BFF discount', () => {
  const model = { ...publishedModelViewFixture(), modelId: 'gpt-6-sol' };
  const detail = parseModelCatalogDetail({
    data: {
      group_ratio: { default: 1 },
      model: {
        model_name: model.modelId,
        enable_groups: ['default'],
        supported_endpoint_types: ['openai'],
        pricing: {
          mode: 'tiered_expr',
          billing_expr:
            'len <= 272000 ? tier("base", p * 0.9 + c * 4.5) : tier("long", p * 1.8 + c * 6.75)',
        },
        official_price: {
          currency: 'USD',
          unit: 'per_million_tokens',
          rates: { input: '2', output: '10' },
        },
      },
    },
  });
  renderPricing(
    <ModelPricingPanel
      model={model}
      catalog={{ status: 'available', detail }}
      formattingLocale="en"
    />,
  );
  const table = screen.getByRole('table');
  for (const [direction, bound, current, official, discount] of [
    ['Input', '≤ 272,000', '90', '200', '55%'],
    ['Output', '≤ 272,000', '450', '1,000', '55%'],
    ['Input', '> 272,000', '180', '400', '55%'],
    ['Output', '> 272,000', '675', '1,500', '55%'],
  ]) {
    const row = within(table)
      .getAllByRole('row')
      .find(
        (candidate) =>
          candidate.textContent?.includes(direction) && candidate.textContent.includes(bound),
      );
    if (!row) throw new Error('Missing context price row');
    const cells = within(row).getAllByRole('cell');
    expect(within(cells[0]).getByTitle(`${current} credits / 1M tokens`)).toBeVisible();
    expect(within(cells[1]).getByTitle(`${official} credits / 1M tokens`)).toBeVisible();
    expect(cells[2]).toHaveTextContent(discount);
  }
});

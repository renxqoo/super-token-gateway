import { modelPricingFixture } from '../../testing/model-pricing';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { ModelPricingTable } from '../../index';
import { renderPricing } from './pricing-test-fixture';

const models = [
  {
    id: 'published',
    modelId: 'cms/text',
    name: 'CMS text',
    developer: 'Published developer',
    tasks: ['reasoning'],
    inputModalities: ['image'],
    outputModalities: ['text'],
    capabilities: [],
  },
];

const pricing = {
  status: 'available' as const,
  models: [
    modelPricingFixture({
      modelId: 'cms/text',
      modelName: 'cms/text',
      available: true,
      priceVersion: 1,
      rows: [
        {
          discounted: false,
          category: 'input' as const,
          discount: null,
          durationPrices: [],
          resolution: null,
          durations: [],
          generateAudio: null,
          code: 'input',
          unit: 'million_tokens' as const,
          priceMicro: '10000',
        },
      ],
    }),
  ],
};

test('CMS reasoning tasks and image inputs are not omitted when no feature flags are published', () => {
  renderPricing(<ModelPricingTable models={models} pricing={pricing} />);
  expect(screen.getByRole('columnheader', { name: 'Capability' })).toBeVisible();
  expect(screen.getByRole('img', { name: 'Reasoning · Supported' })).toBeVisible();
  expect(screen.getByRole('img', { name: 'Image · Supported' })).toBeVisible();
});

test.each([true, false])(
  'homepage pricing shares full capabilities without adding modality lines when quoted=%s',
  async (quoted) => {
    const user = userEvent.setup();
    renderPricing(
      <ModelPricingTable
        models={models}
        pricing={quoted ? pricing : { status: 'unavailable' }}
        showModalities={false}
      />,
    );
    expect(screen.queryByText('Image')).not.toBeInTheDocument();
    expect(screen.queryByText('Text')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Capability · CMS text' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTitle('Reasoning · Supported')).toBeVisible();
    expect(within(dialog).getByTitle('Image · Supported')).toBeVisible();
  },
);

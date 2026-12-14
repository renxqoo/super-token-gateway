import { modelPricingFixture } from '../../testing/model-pricing';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { TestLocaleProvider } from '../../../../i18n/testing/locale-provider';
import { ModelPricingTable, type ModelPricingModel, type PublicModelPricing } from '../../index';
import type { CorePricingRow } from '../../public-model-pricing-contract';

const model: ModelPricingModel = {
  id: 'cms-one',
  modelId: 'core/one',
  slug: 'published-one',
  name: 'Published model',
  developer: 'Provider',
  contextWindowTokens: 1048576,
  maxOutputTokens: 65536,
  capabilities: ['streaming'],
};
function pricing(rows: CorePricingRow[]): PublicModelPricing {
  return {
    status: 'available',
    models: [
      modelPricingFixture({
        modelId: model.modelId,
        modelName: 'Core name',
        available: true,
        priceVersion: 1,
        rows,
      }),
    ],
  };
}
function show(
  data: PublicModelPricing,
  models: readonly ModelPricingModel[] | null = [model],
  unavailableModelIds: string[] = [],
) {
  return render(
    <TestLocaleProvider>
      <ModelPricingTable
        variant="catalog"
        models={models}
        pricing={data}
        unavailableModelIds={unavailableModelIds}
      />
    </TestLocaleProvider>,
  );
}
function cells(name = model.name) {
  const row = screen.getByRole('rowheader', { name }).closest('tr');
  if (!row) throw new Error('Missing model row');
  return within(row).getAllByRole('cell');
}

test('the catalog exposes only four columns with precise token prices and the full context count', () => {
  show(
    pricing([
      {
        discounted: false,
        category: 'input' as const,
        discount: null,
        durationPrices: [],
        resolution: null,
        durations: [],
        generateAudio: null,
        code: 'input',
        unit: 'million_tokens',
        priceMicro: '0',
      },
      {
        discounted: false,
        category: 'output' as const,
        discount: null,
        durationPrices: [],
        resolution: null,
        durations: [],
        generateAudio: null,
        code: 'output',
        unit: 'million_tokens',
        priceMicro: '9007199254740993',
      },
    ]),
  );
  expect(screen.getAllByRole('columnheader')).toHaveLength(4);
  for (const name of ['Models', 'Input', 'Output', 'Context'])
    expect(screen.getByRole('columnheader', { name })).toBeVisible();
  expect(screen.getByRole('link', { name: model.name })).toHaveAttribute(
    'href',
    '/models/published-one',
  );
  expect(cells()[0]).toHaveTextContent('0 credits / 1M tokens');
  expect(cells()[1]).toHaveTextContent('900,719,925,474.0993 credits / 1M tokens');
  expect(cells()[2]).toHaveTextContent('1,048,576');
  expect(screen.queryByText('65,536 tokens')).not.toBeInTheDocument();
  expect(screen.queryByText('Provider')).not.toBeInTheDocument();
});

test('media prices stay under Output instead of drifting between columns', async () => {
  const user = userEvent.setup();
  show(
    pricing([
      {
        discounted: false,
        category: 'video' as const,
        discount: null,
        durationPrices: [
          { duration: 5, priceMicro: '100015' },
          { duration: 10, priceMicro: '200030' },
        ],
        code: '720p',
        unit: 'second',
        priceMicro: '20003',
        resolution: '720p',
        durations: [5, 10],
        generateAudio: false,
      },
      {
        discounted: false,
        category: 'video' as const,
        discount: null,
        durationPrices: [{ duration: 5, priceMicro: '200000' }],
        code: '1080p',
        unit: 'second',
        priceMicro: '40000',
        resolution: '1080p',
        durations: [5],
        generateAudio: true,
      },
    ]),
    [{ ...model, contextWindowTokens: null }],
  );
  expect(cells()).toHaveLength(3);
  expect(cells()[0]).toHaveTextContent('—');
  expect(cells()[1]).toHaveTextContent('2.0003 – 4 credits per 1 video second');
  expect(cells()[2]).toHaveTextContent('—');
  expect(
    within(cells()[1]).getByRole('button', { name: /Pricing · Published model/ }),
  ).toHaveTextContent('2.0003 – 4');
  await user.click(screen.getByRole('button', { name: /Pricing · Published model/ }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('1080p')).toBeVisible();
  expect(within(dialog).getByText('720p')).toBeVisible();
  await user.keyboard('{Escape}');
  expect(screen.getByRole('button', { name: /Pricing · Published model/ })).toHaveFocus();
});

test('mixed output units stay separate and a missing input rate is not a free rate', () => {
  show(
    pricing([
      {
        discounted: false,
        category: 'output' as const,
        discount: null,
        durationPrices: [],
        resolution: null,
        durations: [],
        generateAudio: null,
        code: 'output',
        unit: 'million_tokens',
        priceMicro: '15000',
      },
      {
        discounted: false,
        category: 'image' as const,
        discount: null,
        durationPrices: [],
        resolution: null,
        durations: [],
        generateAudio: null,
        code: 'image',
        unit: 'image',
        priceMicro: '4001',
      },
    ]),
  );
  expect(cells()).toHaveLength(3);
  expect(cells()[0]).toHaveTextContent('—');
  expect(cells()[1]).toHaveTextContent('1.5 credits / 1M tokens');
  expect(cells()[1]).toHaveTextContent('0.4001 credits per 1 image');
  expect(cells()[2]).toHaveTextContent('1,048,576');
});

test('unmatched or empty prices keep context aligned without borrowing a quote or inventing zero', () => {
  show(pricing([]), [
    model,
    { ...model, id: 'two', modelId: 'other', name: 'Other model', contextWindowTokens: null },
  ]);
  expect(cells()).toHaveLength(3);
  expect(cells()[0]).toHaveTextContent('—');
  expect(cells()[1]).toHaveTextContent('—');
  expect(cells()[2]).toHaveTextContent('1,048,576');
  expect(cells('Other model')[2]).toHaveTextContent('—');
  expect(screen.queryByText(/0\.0000/)).not.toBeInTheDocument();
});

test('outages remain explicit while known rows and their prices survive a failed page', () => {
  const view = show({ status: 'unavailable' });
  expect(screen.getByRole('status')).toHaveTextContent('Unable to connect');
  expect(cells()[0]).toHaveTextContent(/^—$/);
  view.unmount();
  show(
    pricing([
      {
        discounted: false,
        category: 'input' as const,
        discount: null,
        durationPrices: [],
        resolution: null,
        durations: [],
        generateAudio: null,
        code: 'input',
        unit: 'million_tokens',
        priceMicro: '150000',
      },
    ]),
    [model, { ...model, id: 'two', modelId: 'other', name: 'Other model' }],
    ['other'],
  );
  expect(cells()[0]).toHaveTextContent('15 credits / 1M tokens');
  expect(cells('Other model')[0]).toHaveTextContent(/^—$/);
});

test('absent and empty model publications keep explicit empty states', () => {
  const view = show({ status: 'available', models: [] }, null);
  expect(screen.getByRole('status')).toHaveTextContent('Unable to connect');
  view.unmount();
  show({ status: 'available', models: [] }, []);
  expect(screen.getByRole('status')).toHaveTextContent('Content is being prepared.');
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

test('a single media quote opens its billing unit from the price itself', async () => {
  const user = userEvent.setup();
  show(
    pricing([
      {
        discounted: false,
        category: 'image' as const,
        discount: null,
        durationPrices: [],
        resolution: null,
        durations: [],
        generateAudio: null,
        code: 'image',
        unit: 'image',
        priceMicro: '8000',
      },
    ]),
  );
  const trigger = within(cells()[1]).getByRole('button', { name: /Pricing · Published model/ });
  expect(trigger).toHaveTextContent('0.8 credits per 1 image');
  await user.click(trigger);
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('0.8000 credits per 1 image')).toBeVisible();
  await user.keyboard('{Escape}');
  expect(trigger).toHaveFocus();
});

import { modelPricingFixture } from '../../testing/model-pricing';
import { expect, test } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { ModelPricingPanel } from '../model-pricing-panel';
import { renderPricing } from './pricing-test-fixture';
import { publishedModelFixture } from '../../testing/published-model';
import { parsePublishedModel } from '../../service/cms/parse-published-model.server';
import type { ModelCatalogResource } from '../../model-catalog-contract';
import { parseModelCatalogDetail } from '../../service/core/read-model-catalog.server';

const model = parsePublishedModel(publishedModelFixture(), {
  locale: 'en',
  slug: 'demo-orion-text-v1',
});

test('regression: input, output and cache rates are visible in every priced context tier after expanding all rates', () => {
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
            'len <= 272000 ? tier("base", p * 0.9 + c * 4.5 + cr * 0.09 + cc1h * 0.5) : tier("long", p * 1.8 + c * 6.75 + cr * 0.18 + cc12h * 1.25)',
        },
      },
    },
  });
  renderPricing(
    <ModelPricingPanel
      model={model}
      formattingLocale="en"
      catalog={{ status: 'available', detail }}
    />,
  );
  expect(screen.queryByText('> 272,000')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show all rates' }));
  for (const [direction, condition, amount] of [
    ['Input', '≤ 272,000', '90'],
    ['Output', '≤ 272,000', '450'],
    ['Input', '> 272,000', '180'],
    ['Output', '> 272,000', '675'],
    ['Cache read', '≤ 272,000', '9'],
    ['1-hour cache write', '≤ 272,000', '50'],
    ['Cache read', '> 272,000', '18'],
    ['12-hour cache write', '> 272,000', '125'],
  ]) {
    const row = screen
      .getAllByRole('row')
      .find(
        (candidate) =>
          candidate.textContent?.includes(direction) && candidate.textContent.includes(condition),
      );
    if (!row) throw new Error(`Missing ${direction} ${condition} price`);
    expect(within(row).getByTitle(`${amount} credits / 1M tokens`)).toBeVisible();
    expect(row).toHaveTextContent('Context');
    expect(row).toHaveTextContent('tokens');
  }
  expect(screen.queryByText('Cache rates')).not.toBeInTheDocument();
  expect(
    within(screen.getByRole('table', { name: 'Pricing' })).queryByRole('button'),
  ).not.toBeInTheDocument();
});

test('video pricing table keeps every priced resolution and audio condition with exact units', async () => {
  const catalog: ModelCatalogResource = {
    status: 'available',
    detail: modelPricingFixture({
      modelName: 'oneaster/video',
      kind: 'video',
      available: true,
      priceVersion: 1,
      textQuote: null,
      rows: [
        {
          discounted: true,
          category: 'video',
          discount: 0.5,
          durationPrices: [
            { duration: 5, priceMicro: '100015', standardPriceMicro: '200030' },
            { duration: 10, priceMicro: '200030', standardPriceMicro: '400060' },
          ],
          code: '720p',
          unit: 'second',
          priceMicro: '20003',
          standardPriceMicro: '40006',
          resolution: '720p',
          durations: [5, 10],
          generateAudio: false,
        },
        {
          discounted: false,
          category: 'video',
          discount: null,
          durationPrices: [{ duration: 10, priceMicro: '300050' }],
          code: '720p-audio',
          unit: 'second',
          priceMicro: '30005',
          resolution: '720p',
          durations: [10],
          generateAudio: true,
        },
        {
          discounted: true,
          category: 'video',
          discount: 0.2,
          durationPrices: [{ duration: 5, priceMicro: '200000', standardPriceMicro: '250000' }],
          code: '1080p-audio',
          unit: 'second',
          priceMicro: '40000',
          standardPriceMicro: '50000',
          resolution: '1080p',
          durations: [5],
          generateAudio: true,
        },
      ],
    }),
  };
  renderPricing(<ModelPricingPanel formattingLocale="en" model={model} catalog={catalog} />);
  expect(screen.getByRole('table')).toBeVisible();
  expect(await screen.findByRole('rowheader', { name: /720p.*Audio.*Disabled/ })).toBeVisible();
  expect(screen.getByTitle('2.0003 credits / seconds')).toBeVisible();
  expect(screen.getByTitle('4.0006 credits / seconds')).toBeVisible();
  expect(screen.getByText('1080p')).toBeVisible();
  expect(screen.getByRole('rowheader', { name: /720p.*Audio.*Disabled/ })).toBeInTheDocument();
  expect(screen.getAllByText('Enabled')).toHaveLength(2);
  expect(screen.getByRole('columnheader', { name: 'Price' })).toBeVisible();
  expect(screen.getByRole('columnheader', { name: 'Market price' })).toBeVisible();
  const silent = screen.getByRole('rowheader', { name: /720p.*Audio.*Disabled/ }).closest('tr');
  const audio = screen.getByText('1080p').closest('tr');
  if (!silent || !audio) throw new Error('Missing video price rows');
  expect(within(silent).getByText('50%').closest('td')).not.toBe(
    within(silent).getByTitle('2.0003 credits / seconds').closest('td'),
  );
  expect(within(audio).getByText('20%')).toBeVisible();
  expect(within(audio).getAllByText('credits / seconds')).toHaveLength(2);
  const audio720 = screen.getByTitle('3.0005 credits / seconds').closest('tr');
  if (!audio720) throw new Error('Missing 720p audio price');
  expect(audio720).toHaveTextContent(/720p.*Audio.*Enabled/);
  expect(audio720.querySelector('del')).toBeNull();
});

test.each([{ status: 'unavailable' } as const, { status: 'available', detail: null } as const])(
  'missing price state %j shows the actual publication state without a fabricated rate',
  (catalog) => {
    renderPricing(<ModelPricingPanel formattingLocale="en" model={model} catalog={catalog} />);
    const table = screen.getByRole('table', { name: 'Pricing' });
    expect(table).toBeVisible();
    expect(within(table).getAllByRole('cell')).toHaveLength(1);
    expect(screen.queryByText('Context window')).not.toBeInTheDocument();
    expect(within(table).getAllByRole('cell')[0]).toHaveTextContent(
      catalog.status === 'unavailable' ? /^—$/ : 'No public quote',
    );
    if (catalog.status === 'unavailable')
      expect(screen.getByRole('status')).toHaveTextContent('Unable to connect.');
    expect(screen.queryByText(/0\.0000/)).not.toBeInTheDocument();
  },
);

test('unavailable model keeps exact published rates and hides nonexistent conditions', () => {
  renderPricing(
    <ModelPricingPanel
      formattingLocale="en"
      model={model}
      catalog={{
        status: 'available',
        detail: modelPricingFixture({
          modelName: 'image',
          kind: 'image',
          available: false,
          priceVersion: 1,
          rows: [
            {
              discounted: false,
              category: 'image',
              discount: null,
              durationPrices: [],
              code: 'default',
              unit: 'image',
              priceMicro: '0',
              resolution: null,
              durations: [],
              generateAudio: null,
            },
          ],
          textQuote: null,
        }),
      }}
    />,
  );
  expect(
    screen.queryByText('This model is currently unavailable through Core.'),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('rowheader', { name: 'Image' })).toBeInTheDocument();
  expect(screen.queryByRole('columnheader', { name: 'Conditions' })).not.toBeInTheDocument();
  expect(screen.getByTitle('0 credits / image')).toBeVisible();
});

test('text pricing associates each exact rate with its input or output category', () => {
  renderPricing(
    <ModelPricingPanel
      formattingLocale="en"
      model={model}
      catalog={{
        status: 'available',
        detail: modelPricingFixture({
          modelName: model.modelId,
          kind: 'text',
          available: true,
          priceVersion: 1,
          textQuote: null,
          rows: [
            {
              discounted: false,
              category: 'input',
              discount: null,
              durationPrices: [],
              code: 'input',
              unit: 'million_tokens',
              priceMicro: '12345',
              resolution: null,
              durations: [],
              generateAudio: null,
            },
            {
              discounted: false,
              category: 'output',
              discount: null,
              durationPrices: [],
              code: 'output',
              unit: 'million_tokens',
              priceMicro: '67890',
              resolution: null,
              durations: [],
              generateAudio: null,
            },
          ],
        }),
      }}
    />,
  );
  const input = screen.getByRole('rowheader', { name: 'Input' }).closest('tr');
  const output = screen.getByRole('rowheader', { name: 'Output' }).closest('tr');
  if (!input || !output) throw new Error('Missing input/output pricing rows');
  expect(within(input).getByTitle('1.2345 credits / 1M tokens')).toBeVisible();
  expect(within(output).getByTitle('6.789 credits / 1M tokens')).toBeVisible();
  const table = screen.getByRole('table', { name: 'Pricing' });
  expect(within(table).queryByText('Local Demo Orion')).not.toBeInTheDocument();
  expect(screen.queryByText('32,000 tokens')).not.toBeInTheDocument();
  expect(screen.queryByText('4,096 tokens')).not.toBeInTheDocument();
  expect(screen.getAllByRole('table')).toHaveLength(1);
  expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
  expect(screen.queryByText('OneAster execution limits')).not.toBeInTheDocument();
});

test('each detailed price compares its own standard without borrowing another resolution', () => {
  const { container } = renderPricing(
    <ModelPricingPanel
      formattingLocale="en"
      model={model}
      catalog={{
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
              category: 'image',
              discount: 0.5,
              durationPrices: [],
              code: '1k',
              unit: 'image',
              priceMicro: '35000',
              standardPriceMicro: '70000',
              resolution: '1K',
              durations: [],
              generateAudio: null,
            },
            {
              discounted: false,
              category: 'image',
              discount: null,
              durationPrices: [],
              code: '2k',
              unit: 'image',
              priceMicro: '70000',
              resolution: '2K',
              durations: [],
              generateAudio: null,
            },
            {
              discounted: true,
              category: 'image',
              discount: 0,
              durationPrices: [],
              code: '4k',
              unit: 'image',
              priceMicro: '150000',
              standardPriceMicro: '150001',
              resolution: '4K',
              durations: [],
              generateAudio: null,
            },
          ],
        }),
      }}
    />,
  );
  expect(screen.getByTitle('3.5 credits / image')).toBeVisible();
  const highResolution = screen.getByText('2K').closest('tr');
  if (!highResolution) throw new Error('Missing 2K rate');
  expect(within(highResolution).getByTitle('7 credits / image')).toBeVisible();
  expect(container.querySelectorAll('del')).toHaveLength(2);
  expect(screen.getByText('50%').closest('tr')).toHaveTextContent('1K');
  expect(screen.getByText('2K').closest('tr')?.querySelector('del')).toBeNull();
  expect(within(highResolution).getAllByRole('cell').at(-1)).toHaveTextContent(/^—$/);
  const roundedDiscount = screen.getByRole('row', { name: /4K/ });
  expect(within(roundedDiscount).getAllByRole('cell').at(-1)).toHaveTextContent(/^—$/);
});

test('regression: equal benchmark prices are struck through without a discount column', () => {
  renderPricing(
    <ModelPricingPanel
      model={model}
      formattingLocale="en"
      catalog={{
        status: 'available',
        detail: modelPricingFixture({
          modelName: 'kimi',
          kind: 'text',
          available: true,
          priceVersion: 1,
          textQuote: null,
          rows: (['input', 'output'] as const).map((code) => ({
            code,
            unit: 'million_tokens',
            priceMicro: code === 'input' ? '3000000' : '15000000',
            standardPriceMicro: code === 'input' ? '3000000' : '15000000',
          })),
        }),
      }}
    />,
  );
  for (const [direction, price, usd] of [
    ['Input', '300', '$3.00'],
    ['Output', '1,500', '$15.00'],
  ]) {
    const row = screen.getByRole('row', { name: new RegExp(direction) });
    const [current, market, discount] = within(row).getAllByRole('cell');
    expect(current.querySelector('del')).toBeNull();
    expect(market.querySelector('del')).toHaveTextContent(`${price} credits / 1M tokens`);
    expect(discount).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'USD' }));
    expect(market.querySelector('del')).toHaveTextContent(usd);
    fireEvent.click(screen.getByRole('button', { name: 'credits' }));
  }
});

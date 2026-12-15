import { modelPricingFixture } from '../../testing/model-pricing';
import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { ModelPricingTable, type ModelPricingModel, type PublicModelPricing } from '../../index';
import { readPublishedTestMessages } from '../../../../i18n/testing/published-messages';

const models: ModelPricingModel[] = [
  {
    id: 'a',
    modelId: 'cms/text',
    slug: 'editorial-text',
    name: 'CMS text',
    developer: 'Text vendor',
  },
  {
    id: 'b',
    modelId: 'cms/image',
    slug: 'editorial-image',
    name: 'CMS image',
    developer: 'Image vendor',
  },
  {
    id: 'c',
    modelId: 'cms/video',
    slug: 'editorial-video',
    name: 'CMS video',
    developer: 'Video vendor',
  },
];
function pricing(): PublicModelPricing {
  return {
    status: 'available',
    models: [
      modelPricingFixture({
        modelId: 'cms/text',
        modelName: 'public/text',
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
        ],
      }),
      modelPricingFixture({
        modelId: 'cms/image',
        modelName: 'public/image',
        available: true,
        priceVersion: 2,
        rows: [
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
          {
            discounted: false,
            category: 'image' as const,
            discount: null,
            durationPrices: [],
            durations: [],
            generateAudio: null,
            code: 'image-2k',
            unit: 'image',
            priceMicro: '8002',
            resolution: '2k',
          },
        ],
      }),
      modelPricingFixture({
        modelId: 'cms/video',
        modelName: 'public/video',
        available: false,
        priceVersion: 3,
        rows: [
          {
            discounted: false,
            category: 'video' as const,
            discount: null,
            durationPrices: [
              { duration: 5, priceMicro: '100015' },
              { duration: 10, priceMicro: '200030' },
            ],
            code: 'video-720p',
            unit: 'second',
            priceMicro: '20003',
            resolution: '720p',
            durations: [5, 10],
            generateAudio: true,
          },
          {
            discounted: false,
            category: 'video' as const,
            discount: null,
            durationPrices: [],
            code: 'video-1080p',
            unit: 'second',
            priceMicro: '30000',
            resolution: '1080p',
            durations: [],
            generateAudio: false,
          },
        ],
      }),
    ],
  };
}
function view(
  data: PublicModelPricing,
  source: readonly ModelPricingModel[] | null = models,
  options: { locale?: 'en' | 'zh' | 'ar' } = {},
) {
  const { locale = 'en' } = options;
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={readPublishedTestMessages(locale)}
      timeZone="UTC"
    >
      <ModelPricingTable models={source} pricing={data} />
    </NextIntlClientProvider>,
  );
}

test('external CMS rows use real public names and summarize every text, image and video rate without rounding', () => {
  view(pricing());
  const list = screen.getByRole('table', { name: 'Pricing' });
  expect(within(list).getAllByRole('rowheader')).toHaveLength(3);
  expect(
    within(list)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent),
  ).toEqual(['Models', 'Input', 'Output', 'Price', 'Provider']);
  const textRow = within(list).getByRole('link', { name: 'CMS text' }).closest('tr');
  if (!textRow) throw new Error('Model row is missing');
  const textCells = within(textRow).getAllByRole('cell');
  expect(textCells[0]).toHaveTextContent('0.0000 credits / 1M tokens');
  expect(textCells[1]).toHaveTextContent('900,719,925,474.0993 credits / 1M tokens');
  expect(textCells[2]).toHaveTextContent('—');
  expect(within(list).getByRole('link', { name: 'CMS text' })).toHaveAttribute(
    'href',
    '/models/editorial-text',
  );
  expect(within(list).getByRole('link', { name: 'CMS text' })).toHaveAttribute(
    'title',
    'CMS text · public/text',
  );
  expect(within(list).queryByText('cms/text')).not.toBeInTheDocument();
  expect(within(list).getByText('0.0000 credits / 1M tokens')).toBeVisible();
  expect(within(list).getByText('900,719,925,474.0993 credits / 1M tokens')).toBeVisible();
  expect(within(list).getByText('0.4001 – 0.8002 credits per 1 image')).toBeVisible();
  expect(within(list).getByText('2.0003 – 3.0000 credits per 1 video second')).toBeVisible();
  expect(
    within(list).queryByText('This model is currently unavailable through Core.'),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText('Public Core prices are current quotes, not a locked rate.'),
  ).not.toBeInTheDocument();
  expect(list).toHaveAttribute('tabindex', '0');
});

test('unmatched IDs and empty pricing rows never borrow another model price or invent zero', () => {
  const data = pricing();
  if (data.status !== 'available') throw new Error('Expected prices');
  view({
    status: 'available',
    models: [
      modelPricingFixture({
        ...data.models[0],

        modelId: 'CMS text',
        modelName: 'public/other',
        available: true,
        priceVersion: 1,
        rows: [],
      }),
    ],
  });
  expect(
    screen.queryByText('No public Core quote is published for this model.'),
  ).not.toBeInTheDocument();
  expect(screen.getAllByRole('rowheader')).toHaveLength(3);
  expect(screen.queryByText(/0\.0000/)).not.toBeInTheDocument();
});

test('a Core outage retains CMS names and links with one visible failure and dashes for missing prices', () => {
  view({ status: 'unavailable' });
  expect(screen.getByRole('status')).toHaveTextContent('Unable to connect.');
  expect(screen.getByRole('link', { name: 'CMS image' })).toBeVisible();
  expect(screen.getAllByText('—', { exact: true, selector: 'p' })).toHaveLength(3);
  expect(screen.queryByText(/0\.0000/)).not.toBeInTheDocument();
});

test.each([{ source: null }, { source: [] }])(
  'missing or empty pricing source $source has no invented model table',
  ({ source }) => {
    view(pricing(), source);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      source === null ? 'Unable to connect.' : 'Content is being prepared.',
    );
  },
);

test('RTL pricing isolates amounts and keeps model links in the active locale', () => {
  const locale = 'ar';
  view(pricing(), models, { locale });
  expect(screen.getByRole('link', { name: 'CMS video' })).toHaveAttribute(
    'href',
    `/${locale}/models/editorial-video`,
  );
  const list = screen.getByRole('table');
  expect(list.textContent).not.toMatch(/studio\.|cmsModel\.|catalog\./);
  expect(list.querySelectorAll('bdi[dir="ltr"]').length).toBeGreaterThan(0);
});

test('built-in interface messages display real amounts without untranslated studio.billing.credits', async () => {
  const { TestLocaleProvider } = await import('../../../../i18n/testing/locale-provider');
  const { container } = render(
    <TestLocaleProvider initialLocale="zh">
      <ModelPricingTable models={models} pricing={pricing()} />
    </TestLocaleProvider>,
  );
  expect(container.textContent).not.toContain('studio.billing.credits');
  expect(container.textContent).toContain('900,719,925,474.0993');
  expect(screen.getByRole('table')).toBeInTheDocument();
});

test('price-cell icon opens every media rate without adding model rows and Escape restores focus', async () => {
  const user = userEvent.setup();
  view(pricing());
  expect(screen.queryByRole('button', { name: 'Pricing · CMS text' })).not.toBeInTheDocument();
  const trigger = screen.getByRole('button', { name: 'Pricing · CMS video' });
  expect(trigger.closest('td')).not.toBeNull();
  await user.click(trigger);
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('2.0003 credits per 1 video second')).toBeVisible();
  expect(within(dialog).getByText('3.0000 credits per 1 video second')).toBeVisible();
  expect(within(dialog).getByText('720p')).toBeVisible();
  expect(within(dialog).getByText('1080p')).toBeVisible();
  expect(within(dialog).getByText('5 / 10')).toBeVisible();
  expect(within(dialog).getByText('Audio · Enabled')).toBeVisible();
  expect(within(dialog).getByText('Audio · Disabled')).toBeVisible();
  expect(
    within(screen.getAllByRole('table', { name: 'Pricing' })[0]).getAllByRole('rowheader'),
  ).toHaveLength(3);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});

test('Core-only model keeps one public name without inventing provider metadata or a detail link', () => {
  const data = pricing();
  if (data.status !== 'available') throw new Error('Expected pricing');
  view({ status: 'available', models: [data.models[1]] }, [
    { id: 'core-image', modelId: 'cms/image', name: 'public/image', developer: '' },
  ]);
  const table = screen.getByRole('table', { name: 'Pricing' });
  expect(within(table).getAllByRole('rowheader')).toHaveLength(1);
  expect(within(table).getAllByText('public/image')).toHaveLength(1);
  expect(within(table).queryByRole('link')).not.toBeInTheDocument();
  expect(within(table).queryByText('Image vendor')).not.toBeInTheDocument();
  expect(within(table).getByText('0.4001 – 0.8002 credits per 1 image')).toBeVisible();
});

test('full pricing retains output limits and published support', async () => {
  view(pricing(), [
    {
      ...models[0],
      contextWindowTokens: 1000000,
      maxOutputTokens: 524288,
      tasks: ['reasoning'],
      inputModalities: ['text', 'image', 'video'],
      outputModalities: ['text'],
    },
    {
      ...models[1],
      contextWindowTokens: null,
      maxOutputTokens: null,
      tasks: [],
      inputModalities: ['text'],
    },
  ]);
  const text = screen.getByRole('rowheader', { name: 'CMS text' }).closest('tr');
  const image = screen.getByRole('rowheader', { name: 'CMS image' }).closest('tr');
  if (!text || !image) throw new Error('Missing model facts');
  expect(within(text).getByTitle('1,000,000 tokens')).toHaveTextContent('1M');
  expect(within(text).getByText('524,288 tokens')).toBeVisible();
  expect(within(text).getByText('Text · Image · Video')).toBeVisible();
  expect(within(text).getByRole('img', { name: 'Image · Supported' })).toBeVisible();
  const user = userEvent.setup();
  await user.click(within(text).getByRole('button', { name: 'Capability · CMS text' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByTitle('Reasoning · Supported')).toBeVisible();
  expect(within(dialog).getByTitle('Image · Supported')).toBeVisible();
  await user.keyboard('{Escape}');
  expect(within(image).getAllByText('/')).toHaveLength(2);
  expect(
    within(image).queryByRole('img', { name: 'Reasoning · Supported' }),
  ).not.toBeInTheDocument();
  await user.click(within(image).getByRole('button', { name: 'Capability · CMS image' }));
  expect(within(screen.getByRole('dialog')).queryByText('Reasoning')).not.toBeInTheDocument();
  const inputs = within(screen.getByRole('dialog')).getByRole('region', { name: 'Input' });
  expect(within(inputs).queryByText('Image')).not.toBeInTheDocument();
});

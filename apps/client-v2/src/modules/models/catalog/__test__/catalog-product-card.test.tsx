import { modelPricingFixture } from '../../testing/model-pricing';
import { render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { AnchorHTMLAttributes } from 'react';
import { TestLocaleProvider } from '../../../../i18n/testing/locale-provider';
import { CatalogProductCard } from '../catalog-product-card';
import { CatalogDirectoryPriceView } from '../catalog-directory-price-view';
import { NextIntlClientProvider } from 'next-intl';
import { parseModelCard } from '../../service/cms/parse-model-card.server';
import { publishedCardFixture } from '../../testing';
import type { CoreModelPricing } from '../../public-model-pricing-contract';
import { parseModelCatalogDetail } from '../../service/core/read-model-catalog.server';

vi.mock('../../../../lib/navigation', () => ({
  Link: ({
    locale,
    href,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { locale: string; href: string }) => (
    <a {...props} href={`/${locale}${href}`} />
  ),
}));
afterEach(() => vi.unstubAllGlobals());
const model = parseModelCard(publishedCardFixture());
const price: CoreModelPricing = modelPricingFixture({
  modelId: model.modelId,
  modelName: model.modelId,
  available: true,
  priceVersion: 1,
  rows: [
    {
      discounted: false,
      category: 'input',
      discount: null,
      durationPrices: [],
      resolution: null,
      durations: [],
      generateAudio: null,
      code: 'input',
      unit: 'million_tokens',
      priceMicro: '150000',
    },
    {
      discounted: false,
      category: 'output',
      discount: null,
      durationPrices: [],
      resolution: null,
      durations: [],
      generateAudio: null,
      code: 'output',
      unit: 'million_tokens',
      priceMicro: '600000',
    },
  ],
});
function show(patch: Partial<Parameters<typeof CatalogProductCard>[0]> = {}) {
  return render(
    <TestLocaleProvider>
      <ul>
        <CatalogProductCard
          model={model}
          price={price}
          preview={null}
          priority={false}
          locale="en"
          href="/models/demo-orion-text-v1?catalog=%2Fmodels%3Fsort%3Dname"
          {...patch}
        />
      </ul>
    </TestLocaleProvider>,
  );
}

test('regression: context tiers show the lowest input and output card prices instead of no quote', () => {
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
      },
    },
  });
  show({
    price: modelPricingFixture({
      ...price,
      rows: detail.rows.map(({ code, unit, priceMicro, tokenDirection, contextRange }) => ({
        discounted: false,
        code,
        unit,
        priceMicro,
        tokenDirection,
        contextRange,
      })),
    }),
  });
  const card = screen.getByRole('listitem');
  expect(within(card).getByText('90', { exact: true })).toBeVisible();
  expect(within(card).getByText('450', { exact: true })).toBeVisible();
  expect(within(card).queryByText('180', { exact: true })).not.toBeInTheDocument();
  expect(within(card).queryByText('No public quote')).not.toBeInTheDocument();
});

test('the compact catalog card links to details and shows both token prices', () => {
  show();
  const link = screen.getByRole('link', { name: 'View Local Demo Orion details' });
  expect(link).toHaveAttribute('target', '_blank');
  expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  expect(link).toHaveAttribute(
    'href',
    '/models/demo-orion-text-v1?catalog=%2Fmodels%3Fsort%3Dname',
  );
  expect(within(link).getByRole('heading', { name: model.name })).toBeVisible();
  expect(within(link).getByText('15')).toBeVisible();
  expect(within(link).getByText('60')).toBeVisible();
  expect(within(link).getByText('credits / 1M tokens')).toBeVisible();
  expect(within(link).queryByRole('link')).not.toBeInTheDocument();
  expect(screen.queryByText('View model')).not.toBeInTheDocument();
});

test('regression: a dual-meter video card shows a starting price without a pricing link', () => {
  const detail = parseModelCatalogDetail({
    data: {
      model: {
        model_name: model.modelId,
        enable_groups: ['default'],
        supported_endpoint_types: ['openai-video'],
        pricing: {
          display: {
            version: 2,
            group: 'default',
            currency: 'USD',
            usage_fields: [
              { key: 'output', unit: 'second', unit_quantity: '1' },
              { key: 'reference', unit: 'second', unit_quantity: '1' },
            ],
            condition_fields: [{ key: 'resolution', values: ['480p', '720p'] }],
            rows: [
              {
                when: { resolution: '720p' },
                base_price_usd: '0',
                prices: { output: '0.1', reference: '0.08' },
              },
              {
                when: { resolution: '480p' },
                base_price_usd: '0',
                prices: { output: '0.05', reference: '0' },
              },
            ],
            examples: [],
          },
        },
      },
    },
  });
  show({
    model: {
      ...model,
      category: { key: 'video', name: 'video', id: '00000000-0000-4000-8000-000000000517' },
      modelKind: 'video' as const,
    },
    href: '/models/video',
    price: {
      ...price,
      rows: detail.rows,
      summaries: detail.summaries,
      directoryPrice: detail.directoryPrice,
    },
  });

  const card = within(screen.getByRole('listitem'));
  expect(card.getByRole('link')).toHaveAttribute('href', '/models/video');
  expect(card.getByText('5')).toBeVisible();
  expect(card.getByText('credits / second from')).toBeVisible();
  expect(card.queryByText('Pricing')).not.toBeInTheDocument();
});

test.each([
  ['task', undefined, 'credits / request'],
  ['credit', undefined, 'credits / credit (Provider)'],
  ['count', { en: 'image' }, 'credits / image'],
  ['count', { EN: 'image' }, 'credits / image'],
  ['count', undefined, 'credits / item'],
  ['count', { zh: '图片' }, 'credits / item'],
] as const)(
  'a %s-based video card with unit labels %j displays the billing unit and exact amount',
  (unit, unitLabel, unitText) => {
    const detail = parseModelCatalogDetail({
      data: {
        model: {
          model_name: model.modelId,
          enable_groups: ['default'],
          supported_endpoint_types: ['openai-video'],
          pricing: {
            display: {
              version: 2,
              group: 'default',
              currency: 'USD',
              usage_fields:
                unit === 'task'
                  ? []
                  : [
                      {
                        key: 'usage',
                        unit,
                        unit_quantity: '1',
                        ...(unitLabel && { unit_label: unitLabel }),
                      },
                    ],
              condition_fields: [],
              rows: [
                {
                  when: {},
                  base_price_usd: unit === 'task' ? '0.0000003' : '0',
                  prices: unit === 'task' ? {} : { usage: '0.0000003' },
                },
              ],
              examples: [],
            },
          },
        },
      },
    });
    show({
      model: {
        ...model,
        category: { key: 'video', name: 'video', id: '00000000-0000-4000-8000-000000000517' },
        modelKind: 'video' as const,
      },
      price: {
        ...price,
        rows: detail.rows,
        summaries: detail.summaries,
        directoryPrice: detail.directoryPrice,
      },
    });
    const card = within(screen.getByRole('listitem'));
    expect(card.getByText('0.00003')).toBeVisible();
    expect(card.getByText(unitText)).toBeVisible();
  },
);

test('an older CMS message bundle keeps the explicit count denominator visible', () => {
  render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{
        catalog: { provider: 'Provider' },
        cmsModel: { unitCredit: 'credits', billingUnit: 'Billing unit' },
      }}
    >
      <CatalogDirectoryPriceView
        value={{
          kind: 'details',
          discount: null,
          minimum: { unit: 'count', unitQuantity: '1', priceCredits: '0.2' },
        }}
        variant="card"
      />
    </NextIntlClientProvider>,
  );
  expect(screen.getByText('0.2')).toBeVisible();
  expect(screen.getByText('credits / 1 Billing unit')).toBeVisible();
});

test('image cards show the lowest condition price and its matching standard price without a range', () => {
  show({
    model: {
      ...model,
      category: { key: 'image', name: 'image', id: '00000000-0000-4000-8000-000000000517' },
      modelKind: 'image' as const,
    },
    preview: {
      mediaType: 'image',
      url: 'https://media.example/output.jpg',
      alt: 'Published image example',
      sourceLabel: 'Original example',
      sourceUrl: 'https://source.example/example',
    },
    price: modelPricingFixture({
      ...price,
      rows: [
        {
          discounted: false,
          category: 'image',
          discount: null,
          durationPrices: [],
          durations: [],
          generateAudio: null,
          code: 'large',
          unit: 'image',
          priceMicro: '40000',
          resolution: '2K',
        },
        {
          discounted: true,
          category: 'image',
          discount: 0.5,
          durationPrices: [],
          durations: [],
          generateAudio: null,
          code: 'small',
          unit: 'image',
          priceMicro: '15000',
          standardPriceMicro: '30000',
          resolution: '1K',
        },
      ],
    }),
  });
  expect(screen.getByRole('img', { name: 'Published image example' })).toHaveAttribute(
    'loading',
    'lazy',
  );
  expect(screen.getByText('1.5')).toBeVisible();
  expect(screen.queryByText('4')).not.toBeInTheDocument();
  expect(screen.getByText('3').closest('del')).not.toBeNull();
  expect(screen.getByText('OFF').parentElement).toHaveTextContent('50% OFF');
  expect(screen.getByText('credits / image from')).toBeVisible();
  expect(screen.queryByText('Context')).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Original example' })).toHaveAttribute(
    'href',
    'https://source.example/example',
  );
  expect(document.querySelector('a a')).toBeNull();
});

test.each([
  { state: 'missing', props: { price: undefined } },
  { state: 'empty', props: { price: modelPricingFixture({ ...price, rows: [] }) } },
])(
  '$state pricing leaves the model card visible and states that no quote is public',
  ({ props }) => {
    show(props);
    const card = within(screen.getByRole('link', { name: 'View Local Demo Orion details' }));
    expect(card.getByRole('heading', { name: model.name })).toBeVisible();
    expect(card.getByText(model.summary)).toBeVisible();
    expect(
      card.queryByText('This model is currently unavailable through Core.'),
    ).not.toBeInTheDocument();
    expect(card.getByText('No public quote')).toBeVisible();
    expect(card.queryByText('credits / 1M tokens')).not.toBeInTheDocument();
  },
);

test('regression: a card without CMS trial bindings keeps its public Core prices visible', () => {
  show({ model, price: { ...price, trialKinds: [] } });
  const card = within(screen.getByRole('link', { name: 'View Local Demo Orion details' }));
  expect(card.getByText('15')).toBeVisible();
  expect(card.getByText('60')).toBeVisible();
  expect(card.queryByText('No public quote')).not.toBeInTheDocument();
});

test('regression: a long-context text card omits the official-price block and keeps both sale rates', () => {
  show({ price: { ...price, officialTokenPrice: { input: '2000000', output: '10000000' } } });
  const card = within(screen.getByRole('listitem'));
  expect(card.queryByText(/Reference price|Official price/)).not.toBeInTheDocument();
  expect(card.queryByText('200', { exact: true })).not.toBeInTheDocument();
  expect(card.queryByText('1,000', { exact: true })).not.toBeInTheDocument();
  expect(card.getAllByText('credits / 1M tokens')).toHaveLength(1);
  expect(card.getByText('15', { exact: true })).toBeVisible();
  expect(card.getByText('60', { exact: true })).toBeVisible();
});

test('an unlisted model card with official rates still shows the absence of a local quote', () => {
  show({
    price: {
      ...price,
      available: false,
      pricingStatus: 'unavailable',
      officialTokenPrice: { input: '300000', output: '1200000' },
    },
  });
  const card = within(screen.getByRole('listitem'));
  expect(card.getByText('No public quote')).toBeVisible();
  expect(card.queryByText('30', { exact: true })).not.toBeInTheDocument();
  expect(card.queryByText('120', { exact: true })).not.toBeInTheDocument();
  expect(card.queryByText('15', { exact: true })).not.toBeInTheDocument();
});

test('disabled execution keeps the confirmed input and output rates with a details action', () => {
  show({ model: { ...model }, price: { ...price, available: false } });
  const card = within(screen.getByRole('listitem'));
  expect(card.getByText('15')).toBeVisible();
  expect(card.getByText('60')).toBeVisible();
  expect(card.queryByText(/Try →/)).not.toBeInTheDocument();
  expect(card.getByText(/View model/)).toBeVisible();
});

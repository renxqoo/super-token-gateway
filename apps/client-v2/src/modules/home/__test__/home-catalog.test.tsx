import { discountedImage, model } from './home-catalog-model';
import { modelPricingFixture } from '../../models/testing/pricing';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { HomePricingSection } from '../home-pricing-section';
import { HomeTestProvider } from './home-test-provider';
import { HomeUiProvider } from '../home-ui-provider';
import { publishedHomeFixture } from '../testing';
import { expect, test } from 'vitest';
import { HomeCatalog } from '../home-catalog';
import type { HomeCatalogSection } from '../home-catalog-contract';

function show(section: HomeCatalogSection, apiBaseUrl?: string) {
  return render(
    <HomeTestProvider>
      <HomeUiProvider>
        <HomeCatalog
          apiBaseUrl={apiBaseUrl}
          section={section}
          discovery={{
            ...publishedHomeFixture().discovery,
            groups: [{ kind: 'text', models: section.models.map((row) => row.id) }],
          }}
        />
      </HomeUiProvider>
    </HomeTestProvider>,
  );
}

test('discovery joins curated UUIDs in order and switches media without adding directory models', async () => {
  const items = [
    model(),
    { ...model(), id: 'second', name: 'Second pick' },
    { ...model(), id: 'other', name: 'Another image', medium: 'image' as const },
  ];
  render(
    <HomeTestProvider>
      <HomeUiProvider>
        <HomeCatalog
          discovery={{
            ...publishedHomeFixture().discovery,
            groups: [
              { kind: 'text', models: ['second', 'test'] },
              { kind: 'image', models: ['other'] },
            ],
          }}
          section={{ state: 'ready', models: items }}
        />
      </HomeUiProvider>
    </HomeTestProvider>,
  );
  expect(screen.getAllByRole('heading', { level: 3 }).map((node) => node.textContent)).toEqual([
    'Second pick',
    'Published model',
  ]);
  fireEvent.click(screen.getByRole('tab', { name: 'Image' }));
  expect(await screen.findByRole('heading', { name: 'Another image' })).toBeVisible();
});
test('pricing lists mixed discounts in published order without category buttons and keeps token units', () => {
  const entry = model();
  if (!entry.price) throw new Error('Missing price fixture');
  entry.price = {
    ...entry.price,
    summaries: [],
    rows: [],
    directoryPrice: {
      kind: 'details',
      discount: 0.2,
      minimum: { priceCredits: '1070', unit: 'token', unitQuantity: '1000000' },
    },
  };
  render(
    <HomeTestProvider>
      <HomeUiProvider>
        <HomePricingSection
          pricing={{
            ...publishedHomeFixture().pricing,
            models: ['image', 'test'],
            pricingLink: {
              kind: 'external',
              label: 'Compare plans',
              url: 'https://pricing.example/plans',
            },
          }}
          section={{
            state: 'ready',
            models: [
              entry,
              { ...entry, id: 'second', slug: 'second', name: 'Second model' },
              discountedImage(),
            ],
          }}
        />
      </HomeUiProvider>
    </HomeTestProvider>,
  );
  expect(screen.getByRole('link', { name: /Published model/ })).toHaveTextContent(
    'credits / 1,000,000 tokens',
  );
  expect(screen.queryByText('Second model')).toBeNull();
  expect(screen.getAllByRole('heading', { level: 3 }).map((node) => node.textContent)).toEqual([
    'Image model',
    'Published model',
  ]);
  expect(screen.getByRole('link', { name: 'Compare plans' })).toHaveAttribute(
    'href',
    'https://pricing.example/plans',
  );
  expect(screen.queryAllByRole('button')).toHaveLength(0);
});

test('a published text cover is visible instead of an unrelated request example', () => {
  show({ state: 'ready', models: [model()] });
  expect(screen.getByRole('img', { name: 'Published artwork' })).toBeVisible();
  expect(screen.queryByText('LLM')).toBeNull();
  expect(screen.queryByText(/POST \/v1/)).toBeNull();
});

test('image covers omit the resolution badge and retain the discount', () => {
  show({ state: 'ready', models: [discountedImage()] });
  expect(screen.getByText('-25.0%')).toBeVisible();
  expect(screen.queryByText('1K')).toBeNull();
});

test('an image with no cover does not advertise an unverified endpoint', () => {
  show({ state: 'ready', models: [{ ...model(), medium: 'image', preview: null }] });
  expect(screen.getByRole('heading', { name: 'Published model' })).toBeVisible();
  expect(screen.queryByText(/POST \/v1/)).toBeNull();
});

test('featured model rates omit the redundant OneAster price heading and still show input and output', () => {
  const { container } = show({ state: 'ready', models: [model()] });
  expect(screen.queryByText('OneAster price')).not.toBeInTheDocument();
  expect(container.querySelector('dl')).toHaveTextContent(
    'Input2credits / 1M tokensOutput10credits / 1M tokens',
  );
  expect(container.querySelector('del')).toBeNull();
  expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /View pricing/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Publisher artwork' })).not.toBeInTheDocument();
});

test('conditional video cards show only the minimum price and omit the pricing options action', () => {
  const entry = model();
  entry.price = modelPricingFixture({
    modelId: 'published-model',
    modelName: 'published-model',
    available: true,
    priceVersion: 1,
    rows: [
      { code: 'video-1080', unit: 'second', priceMicro: '9000', resolution: '1080p' },
      {
        code: 'video-720',
        unit: 'second',
        priceMicro: '2500',
        standardPriceMicro: '5000',
        resolution: '720p',
      },
    ],
  });
  show({ state: 'ready', models: [entry] });
  expect(screen.queryByText('1080p')).not.toBeInTheDocument();
  expect(screen.getByText('0.25')).toBeVisible();
  expect(screen.queryByText(/0\.9/)).not.toBeInTheDocument();
  expect(screen.getByText('0.5').closest('del')).not.toBeNull();
  expect(screen.getByText('−50%')).toBeVisible();
  expect(screen.getByText('credits / seconds')).toBeVisible();
  expect(screen.queryByRole('link', { name: 'View pricing options' })).not.toBeInTheDocument();
});

test.each([
  {
    minimum: { priceCredits: '6.80000001', unit: 'second', unitQuantity: '1' } as const,
    start: '6.80000001',
  },
  {
    minimum: { priceCredits: '1070', unit: 'token', unitQuantity: '1000000' } as const,
    start: undefined,
  },
  { minimum: undefined, start: undefined },
])(
  'featured video cards omit the standalone Pricing link for detailed quotes: $minimum',
  ({ minimum, start }) => {
    const entry = model();
    if (!entry.price) throw new Error('Missing price fixture');
    entry.medium = 'video';
    entry.price = {
      ...entry.price,
      rows: [],
      summaries: [],
      directoryPrice: { kind: 'details', minimum, discount: null },
    };
    show({ state: 'ready', models: [entry] });
    const item = screen.getByRole('heading', { name: entry.name }).closest('li');
    if (!item) throw new Error('Missing model card');
    const card = within(item);
    expect(card.queryByText('OneAster price')).not.toBeInTheDocument();
    expect(card.queryByRole('link', { name: 'Pricing' })).not.toBeInTheDocument();
    expect(card.getByRole('link', { name: /Published model/ })).toHaveAttribute('href', entry.href);
    if (start) {
      expect(card.getByText(start)).toBeVisible();
      expect(card.getByText('credits / second from')).toBeVisible();
    } else {
      expect(card.queryByText(/credits/)).not.toBeInTheDocument();
    }
  },
);

test('an unavailable Core execution model retains its published input and output prices', () => {
  const entry = model();
  if (entry.price) entry.price.available = false;
  show({ state: 'ready', models: [entry] });
  expect(screen.getByText('2')).toBeVisible();
  expect(screen.getByText('10')).toBeVisible();
  expect(screen.queryByText('No public Core quote is published for this model.')).toBeNull();
});

test('every explicitly selected model remains visible without truncating the ordered selection', () => {
  const entries = Array.from({ length: 6 }, (_, index) => ({
    ...model(),
    id: String(index),
    slug: `model-${index}`,
    name: `Published model ${index}`,
  }));
  show({ state: 'ready', models: entries });
  expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(6);
  expect(screen.getByRole('heading', { name: 'Published model 4' })).toBeVisible();
});

test.each([true, false])(
  'Core execution availability %s preserves zero rates and exact large amounts in bidi isolation',
  (available) => {
    const entry = model();
    if (!entry.price) throw new Error('Missing price fixture');
    entry.price.available = available;
    entry.price.rows = [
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
        priceMicro: '9007199254740993',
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
        priceMicro: '0',
      },
    ];
    entry.price = modelPricingFixture(entry.price);
    entry.price = modelPricingFixture(entry.price);
    const { container } = show({ state: 'ready', models: [entry] });
    expect([...container.querySelectorAll('dd bdi')].map((node) => node.textContent)).toEqual([
      '900,719,925,474.0993',
      '0',
    ]);
    expect(
      [...container.querySelectorAll('dd bdi')].every((node) => node.getAttribute('dir') === 'ltr'),
    ).toBe(true);
  },
);

test('a legal forty-digit micro-credit rate is rendered completely without losing precision', () => {
  const entry = model();
  if (!entry.price) throw new Error('Missing price fixture');
  entry.price.rows = [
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
      priceMicro: '1234567890123456789012345678901234567890',
    },
  ];
  entry.price = modelPricingFixture(entry.price);
  const { container } = show({ state: 'ready', models: [entry] });
  expect(container.querySelector('dd bdi')).toHaveTextContent(
    '123,456,789,012,345,678,901,234,567,890,123,456.789',
  );
});

test.each(['ready', 'unavailable', 'details only'])(
  'home cards show Explore without an availability label when the model is %s',
  (state) => {
    const entry = model();
    if (state === 'details only') entry.price = null;
    if (state === 'unavailable' && entry.price) entry.price.available = false;
    show({ state: 'ready', models: [entry] });
    const link = screen.getByRole('link', { name: /Published model/ });
    expect(link).not.toHaveTextContent(/Ready to try|Currently unavailable|Details only/);
    expect(link).toHaveTextContent('Explore');
  },
);

test.each(['missing', 'failed', 'unpriced video'])(
  'home cards keep Explore without a price notice or trial promise when pricing is %s',
  (state) => {
    const entry = model();
    if (!entry.price) throw new Error('Missing price fixture');
    if (state === 'unpriced video') {
      entry.medium = 'video';
      entry.price = {
        ...entry.price,
        pricingStatus: 'unavailable',
        directoryPrice: null,
        summaries: [],
        rows: [],
      };
    } else {
      entry.price = null;
      entry.priceUnavailable = state === 'failed';
    }
    show({ state: 'ready', models: [entry] });
    const link = screen.getByRole('link', { name: /Explore/ });
    expect(link).toHaveAttribute('href', '/en/models/published-model');
    expect(within(link).queryByText(/Try/)).toBeNull();
    expect(link).not.toHaveTextContent(/No public Core quote|Unable to connect|—/);
  },
);

test('the compact model panel shows the API endpoint published by the site', () => {
  show({ state: 'ready', models: [model()] }, 'https://gateway.example.com/api/v1');
  expect(screen.getByRole('button', { name: 'gateway.example.com/api/v1' })).toBeVisible();
  expect(screen.queryByText('api.oneaster.ai/v1')).toBeNull();
});

test('the compact model panel omits the copy action when the site has no endpoint', () => {
  show({ state: 'ready', models: [model()] });
  expect(screen.queryByRole('button')).toBeNull();
});

test.each([{ ids: [] }, { ids: ['test'] }])(
  'pricing keeps the published guide without inventing discounts for $ids',
  ({ ids }) => {
    const { pricing } = publishedHomeFixture();
    render(
      <HomeTestProvider>
        <HomeUiProvider>
          <HomePricingSection
            pricing={{
              ...pricing,
              models: ids,
              pricingLink: { kind: 'internal', path: '/pricing', label: 'Compare rates' },
            }}
            section={{ state: 'ready', models: [model()] }}
          />
        </HomeUiProvider>
      </HomeTestProvider>,
    );
    expect(screen.getByRole('heading', { name: pricing.title })).toBeVisible();
    expect(screen.getByText(pricing.description)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Compare rates' })).toHaveAttribute('href', '/pricing');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Published model')).toBeNull();
  },
);

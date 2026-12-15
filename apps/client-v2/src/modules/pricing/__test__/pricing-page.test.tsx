import { modelPricingFixture } from '../../models/testing/pricing';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { PricingDirectory, PricingPage, type PricingEntry } from '../index';
import { ConsoleEntryContext } from '../../site';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import { publishedHomeFixture } from '../../home/testing';
import type * as Navigation from '../../../lib/navigation';

const { refresh, session } = vi.hoisted(() => ({ refresh: vi.fn(), session: { isLogin: false } }));
vi.mock('../../auth/session', () => ({ useAuth: () => session }));
vi.mock('../../../lib/navigation', async (original) => ({
  ...(await original<typeof Navigation>()),
  useRouter: () => ({ refresh }),
}));

const entries: PricingEntry[] = [
  {
    id: 'video',
    modelId: 'video-model',
    name: 'Video model',
    slug: 'video-model',
    developer: 'Studio',
    category: 'video',
    modelKind: 'video',
    priceUnavailable: false,
    contextWindowTokens: null,
    price: modelPricingFixture({
      modelId: 'video-model',
      modelName: 'video-model',
      trialKinds: ['video'],
      available: true,
      priceVersion: 1,
      rows: [
        {
          discounted: false,
          category: 'video' as const,
          discount: 0.5,
          officialPriceMicro: '160000',
          durationPrices: [],
          durations: [],
          generateAudio: null,
          code: '720p',
          unit: 'second',
          priceMicro: '80000',
          resolution: '720p',
        },
        {
          discounted: false,
          category: 'video' as const,
          discount: null,
          durationPrices: [],
          durations: [],
          generateAudio: null,
          code: '1080p',
          unit: 'second',
          priceMicro: '130000',
          resolution: '1080p',
        },
      ],
    }),
  },
  {
    id: 'text',
    modelId: 'text-model',
    name: 'Language model',
    slug: 'language-model',
    developer: 'Research',
    category: 'text',
    modelKind: 'text',
    priceUnavailable: false,
    contextWindowTokens: 128000,
    price: modelPricingFixture({
      modelId: 'text-model',
      modelName: 'text-model',
      trialKinds: ['text'],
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
          priceMicro: '10000',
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
          priceMicro: '20000',
        },
      ],
    }),
  },
  {
    id: 'image',
    modelId: 'image-model',
    name: 'Image model',
    slug: 'image-model',
    developer: 'Studio',
    category: 'image',
    modelKind: 'image',
    priceUnavailable: false,
    contextWindowTokens: null,
  },
];

const categories = [
  { value: 'text', label: 'Text', count: 1, showInFilters: true },
  { value: 'vision-tools', label: 'Vision Tools', count: 1, showInFilters: true },
  { value: 'embedding', label: 'Embedding', count: 1, showInFilters: false },
];

function page(
  resource: Omit<
    Extract<Parameters<typeof PricingDirectory>[0]['resource'], { status: 'ready' }>,
    'categories'
  > = { status: 'ready', entries, pricesUnavailable: false },
) {
  return (
    <TestLocaleProvider>
      <PricingPage home={null}>
        <PricingDirectory resource={{ ...resource, categories }} />
      </PricingPage>
    </TestLocaleProvider>
  );
}

test('unified rate table displays starting USD price, reference comparison, savings badge, and output per dollar', () => {
  render(page());
  const row = screen.getByRole('row', { name: /Video model/ });
  expect(row).toHaveTextContent('Video 720p · per sec');
  expect(row).toHaveTextContent('$0.080');
  expect(row).toHaveTextContent('$0.160');
  expect(row).toHaveTextContent('-50.0%');
  expect(row).toHaveTextContent('12.5 sec');
  expect(row).not.toHaveTextContent('$0.130');
  const unpriced = screen.getByRole('row', { name: /Image model/ });
  expect(unpriced).toHaveTextContent('Rate not published');
  expect(unpriced).not.toHaveTextContent('$0');
});

test('models with no supported Core trial lead to details instead of promising a trial even when priced', () => {
  render(
    page({
      status: 'ready',
      pricesUnavailable: false,
      entries: entries.map((entry) => ({
        ...entry,
        price:
          entry.price && entry.modelKind === 'video'
            ? { ...entry.price, trialKinds: [] }
            : entry.price,
      })),
    }),
  );
  const row = screen.getByRole('row', { name: /Video model/ });
  expect(within(row).getByRole('link', { name: 'View Video model' })).toHaveAttribute(
    'href',
    '/models/video-model',
  );
  expect(within(row).queryByRole('link', { name: /Try/ })).toBeNull();
  expect(screen.getByRole('link', { name: 'Try Language model' })).toHaveAttribute(
    'href',
    '/models/language-model',
  );
  expect(screen.getByRole('link', { name: 'View Image model' })).toHaveAttribute(
    'href',
    '/models/image-model',
  );
});

test('a failed quote is retryable without marking the rate as unpublished', () => {
  render(
    page({
      status: 'ready',
      pricesUnavailable: true,
      entries: entries.map((entry) => ({
        ...entry,
        priceUnavailable: entry.modelKind === 'image',
      })),
    }),
  );
  const row = screen.getByRole('row', { name: /Image model/ });
  expect(row).not.toHaveTextContent('Rate not published');
  expect(row).toHaveTextContent('Price unavailable');
  expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  expect(screen.getByRole('row', { name: /Video model/ })).toHaveTextContent('$0.080');
});

test('cost estimator computes real unit receipt savings and responds to preset and modality selection', async () => {
  const user = userEvent.setup();
  render(page());
  const estimator = screen.getByRole('region', { name: 'Estimate your monthly savings' });
  expect(within(estimator).getByText('Save 50.0%')).toBeVisible();
  expect(within(estimator).getByText('$240.00 / mo')).toBeVisible();
  expect(within(estimator).getByText('$480.00 / mo')).toBeVisible();
  expect(within(estimator).getByText('Estimated savings: $240.00 / mo')).toBeVisible();

  await user.click(within(estimator).getByRole('button', { name: 'Creator (500s/mo)' }));
  expect(within(estimator).getByText('$40.00 / mo')).toBeVisible();
  expect(within(estimator).getByText('Estimated savings: $40.00 / mo')).toBeVisible();

  await user.click(within(estimator).getByRole('button', { name: 'Text LLM' }));
  expect(within(estimator).getByText('$0.010 / 1M tokens')).toBeVisible();
});

test('search, category, and provider filters work together and clearing restores all models', async () => {
  const user = userEvent.setup();
  render(page());
  await user.type(screen.getByRole('searchbox'), '  STUDIO ');
  expect(screen.getByRole('row', { name: /Video model/ })).toBeVisible();
  expect(screen.queryByRole('row', { name: /Language model/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: 'Text' }));
  expect(screen.getByRole('status')).toHaveTextContent('No models match these filters.');
  await user.click(screen.getByRole('button', { name: 'Clear all filters' }));
  expect(screen.getByRole('row', { name: /Language model/ })).toBeVisible();
  expect(screen.getByRole('searchbox')).toHaveValue('');

  await user.click(screen.getByRole('button', { name: 'Research' }));
  expect(screen.getByRole('row', { name: /Language model/ })).toBeVisible();
  expect(screen.queryByRole('row', { name: /Video model/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Research' }));
  expect(screen.getByRole('row', { name: /Video model/ })).toBeVisible();
});

test('pricing omits the Embedding tab and shows published Embedding models under All', () => {
  render(
    page({
      status: 'ready',
      entries: [
        ...entries,
        {
          id: 'vector',
          modelId: 'vector-model',
          name: 'Vector model',
          slug: 'vector-model',
          developer: 'Research',
          category: 'embedding',
          modelKind: 'embedding',
          priceUnavailable: false,
          contextWindowTokens: null,
        },
      ],
      pricesUnavailable: false,
    }),
  );
  expect(screen.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByRole('tab', { name: 'Embedding' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Vector model' })).toBeVisible();
});

test('pricing filters by the CMS category while keeping the unified rate sheet', async () => {
  const user = userEvent.setup();
  render(
    page({
      status: 'ready',
      entries: entries.map((entry) =>
        entry.category === 'image'
          ? { ...entry, category: 'vision-tools', modelKind: 'image' }
          : entry,
      ),
      pricesUnavailable: false,
    }),
  );
  await user.click(screen.getByRole('tab', { name: 'Vision Tools' }));
  expect(screen.getByRole('link', { name: 'Image model' })).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Video model' })).not.toBeInTheDocument();
});

test('pricing actions lead to the requested login and documentation destinations', () => {
  render(
    <TestLocaleProvider>
      <ConsoleEntryContext value>
        <PricingPage home={publishedHomeFixture()}>
          <PricingDirectory
            resource={{ status: 'ready', entries, categories, pricesUnavailable: false }}
          />
        </PricingPage>
      </ConsoleEntryContext>
    </TestLocaleProvider>,
  );
  expect(screen.getAllByRole('link', { name: 'Get an API key' })[0]).toHaveAttribute(
    'href',
    '/login?next=%2Fconsole%2Fkeys',
  );
  const [documentation] = screen.getAllByRole('link', { name: 'Read API docs' });
  expect(documentation).toHaveAttribute('href', 'https://docs.oneaster.ai/en');
});

test('missing CMS and Core data keep failure states explicit and retry refreshes the route', async () => {
  const user = userEvent.setup();
  render(
    <TestLocaleProvider>
      <PricingPage home={null}>
        <PricingDirectory resource={{ status: 'unavailable' }} />
      </PricingPage>
    </TestLocaleProvider>,
  );
  expect(screen.getByRole('status')).toBeVisible();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.queryByText('How does pricing work?')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(refresh).toHaveBeenCalledOnce();
});

test('empty directories and partial quote failures are distinct from zero prices', () => {
  const { rerender } = render(page({ status: 'ready', entries: [], pricesUnavailable: false }));
  expect(screen.getByRole('status')).toBeVisible();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  rerender(page({ status: 'ready', entries, pricesUnavailable: true }));
  expect(screen.getByRole('status')).toBeVisible();
  expect(screen.getByRole('row', { name: /Language model/ })).toBeVisible();
});

test('a valid integration without Core availability cannot promise a trial', () => {
  render(
    page({
      status: 'ready',
      pricesUnavailable: false,
      entries: entries.map((entry) => ({
        ...entry,
        price: entry.price && { ...entry.price, available: false },
      })),
    }),
  );
  expect(screen.getByRole('link', { name: 'View Video model' })).toHaveAttribute(
    'href',
    '/models/video-model',
  );
  expect(screen.queryByRole('link', { name: /Try / })).toBeNull();
});

test('a pricing retry with only text rates restores the text model and its own volume', () => {
  const view = render(
    page({
      status: 'ready',
      pricesUnavailable: true,
      entries: entries.map((entry) => ({ ...entry, price: undefined, priceUnavailable: true })),
    }),
  );
  expect(screen.queryByRole('region', { name: 'Estimate your monthly savings' })).toBeNull();
  view.rerender(
    page({
      status: 'ready',
      pricesUnavailable: false,
      entries: entries.filter((entry) => entry.modelKind === 'text'),
    }),
  );
  const estimator = within(screen.getByRole('region', { name: 'Estimate your monthly savings' }));
  expect(estimator.getByRole('combobox')).toHaveValue('language-model');
  expect(estimator.getByText('$0.50 / mo')).toBeVisible();
});

test('Chinese estimates use published modality and preset labels', () => {
  render(
    <TestLocaleProvider initialLocale="zh">
      <PricingPage home={null}>
        <PricingDirectory
          resource={{ status: 'ready', categories, entries, pricesUnavailable: false }}
        />
      </PricingPage>
    </TestLocaleProvider>,
  );
  const estimator = within(screen.getByRole('region', { name: '估算你的月度成本节省' }));
  expect(estimator.getByRole('button', { name: '文本' })).toBeVisible();
  expect(estimator.getByRole('button', { name: '创作者（500 秒/月）' })).toBeVisible();
  expect(screen.getByRole('row', { name: /Video model/ })).toHaveTextContent('视频 720p · 每秒');
});

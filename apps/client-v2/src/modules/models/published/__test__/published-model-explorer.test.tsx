import { modelPricingFixture } from '../../testing/model-pricing';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import type { AnchorHTMLAttributes } from 'react';
import type { AbstractIntlMessages } from 'next-intl';
import { PublishedModelList } from '../published-model-list';
function publishedList(props: Parameters<typeof PublishedModelList>[0]) {
  return <PublishedModelList {...props} />;
}
import { publishedModelFixture, publishedViewPageFixture } from '../../testing/published-model';
import { parsePublishedModel } from '../../service/cms/parse-published-model.server';
import { renderRuntime, runtimeFacets, runtimeMessages } from './runtime-test-fixture';
const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('../../../../lib/navigation', () => ({
  useRouter: () => navigation,
  usePathname: () => '/models',
  Link: ({
    locale,
    href,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { locale: string; href: string }) => (
    <a {...props} href={`${locale ? `/${locale}` : ''}${href}`} />
  ),
}));
vi.mock('next-intl/server', async () => {
  const { createTranslator } = await import('next-intl');
  const { runtimeMessages: publicationMessages } = await import('./runtime-test-fixture');
  const messages: AbstractIntlMessages = publicationMessages;
  return {
    getTranslations: ({ namespace }: { namespace: string }) =>
      createTranslator({ locale: 'en', messages, namespace }),
  };
});
const model = () =>
  parsePublishedModel(publishedModelFixture(), { locale: 'en', slug: 'demo-orion-text-v1' });
const props = () => ({
  locale: 'en',
  publication: publishedViewPageFixture([model()]),
  query: {},
  facets: runtimeFacets,
  previews: {},
  pricing: { status: 'available', models: [] } as const,
});
beforeEach(() => {
  localStorage.clear();
  navigation.push.mockClear();
  navigation.replace.mockClear();
  window.history.replaceState({}, '', '/models');
});

test('published catalog restores searchable input and keyboard focus without a local model catalog', async () => {
  renderRuntime(await Promise.resolve(publishedList(props())));
  const search = screen.getByRole('searchbox', { name: 'Search models or providers' });
  fireEvent.keyDown(document.body, { key: '/' });
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: '  Orion %_  ' } });
  fireEvent.submit(screen.getByRole('search'));
  expect(navigation.push).toHaveBeenCalledWith('/models?search=Orion+%25_&page=1');
});

test('sorting retains the current category and search and subsequent searches retain sort and availableOnly', async () => {
  const user = userEvent.setup();
  renderRuntime(
    publishedList({
      ...props(),
      query: { category: 'image', search: 'Orion', availableOnly: true, page: 4 },
    }),
  );
  await user.click(screen.getByRole('combobox', { name: 'Sort by' }));
  await user.click(screen.getByRole('option', { name: 'Recently updated' }));
  const first = new URL(String(navigation.push.mock.calls.at(-1)?.[0]), 'https://oneaster.test');
  expect(Object.fromEntries(first.searchParams)).toEqual({
    search: 'Orion',
    category: 'image',
    availableOnly: 'true',
    sort: 'updated',
    page: '1',
  });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'new query' } });
  fireEvent.submit(screen.getByRole('search'));
  const next = new URL(String(navigation.push.mock.calls.at(-1)?.[0]), 'https://oneaster.test');
  expect(Object.fromEntries(next.searchParams)).toEqual({
    search: 'new query',
    category: 'image',
    availableOnly: 'true',
    sort: 'updated',
    page: '1',
  });
});

test('pagination and secure new-window detail links retain the complete query and catalog fragment', () => {
  window.history.replaceState({}, '', '/models?page=2#results');
  const publication = publishedViewPageFixture([model()], { page: 2, limit: 1, totalDocs: 3 });
  renderRuntime(
    publishedList({
      ...props(),
      publication,
      query: {
        page: 2,
        limit: 1,
        search: 'Orion',
        developer: 'OneAster',
        sort: 'name',
        ids: ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000010'],
        task: 'coding',
      },
    }),
  );
  expect(screen.getByRole('button', { name: 'Load more' })).toBeVisible();
  const details = screen.getByRole('link', { name: 'View Local Demo Orion details' });
  expect(details).toHaveAttribute('target', '_blank');
  expect(details).toHaveAttribute('rel', 'noopener noreferrer');
  const inner = new URL(
    details.getAttribute('href') ?? '',
    'https://oneaster.test',
  ).searchParams.get('catalog');
  expect(inner).toBe(
    '/models?page=2&limit=1&search=Orion&developer=OneAster&sort=name&ids=00000000-0000-4000-8000-000000000001%2C00000000-0000-4000-8000-000000000010&task=coding#results',
  );
});

test('category selection preserves the search and developer filter while returning to the first page', () => {
  const developer = '00000000-0000-4000-8000-000000000201';
  renderRuntime(publishedList({ ...props(), query: { page: 4, search: 'Orion', developer } }));
  fireEvent.click(
    within(
      screen.getByRole('group', {
        name: runtimeMessages.catalog.publishedFilters.category,
      }),
    ).getByRole('button', {
      name: /Text/,
    }),
  );
  const query = new URL(String(navigation.push.mock.calls[0][0]), 'https://oneaster.test')
    .searchParams;
  expect(Object.fromEntries(query)).toEqual({
    page: '1',
    search: 'Orion',
    developer,
    category: 'text',
  });
});

test('catalog switches between independent cards and the directory table without navigating', () => {
  const value = model();
  const view = renderRuntime(
    publishedList({
      ...props(),
      publication: publishedViewPageFixture([value]),
      pricing: {
        status: 'available',
        models: [
          modelPricingFixture({
            modelId: value.modelId,
            modelName: 'core/real-price',
            available: true,
            priceVersion: 1,
            rows: [
              {
                category: 'input',
                discount: null,
                durationPrices: [],
                resolution: null,
                durations: [],
                generateAudio: null,
                discounted: false,
                code: 'input',
                unit: 'million_tokens',
                priceMicro: '150000',
              },
              {
                category: 'output',
                discount: null,
                durationPrices: [],
                resolution: null,
                durations: [],
                generateAudio: null,
                discounted: false,
                code: 'output',
                unit: 'million_tokens',
                priceMicro: '600000',
              },
            ],
          }),
        ],
      },
    }),
  );
  const list = screen.getByRole('button', { name: 'List' });
  const table = screen.getByRole('button', { name: 'Table' });
  expect(list).toHaveTextContent('List');
  expect(table).toHaveTextContent('Table');
  expect(list).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('listitem')).toBeVisible();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  fireEvent.click(table);
  expect(table).toHaveAttribute('aria-pressed', 'true');
  expect(list).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  const prices = within(screen.getByRole('table'));
  expect(prices.getByRole('link', { name: value.name })).toHaveAttribute(
    'href',
    `/models/${value.slug}`,
  );
  expect(prices.getByText('15', { exact: true })).toBeVisible();
  expect(prices.getByText('60', { exact: true })).toBeVisible();
  fireEvent.click(list);
  expect(screen.getByRole('heading', { name: value.name })).toBeVisible();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(navigation.push).not.toHaveBeenCalled();
  fireEvent.click(table);
  view.rerender(
    publishedList({
      ...props(),
      query: { category: 'image' },
      publication: publishedViewPageFixture([]),
    }),
  );
  expect(table).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.getByText('No models match these filters.')).toBeVisible();
});

test('table keeps published models visible when Core pricing is unavailable', () => {
  renderRuntime(publishedList({ ...props(), pricing: { status: 'unavailable' } }));
  fireEvent.click(screen.getByRole('button', { name: 'Table' }));
  expect(
    within(screen.getByRole('table')).getByRole('link', { name: 'Local Demo Orion' }),
  ).toBeVisible();
  expect(screen.getAllByText(runtimeMessages.auth.errors.network).length).toBeGreaterThan(0);
});

test('regression: provider chips sort by count without truncating flagship labs, capabilities localize, and filtered All count stays combined', () => {
  const facets = {
    ...runtimeFacets,
    categories: [
      { value: 'text', label: 'Text', count: 22, showInFilters: true },
      { value: 'image', label: 'Image', count: 8, showInFilters: true },
      { value: 'video', label: 'Video', count: 18, showInFilters: true },
      { value: 'audio', label: 'Audio', count: 2, showInFilters: true },
    ],
    developers: [
      { value: 'SmallLab1', count: 1 },
      { value: 'SmallLab2', count: 1 },
      { value: 'SmallLab3', count: 1 },
      { value: 'SmallLab4', count: 1 },
      { value: 'SmallLab5', count: 1 },
      { value: 'SmallLab6', count: 1 },
      { value: 'SmallLab7', count: 1 },
      { value: 'SmallLab8', count: 1 },
      { value: 'OpenAI', count: 12 },
      { value: 'Google DeepMind', count: 15 },
    ],
    capabilities: [
      { value: 'prompt-caching', label: 'prompt-caching', count: 4 },
      { value: 'local-deployment', label: 'local-deployment', count: 2 },
    ],
  };
  renderRuntime(
    publishedList({
      ...props(),
      publication: publishedViewPageFixture([model()], { page: 1, limit: 18, totalDocs: 2 }),
      query: { category: 'audio' },
      facets,
    }),
  );
  const allBtn = within(
    screen.getByRole('group', { name: runtimeMessages.catalog.publishedFilters.category }),
  ).getByRole('button', { name: 'All' });
  expect(allBtn).toHaveAttribute('data-count', '50+');
  expect(screen.getByText(`${runtimeMessages.catalog.models} · 2`)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Google DeepMind' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'OpenAI' })).toBeVisible();
  const providerButtons = screen
    .getAllByRole('button')
    .filter((btn) => btn.textContent === 'Google DeepMind' || btn.textContent === 'SmallLab1');
  expect(providerButtons[0]).toHaveTextContent('Google DeepMind');
  expect(screen.getByRole('button', { name: 'Prompt caching' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Local deployment' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'prompt-caching' })).not.toBeInTheDocument();
});

test('music task selection shows its localized label and hides counts from before price filtering', () => {
  renderRuntime(
    publishedList({
      ...props(),
      query: { task: 'music-generation', budget: 'under1' },
      facets: {
        ...runtimeFacets,
        tasks: [{ value: 'music-generation', label: 'music-generation', count: 1 }],
      },
    }),
  );
  expect(screen.getByText('Music generation')).toBeVisible();
  expect(screen.queryByText('music-generation')).not.toBeInTheDocument();
  const categories = screen.getByRole('group', {
    name: runtimeMessages.catalog.publishedFilters.category,
  });
  expect(within(categories).getByRole('button', { name: 'All' })).not.toHaveAttribute('data-count');
});

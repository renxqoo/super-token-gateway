import { modelPricingFixture } from '../../testing/model-pricing';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AnchorHTMLAttributes } from 'react';
import { PublishedModelResults } from '../published-model-results';
import { loadCatalogPage } from '../../catalog/load-catalog-page';
import { parseModelCard } from '../../service/cms/parse-model-card.server';
import { publishedCardFixture, publishedViewPageFixture } from '../../testing/published-model';
import { renderRuntime, runtimeMessages } from './runtime-test-fixture';

import { PublicQueryProvider } from '../../../../lib/query';
vi.mock('../../catalog/load-catalog-page', () => ({ loadCatalogPage: vi.fn() }));
vi.mock('../../../../lib/navigation', () => ({
  Link: ({ href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
const intersections: ((isIntersecting?: boolean) => void)[] = [];
const disconnect = vi.fn();
beforeEach(() => {
  intersections.length = 0;
  vi.mocked(loadCatalogPage).mockReset();
  disconnect.mockClear();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(
        private callback: (entries: { isIntersecting: boolean }[]) => void,
        private options: IntersectionObserverInit,
      ) {}
      observe(target: Element) {
        if (!(target instanceof HTMLDivElement)) return;
        expect(this.options.rootMargin).toBe('400px 0px');
        intersections.push((isIntersecting = true) => this.callback([{ isIntersecting }]));
      }
      disconnect() {
        disconnect();
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());
function model(index: number) {
  return {
    ...parseModelCard(publishedCardFixture()),
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    name: `Model ${index}`,
    modelId: `model-${index}`,
    slug: `model-${index}`,
  };
}
function page(index: number, count = 3) {
  return {
    ...publishedViewPageFixture([model(index)], { page: index, limit: 1, totalDocs: count }),
    previews: {},
    pricing: { status: 'available', models: [] } as const,
  };
}
function results(view: 'list' | 'table' = 'list') {
  return (
    <PublicQueryProvider>
      <PublishedModelResults
        publication={page(1)}
        locale="en"
        query={{ category: 'text', search: 'Model', limit: 1 }}
        hash=""
        previews={{}}
        pricing={page(1).pricing}
        view={view}
        enabled
      />
    </PublicQueryProvider>
  );
}

test('loading another page retains its published media beside the existing cards', async () => {
  const next = page(2);
  vi.mocked(loadCatalogPage).mockResolvedValue({
    ...next,
    previews: {
      [next.docs[0].id]: {
        mediaType: 'image',
        url: 'https://media.example/second.jpg',
        alt: 'Second model example',
      },
    },
  });
  renderRuntime(results());
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  expect(await screen.findByRole('img', { name: 'Second model example' })).toHaveAttribute(
    'src',
    'https://media.example/second.jpg',
  );
  expect(screen.getByRole('heading', { name: 'Model 1' })).toBeVisible();
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
});

test('first manual load enables near-bottom loading while keeping existing cards and ending explicitly', async () => {
  const waiting = Promise.withResolvers<ReturnType<typeof page>>();
  vi.mocked(loadCatalogPage).mockReturnValueOnce(waiting.promise).mockResolvedValueOnce(page(3));
  renderRuntime(results());
  expect(intersections).toHaveLength(0);
  expect(loadCatalogPage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  expect(screen.getByRole('heading', { name: 'Model 1' })).toBeVisible();
  expect(screen.getByRole('status', { name: 'Loading…' })).toBeVisible();
  expect(screen.getByRole('list')).toHaveAttribute('aria-busy', 'true');
  await waitFor(() =>
    expect(loadCatalogPage).toHaveBeenCalledExactlyOnceWith(
      'en',
      { category: 'text', search: 'Model', limit: 1, page: 2 },
      expect.any(AbortSignal),
    ),
  );
  await act(async () => {
    waiting.resolve(page(2));
    await waiting.promise;
  });
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
  await waitFor(() => expect(intersections.length).toBeGreaterThan(0));
  await act(async () => {
    intersections.at(-1)?.();
    await Promise.resolve();
  });
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(3));
  expect(screen.getByText('No more models')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
});

test('loading failure preserves cards and pauses automatic retry until the user retries', async () => {
  vi.mocked(loadCatalogPage)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(page(2));
  renderRuntime(results());
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible());
  expect(screen.getByRole('heading', { name: 'Model 1' })).toBeVisible();
  expect(intersections).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
  expect(loadCatalogPage).toHaveBeenCalledTimes(2);
});

test('unmount aborts a pending page and prevents a late response from appending stale cards', async () => {
  const waiting = Promise.withResolvers<ReturnType<typeof page>>();
  vi.mocked(loadCatalogPage).mockReturnValue(waiting.promise);
  const view = renderRuntime(results());
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(loadCatalogPage).toHaveBeenCalledOnce());
  const signal = vi.mocked(loadCatalogPage).mock.calls[0]?.[2];
  view.unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    waiting.resolve(page(2));
    await waiting.promise;
  });
  expect(screen.queryByRole('heading', { name: 'Model 2' })).not.toBeInTheDocument();
});

test('leaving while pagination code initializes prevents a late network request', async () => {
  const view = renderRuntime(results());
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  expect(screen.getByRole('status', { name: 'Loading…' })).toBeVisible();
  view.unmount();
  await act(() => vi.dynamicImportSettled());
  expect(loadCatalogPage).not.toHaveBeenCalled();
});

test('duplicate page contents cannot trigger an endless automatic request loop', async () => {
  vi.mocked(loadCatalogPage).mockResolvedValue({ ...page(2), docs: [model(1)] });
  renderRuntime(results());
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible());
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(intersections).toHaveLength(0);
});

test('switching views preserves appended pages and uses each page Core pricing', async () => {
  const next = page(2);
  vi.mocked(loadCatalogPage).mockResolvedValue({
    ...next,
    previews: {},
    pricing: {
      status: 'available',
      models: [
        modelPricingFixture({
          modelId: model(2).modelId,
          modelName: 'core/media',
          available: true,
          priceVersion: 1,
          rows: [
            {
              category: 'image',
              discount: null,
              durationPrices: [],
              resolution: null,
              durations: [],
              generateAudio: null,
              discounted: false,
              code: 'image',
              unit: 'image',
              priceMicro: '8000',
            },
          ],
        }),
      ],
    },
  });
  const view = renderRuntime(results());
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
  view.rerender(results('table'));
  expect(screen.getAllByRole('rowheader')).toHaveLength(2);
  expect(screen.getByText('0.8', { exact: true })).toBeVisible();
  view.rerender(results());
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(loadCatalogPage).toHaveBeenCalledTimes(1);
});

test('table requires the first click and automatically appends when the bottom approaches', async () => {
  vi.mocked(loadCatalogPage).mockResolvedValueOnce(page(2)).mockResolvedValueOnce(page(3));
  renderRuntime(results('table'));
  expect(intersections).toHaveLength(0);
  expect(loadCatalogPage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(screen.getAllByRole('rowheader')).toHaveLength(2));
  expect(intersections).toHaveLength(1);
  act(() => intersections[0](false));
  expect(loadCatalogPage).toHaveBeenCalledTimes(1);
  act(() => intersections[0]());
  await waitFor(() => expect(screen.getAllByRole('rowheader')).toHaveLength(3));
  expect(screen.getByText('No more models')).toBeVisible();
  expect(loadCatalogPage).toHaveBeenCalledTimes(2);
});

test('one page pricing outage preserves successful prices and later pages can show prices again', async () => {
  const value = page(2);
  vi.mocked(loadCatalogPage).mockResolvedValueOnce({
    ...value,
    previews: {},
    pricing: { status: 'unavailable' },
  });
  const first = {
    ...page(1),
    previews: {},
    pricing: {
      status: 'available',
      models: [
        modelPricingFixture({
          modelId: 'model-1',
          modelName: 'core/1',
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
          ],
        }),
      ],
    },
  } as const;
  vi.mocked(loadCatalogPage).mockResolvedValueOnce({
    ...page(3),
    previews: {},
    pricing: {
      status: 'available',
      models: [
        modelPricingFixture({
          modelId: 'model-3',
          modelName: 'core/3',
          available: true,
          priceVersion: 1,
          rows: [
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
  });
  renderRuntime(
    <PublicQueryProvider>
      <PublishedModelResults
        publication={page(1)}
        pricing={first.pricing}
        locale="en"
        query={{}}
        hash=""
        previews={{}}
        view="table"
        enabled
      />
    </PublicQueryProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(screen.getAllByRole('rowheader')).toHaveLength(2));
  expect(screen.getByText('15', { exact: true })).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent(runtimeMessages.auth.errors.network);
  const failed = within(screen.getByRole('row', { name: /Model 2/ }));
  expect(failed.getAllByRole('cell')[0]).toHaveTextContent(/^—$/);
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(screen.getAllByRole('rowheader')).toHaveLength(3));
  expect(screen.getByText('15', { exact: true })).toBeVisible();
  expect(screen.getByText('60', { exact: true })).toBeVisible();
});

test.each(['list', 'table'] as const)(
  'partial pricing uses a dash for the failed model in %s view',
  (view) => {
    const publication = publishedViewPageFixture([model(1), model(2), model(3)]);
    renderRuntime(
      <PublicQueryProvider>
        <PublishedModelResults
          publication={publication}
          pricing={{ status: 'available', models: [], unavailableModelIds: ['model-2'] }}
          locale="en"
          query={{}}
          hash=""
          previews={{}}
          view={view}
          enabled
        />
      </PublicQueryProvider>,
    );

    const rows = screen.getAllByRole(view === 'list' ? 'listitem' : 'row');
    const confirmed = rows.find((row) => row.textContent?.includes('Model 1'));
    const failed = rows.find((row) => row.textContent?.includes('Model 2'));
    if (!confirmed || !failed) throw new Error('Missing catalog models');
    expect(within(confirmed).getByText('No public quote')).toBeVisible();
    if (view === 'table') expect(within(failed).getAllByRole('cell')[0]).toHaveTextContent(/^—$/);
    else expect(within(failed).getByText('—', { exact: true })).toBeVisible();
  },
);

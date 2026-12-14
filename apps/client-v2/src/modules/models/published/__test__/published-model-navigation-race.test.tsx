import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  StrictMode,
  Suspense,
  createRef,
  startTransition,
  use,
  useEffect,
  useImperativeHandle,
  useState,
  type AnchorHTMLAttributes,
} from 'react';
import { PublishedModelList } from '../published-model-list';
import type { PublishedModelsQuery } from '../../published-model-contract';
import { publishedCardFixture, publishedViewPageFixture } from '../../testing/published-model';
import { parseModelCard } from '../../service/cms/parse-model-card.server';
import { renderRuntime, runtimeFacets } from './runtime-test-fixture';

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('../../../../lib/navigation', () => ({
  useRouter: () => navigation,
  Link: ({
    locale,
    href,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { locale: string; href: string }) => (
    <a {...props} href={`/${locale}${href}`} />
  ),
}));
const model = () => parseModelCard(publishedCardFixture());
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
  navigation.push.mockReset();
  navigation.replace.mockReset();
  window.history.replaceState({}, '', '/en/models');
});

async function interact(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
  });
}

function delayedPublication(query: PublishedModelsQuery) {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const control = createRef<(query: PublishedModelsQuery) => void>();
  function Pending({ revision }: { revision: number }) {
    if (revision > 0) use(waiting);
    return null;
  }
  function Server() {
    const [revision, setRevision] = useState(0);
    const [current, setCurrent] = useState(query);
    useEffect(() => {
      const beginNavigation = () => startTransition(() => setRevision((value) => value + 1));
      navigation.push.mockImplementation(beginNavigation);
      navigation.replace.mockImplementation(beginNavigation);
      return () => {
        navigation.push.mockReset();
        navigation.replace.mockReset();
      };
    }, []);
    useImperativeHandle(
      control,
      () => (next) => {
        setCurrent(next);
        release();
      },
      [],
    );
    return (
      <Suspense fallback={<p>Waiting for server publication</p>}>
        <PublishedModelList
          {...props()}
          publication={publishedViewPageFixture([model()], { page: 4, limit: 1, totalDocs: 6 })}
          query={current}
        />
        <Pending revision={revision} />
      </Suspense>
    );
  }
  renderRuntime(
    <StrictMode>
      <Server />
    </StrictMode>,
  );
  return {
    async commit(next: PublishedModelsQuery, href = '/en/models') {
      await interact(() => {
        window.history.replaceState({}, '', href);
        window.dispatchEvent(new PopStateEvent('popstate'));
        if (!control.current) throw new Error('Missing test route controller');
        control.current(next);
      });
    },
  };
}

test('rapid type changes keep categories stable while the new results load', async () => {
  const route = delayedPublication({ page: 4, limit: 1, search: 'Orion', task: 'coding' });
  await interact(() => fireEvent.click(screen.getByRole('button', { name: 'Image' })));
  expect(screen.queryByRole('heading', { name: 'Local Demo Orion' })).not.toBeInTheDocument();
  expect(document.querySelector('[data-slot=skeleton]')).not.toBeNull();
  expect(screen.getByRole('button', { name: 'All' })).toHaveTextContent(/^All$/);
  expect(screen.getByRole('button', { name: 'Text' })).toHaveTextContent(/^Text$/);
  expect(screen.getByRole('button', { name: 'Image' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  await interact(() => fireEvent.click(screen.getByRole('button', { name: 'Video' })));
  const destination = new URL(String(navigation.push.mock.lastCall?.[0]), 'https://oneaster.test');
  expect(Object.fromEntries(destination.searchParams)).toEqual({
    search: 'Orion',
    category: 'video',
    limit: '1',
    page: '1',
    task: 'coding',
  });
  await route.commit({ search: 'Orion', category: 'video', limit: 1, page: 1, task: 'coding' });
  expect(screen.getByRole('button', { name: 'Video' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'Text' })).toHaveTextContent(/^Text$/);
  expect(document.querySelector('[data-slot=skeleton]')).toBeNull();
});

test('browser history restores type and submitted search instead of pending selection', async () => {
  const route = delayedPublication({ category: 'image', search: 'initial' });
  await interact(() => fireEvent.click(screen.getByRole('button', { name: 'Audio' })));
  await route.commit({ category: 'text', search: 'back' }, '/en/models?category=text&search=back');
  expect(screen.getByRole('button', { name: 'Text' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('searchbox')).toHaveValue('back');
  expect(screen.getByRole('heading', { name: 'Local Demo Orion' })).toBeVisible();
});

afterEach(() => vi.unstubAllGlobals());

test('a new SSR snapshot replaces cached appended models even when the browser clock is ahead', async () => {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + 10000);
  const first = model();
  const next = {
    ...first,
    id: '00000000-0000-4000-8000-000000000002',
    modelId: 'second',
    name: 'Appended model',
    slug: 'second',
  };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      ...publishedViewPageFixture([next], { page: 2, limit: 1, totalDocs: 2 }),
      pricing: props().pricing,
      previews: {},
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  const initial = {
    ...props(),
    dataUpdatedAt: now,
    publication: publishedViewPageFixture([first], { limit: 1, totalDocs: 2 }),
  };
  const rendered = renderRuntime(<PublishedModelList {...initial} />);
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() =>
    expect(screen.getByRole('heading', { name: 'Appended model' })).toBeVisible(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Table' }));
  const focused = screen.getByRole('link', { name: 'Local Demo Orion' });
  focused.focus();
  expect(focused).toHaveFocus();
  const updated = {
    ...initial,
    dataUpdatedAt: now + 1,
    publication: publishedViewPageFixture([{ ...first, name: 'Latest server publication' }], {
      limit: 1,
    }),
  };
  rendered.rerender(<PublishedModelList {...updated} />);
  expect(screen.getByRole('rowheader', { name: /Latest server publication/ })).toBeVisible();
  expect(screen.queryByText('Appended model')).toBeNull();
  expect(screen.getByRole('link', { name: 'Latest server publication' })).toBe(focused);
  expect(focused).toHaveFocus();
  expect(screen.getByRole('button', { name: 'Table' })).toHaveAttribute('aria-pressed', 'true');
  expect(fetcher).toHaveBeenCalledOnce();
});

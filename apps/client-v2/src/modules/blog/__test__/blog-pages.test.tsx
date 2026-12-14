import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import { BlogListPage } from '..';
import type { PublishedBlogCatalog } from '../blog-contract';
import {
  BLOG_TAG_GUIDES_ID,
  BLOG_TAG_RELEASES_ID,
  createBlogCatalog,
  createBlogSummary,
} from '../testing';

const routerPush = vi.fn();

vi.mock('../../../lib/navigation', async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({
    push: routerPush,
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
  }),
}));

beforeEach(() => {
  routerPush.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BlogListPage publication updates', () => {
  it.each(['New label', '新标签'])(
    'updates card tags to %s even when article versions stay the same',
    (title) => {
      const post = createBlogSummary(1);
      function view(entry: typeof post) {
        return (
          <TestLocaleProvider>
            <BlogListPage
              locale="en"
              query={{ page: 1, pageSize: 12 }}
              catalog={createBlogCatalog([entry])}
            />
          </TestLocaleProvider>
        );
      }
      const { rerender } = render(view(post));
      const article = screen.getByRole('article');
      expect(article).toHaveTextContent('Guides');
      rerender(view({ ...post, tags: [{ id: BLOG_TAG_GUIDES_ID, title }] }));
      expect(article).toHaveTextContent(title);
      expect(article).not.toHaveTextContent('Guides');
    },
  );

  it.each(['filter', 'language', 'page'] as const)(
    'discards an outstanding page after the server changes the %s',
    async (transition) => {
      const response = Promise.withResolvers<Response>();
      const json = Promise.withResolvers<PublishedBlogCatalog>();
      const readPage = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(response.promise);
      const user = userEvent.setup();
      const query = { page: 1, pageSize: 1 };
      const first = createBlogCatalog([createBlogSummary(1)], { pageSize: 1, total: 2 });
      const nextQuery = {
        ...query,
        ...(transition === 'filter' ? { tag: BLOG_TAG_RELEASES_ID } : {}),
        ...(transition === 'page' ? { page: 2 } : {}),
      };
      function view(locale: string, props: typeof query, catalog: PublishedBlogCatalog) {
        return (
          <TestLocaleProvider>
            <BlogListPage locale={locale} query={props} catalog={catalog} />
          </TestLocaleProvider>
        );
      }
      const { rerender } = render(view('en', query, first));
      await user.click(screen.getByRole('button', { name: 'Load more' }));
      expect(readPage).toHaveBeenCalledOnce();
      const signal = readPage.mock.calls[0]?.[1]?.signal;
      const replacement = createBlogCatalog([createBlogSummary(3)], {
        page: nextQuery.page,
        pageSize: 1,
        total: nextQuery.page,
      });
      rerender(view(transition === 'language' ? 'zh' : 'en', nextQuery, replacement));

      const stale = Response.json({});
      vi.spyOn(stale, 'json').mockReturnValue(json.promise);
      await act(async () => {
        response.resolve(stale);
        json.resolve(createBlogCatalog([createBlogSummary(2)], { page: 2, pageSize: 1, total: 2 }));
        await json.promise;
      });
      expect(screen.getByRole('link', { name: 'Editorial Post 3' })).toBeVisible();
      expect(screen.queryByRole('link', { name: 'Editorial Post 2' })).not.toBeInTheDocument();
      expect(signal?.aborted).toBe(true);
    },
  );

  it.each([1, 2])(
    'renders the featured lead card on page 1 when %i articles are in the initial result and omits it while searching',
    async (pageSize) => {
      const seed = Array.from({ length: pageSize }, (_, index) => createBlogSummary(index + 1));
      const more = Array.from({ length: pageSize }, (_, index) => createBlogSummary(index + 3));
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        Response.json(createBlogCatalog(more, { page: 2, pageSize, total: pageSize * 3 })),
      );
      const { container, rerender } = render(
        <TestLocaleProvider>
          <BlogListPage
            locale="en"
            query={{ page: 1, pageSize }}
            catalog={createBlogCatalog(seed, { pageSize, total: pageSize * 3 })}
          />
        </TestLocaleProvider>,
      );
      expect(container.querySelector('[data-featured-lead="true"]')).not.toBeNull();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Load more' }));
      await screen.findByRole('link', { name: 'Editorial Post 3' });
      expect(container.querySelectorAll('[data-featured-lead="true"]')).toHaveLength(1);

      rerender(
        <TestLocaleProvider>
          <BlogListPage
            locale="en"
            query={{ page: 1, pageSize, q: 'editorial' }}
            catalog={createBlogCatalog(seed, { pageSize, total: pageSize })}
          />
        </TestLocaleProvider>,
      );
      expect(container.querySelector('[data-featured-lead="true"]')).toBeNull();
    },
  );
});

describe('BlogListPage', () => {
  it('renders featured first row on page 1 without search, omits Sponsored badges, filters by tag, and loads more via BFF', async () => {
    const user = userEvent.setup();
    const posts = [
      createBlogSummary(1, { title: 'First Article' }),
      createBlogSummary(2, { title: 'Featured Center Article' }),
      createBlogSummary(3, { title: 'Third Article' }),
      createBlogSummary(4, { title: 'Fourth Grid Article' }),
    ];
    const catalog = createBlogCatalog(posts, { total: 5, pageSize: 4, totalPages: 2 });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json(
        createBlogCatalog([createBlogSummary(5, { title: 'Loaded Page Two Article' })], {
          page: 2,
          pageSize: 4,
          total: 5,
          totalPages: 2,
        }),
      ),
    );

    const { container } = render(
      <TestLocaleProvider>
        <BlogListPage locale="en" query={{ page: 1, pageSize: 4 }} catalog={catalog} />
      </TestLocaleProvider>,
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'Blog & Product Notes' }),
    ).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/sponsored/i);
    expect(container.querySelector('[data-featured-lead="true"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Releases' }));
    expect(routerPush).toHaveBeenCalledWith(`/blog?tag=${BLOG_TAG_RELEASES_ID}&pageSize=4`);

    fireEvent.keyDown(window, { key: '/' });
    const searchInput = screen.getByRole('searchbox', { name: 'Search articles' });
    expect(document.activeElement).toBe(searchInput);
    await user.type(searchInput, 'routing{enter}');
    expect(routerPush).toHaveBeenLastCalledWith('/blog?q=routing&pageSize=4');

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Loaded Page Two Article' })).toBeInTheDocument(),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/content-blog?locale=en&page=2&pageSize=4',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('shows filtered empty state with reset action and explicit unavailable state when catalog is null', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <TestLocaleProvider>
        <BlogListPage
          locale="en"
          query={{ page: 1, pageSize: 12, tag: BLOG_TAG_GUIDES_ID, q: 'missing' }}
          catalog={createBlogCatalog([])}
        />
      </TestLocaleProvider>,
    );

    expect(
      screen.getByRole('heading', { level: 2, name: 'No matching articles' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(routerPush).toHaveBeenCalledWith('/blog');

    rerender(
      <TestLocaleProvider>
        <BlogListPage locale="en" query={{ page: 1, pageSize: 12 }} catalog={null} />
      </TestLocaleProvider>,
    );
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });
});

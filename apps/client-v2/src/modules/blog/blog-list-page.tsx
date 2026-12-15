'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import { Link, useRouter } from '../../lib/navigation';
import { fetchPageApi } from '../../lib/page-language';
import { isRecord } from '../../lib/validation';
import { Button } from '../../components/ui/button';
import { Spinner } from '../../components/ui/spinner';
import { ContentEmpty } from '../../components/content/content-empty';
import type {
  PublishedBlogCatalog,
  PublishedBlogPostSummary,
  PublishedBlogQuery,
} from './blog-contract';
import { BlogCard } from './blog-card';
import { BlogChangelogStrip } from './blog-changelog-strip';
import { BlogClosingCta } from './blog-closing-cta';
import { BlogFilterBar } from './blog-filter-bar';
import { BlogProvider } from './blog-provider';
import { publishedBlogHref } from './blog-query';

export interface BlogListPageProps {
  locale: string;
  query: PublishedBlogQuery;
  catalog: PublishedBlogCatalog | null;
}

interface PaginationState {
  seedKey: string;
  posts: PublishedBlogPostSummary[];
  loadedPage: number;
  totalPages: number;
  loading: boolean;
  error: boolean;
}

function createSeedKey(
  locale: string,
  query: PublishedBlogQuery,
  catalog: PublishedBlogCatalog | null,
) {
  return JSON.stringify([
    locale,
    query.tag ?? '',
    query.q ?? '',
    query.page,
    query.pageSize,
    catalog,
  ]);
}

function initialPaginationState(
  seedKey: string,
  query: PublishedBlogQuery,
  catalog: PublishedBlogCatalog | null,
): PaginationState {
  return {
    seedKey,
    posts: catalog?.posts ?? [],
    loadedPage: catalog?.pagination.page ?? query.page,
    totalPages: catalog?.pagination.totalPages ?? 0,
    loading: false,
    error: false,
  };
}

function mergePosts(
  existing: readonly PublishedBlogPostSummary[],
  incoming: readonly PublishedBlogPostSummary[],
) {
  const seen = new Set(existing.map((post) => post.id));
  const merged = [...existing];
  for (const post of incoming) {
    if (seen.has(post.id)) continue;
    seen.add(post.id);
    merged.push(post);
  }
  return merged;
}

function isCatalogResponse(value: unknown): value is PublishedBlogCatalog {
  if (!isRecord(value) || !Array.isArray(value.posts) || !isRecord(value.pagination)) return false;
  return (
    typeof value.pagination.page === 'number' && typeof value.pagination.totalPages === 'number'
  );
}

function BlogPostsGrid({
  posts,
  useFeatured,
  hasFilters,
  formattingLocale,
  onResetFilters,
}: {
  posts: readonly PublishedBlogPostSummary[];
  useFeatured: boolean;
  hasFilters: boolean;
  formattingLocale: string;
  onResetFilters: () => void;
}) {
  const t = useTranslations('blogPage');
  if (posts.length === 0) {
    return (
      <div className="rounded-[24px] bg-card px-6 py-16 text-center ambient-card">
        <h2 className="font-heading text-xl font-bold text-foreground">
          {hasFilters ? t('filteredEmptyTitle') : t('emptyTitle')}
        </h2>
        <p className="mx-auto mt-2.5 max-w-md text-sm text-on-surface-variant">
          {hasFilters ? t('filteredEmptyDescription') : t('emptyDescription')}
        </p>
        {hasFilters && (
          <Button variant="secondary" className="mt-6" onClick={onResetFilters}>
            {t('resetFilters')}
          </Button>
        )}
      </div>
    );
  }
  const leadPost = useFeatured ? posts[0] : undefined;
  const gridPosts = useFeatured ? posts.slice(1) : posts;
  return (
    <div className="space-y-14">
      {leadPost && (
        <BlogCard post={leadPost} formattingLocale={formattingLocale} variant="featured" />
      )}
      {gridPosts.length > 0 && (
        <div className="grid grid-cols-1 gap-7 md:grid-cols-2 lg:grid-cols-3">
          {gridPosts.map((post) => (
            <BlogCard
              key={post.id}
              post={post}
              formattingLocale={formattingLocale}
              heading={leadPost ? 'h3' : 'h2'}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function BlogListPage(props: BlogListPageProps) {
  return (
    <BlogProvider>
      <BlogListContent {...props} />
    </BlogProvider>
  );
}

function useBlogPagination({ locale, query, catalog }: BlogListPageProps) {
  const seedKey = useMemo(() => createSeedKey(locale, query, catalog), [locale, query, catalog]);
  const [state, setState] = useState<PaginationState>(() =>
    initialPaginationState(seedKey, query, catalog),
  );
  const activeRequest = useRef<{ seedKey: string; controller: AbortController } | null>(null);

  if (state.seedKey !== seedKey) {
    setState(initialPaginationState(seedKey, query, catalog));
  }

  useEffect(
    () => () => {
      if (activeRequest.current?.seedKey === seedKey) {
        activeRequest.current.controller.abort();
        activeRequest.current = null;
      }
    },
    [seedKey],
  );

  async function loadMore() {
    if (activeRequest.current || state.loadedPage >= state.totalPages) return;
    const controller = new AbortController();
    activeRequest.current = { seedKey, controller };
    const nextPage = state.loadedPage + 1;
    setState((current) => ({ ...current, loading: true, error: false }));
    try {
      const params = new URLSearchParams({
        locale,
        page: String(nextPage),
        pageSize: String(query.pageSize),
      });
      if (query.tag) params.set('tag', query.tag);
      if (query.q) params.set('q', query.q);
      const response = await fetchPageApi(`/api/content-blog?${params.toString()}`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('blog_catalog_unavailable');
      const payload: unknown = await response.json();
      if (
        !isCatalogResponse(payload) ||
        payload.pagination.page !== nextPage ||
        payload.pagination.pageSize !== query.pageSize
      )
        throw new Error('blog_catalog_invalid');
      if (controller.signal.aborted) return;
      setState((current) =>
        current.seedKey === seedKey
          ? {
              ...current,
              posts: mergePosts(current.posts, payload.posts),
              loadedPage: payload.pagination.page,
              totalPages: payload.pagination.totalPages,
              loading: false,
              error: false,
            }
          : current,
      );
    } catch {
      if (controller.signal.aborted) return;
      setState((current) =>
        current.seedKey === seedKey ? { ...current, loading: false, error: true } : current,
      );
    } finally {
      if (activeRequest.current?.controller === controller) activeRequest.current = null;
    }
  }

  return { state, loadMore };
}

function BlogListContent(props: BlogListPageProps) {
  const { query, catalog } = props;
  const t = useTranslations('blogPage');
  const formattingLocale = useFormattingLocale();
  const router = useRouter();
  const { state, loadMore } = useBlogPagination(props);

  function navigateQuery(next: { tag?: string; q?: string }) {
    router.push(publishedBlogHref({ tag: next.tag, q: next.q, pageSize: query.pageSize }));
  }

  const hasFilters = Boolean(query.tag ?? query.q);
  const useFeatured = !query.q && query.page === 1 && (catalog?.posts.length ?? 0) >= 1;
  const hasMore = state.loadedPage < state.totalPages;
  const nextPageHref = publishedBlogHref({
    tag: query.tag,
    q: query.q,
    page: state.loadedPage + 1,
    pageSize: query.pageSize,
  });

  return (
    <main id="main" className="min-h-[75vh] bg-surface">
      <div className="mx-auto max-w-7xl px-6 pt-28 pb-20 sm:px-8">
        <header className="mb-10 flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
          <div className="max-w-2xl">
            <h1
              id="blog-page-title"
              className="font-heading text-4xl leading-[1.08] font-extrabold tracking-tight text-foreground sm:text-5xl"
            >
              {t('listTitle')}
            </h1>
            <p className="mt-3 text-base leading-relaxed text-on-surface-variant sm:text-lg">
              {t('description')}
            </p>
          </div>
          {catalog !== null && (
            <BlogFilterBar
              tags={catalog.facets.tags}
              selectedTag={query.tag}
              query={query.q ?? ''}
              onSelectTag={(tag) => navigateQuery({ tag, q: query.q })}
              onSubmitQuery={(q) => navigateQuery({ tag: query.tag, q })}
            />
          )}
        </header>

        {catalog === null ? (
          <ContentEmpty />
        ) : (
          <>
            <BlogPostsGrid
              posts={state.posts}
              useFeatured={useFeatured}
              hasFilters={hasFilters}
              formattingLocale={formattingLocale}
              onResetFilters={() => navigateQuery({ tag: undefined, q: undefined })}
            />

            {hasMore && (
              <div className="mt-12 flex flex-col items-center gap-3">
                {state.error && (
                  <p role="alert" className="text-sm text-destructive">
                    {t('loadMoreError')}
                  </p>
                )}
                <Button
                  variant="secondary"
                  size="lg"
                  disabled={state.loading}
                  onClick={() => void loadMore()}
                >
                  {state.loading ? (
                    <>
                      <Spinner className="size-4" />
                      <span>{t('loadingMore')}</span>
                    </>
                  ) : (
                    t('loadMore')
                  )}
                </Button>
                <Link rel="next" href={nextPageHref} prefetch={false} className="sr-only">
                  {t('nextPage')}
                </Link>
              </div>
            )}

            <BlogChangelogStrip posts={state.posts} locale={props.locale} />
          </>
        )}
      </div>

      <BlogClosingCta variant="list" />
    </main>
  );
}

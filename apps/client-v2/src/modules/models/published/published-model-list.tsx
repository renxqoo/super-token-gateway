'use client';

import { PublicQueryProvider } from '../../../lib/query';
import { useRef, useState, useSyncExternalStore, useTransition } from 'react';
import type { PublicModelPricing } from '../public-model-pricing-contract';
import type { CatalogModelPreviews } from '../catalog/catalog-model-preview';
import { Link, useRouter } from '../../../lib/navigation';
import { PublishedLink } from '../../site';
import { useFormattingLocale, useTranslations } from '../../../lib/i18n';
import { OverlayContainer } from '../../../components/ui/overlay-container';
import { ClosingCta } from '../../../components/ui/closing-cta';
import { useCatalogShortcut } from '../catalog/use-catalog-shortcut';
import type {
  PublishedContentPage,
  PublishedModelCard as Model,
  PublishedModelFacets,
  PublishedModelsQuery,
} from '../published-model-contract';
import { PublishedModelResults } from './published-model-results';
import { publishedCatalogHref } from './published-catalog-navigation';
import { CatalogLoading } from '../catalog/catalog-loading';
import { ContentEmpty } from '../../../components/content/content-empty';
import { CatalogPrimaryBar, CatalogSecondaryFilters } from './published-model-list-filters';

export interface PublishedModelListProps {
  locale: string;
  dataUpdatedAt?: number;
  publication: PublishedContentPage<Model> | null;
  query: PublishedModelsQuery;
  facets: PublishedModelFacets | null;
  pricing: PublicModelPricing;
  previews: CatalogModelPreviews;
  structuredData?: string | null;
}

function subscribeLocation(callback: () => void) {
  window.addEventListener('popstate', callback);
  window.addEventListener('hashchange', callback);
  return () => {
    window.removeEventListener('popstate', callback);
    window.removeEventListener('hashchange', callback);
  };
}

function maxCatalogDiscount(pricing: PublicModelPricing): number | null {
  if (pricing.status !== 'available') return null;
  let best = 0;
  for (const model of pricing.models) {
    const discount = model.directoryPrice?.discount;
    if (typeof discount === 'number' && discount > best) best = discount;
  }
  return best > 0 ? Math.round(best * 1000) / 10 : null;
}

function CatalogHeroHeader({
  totalDocs,
  maxDiscount,
}: {
  totalDocs?: number;
  maxDiscount: number | null;
}) {
  const t = useTranslations('catalog');
  const ux = useTranslations('modelUX');
  const locale = useFormattingLocale();
  return (
    <header className="mb-8 flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
      <div className="max-w-2xl">
        <p className="font-mono-tabular mb-2 text-xs font-semibold tracking-widest text-brand-secondary uppercase dark:text-secondary-fixed-dim">
          {t('directory.eyebrow')}
        </p>
        <h1 className="font-heading text-4xl leading-tight font-extrabold tracking-[-0.03em] text-on-surface sm:text-[40px] dark:text-foreground">
          {t('title')}
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-on-surface-variant sm:text-base">
          {t('intro')}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        {totalDocs !== undefined && (
          <span className="font-mono-tabular rounded-full bg-surface-lowest/90 px-4 py-2 text-xs font-semibold text-on-surface dark:bg-card dark:text-foreground">
            {t('models')} · {new Intl.NumberFormat(locale).format(totalDocs)}
          </span>
        )}
        <span className="rounded-full bg-surface-lowest/90 px-4 py-2 text-xs font-semibold text-on-surface shadow-[0_6px_24px_rgba(15,23,42,0.06)] dark:bg-card dark:text-foreground">
          {ux('pay')}
        </span>
        <span className="font-mono-tabular inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-700 shadow-[0_6px_24px_rgba(15,23,42,0.06)] dark:bg-emerald-500/20 dark:text-emerald-300">
          <span className="size-2 rounded-full bg-emerald-500" aria-hidden="true" />
          <span>
            {maxDiscount
              ? ux('discount', {
                  value: new Intl.NumberFormat(locale, {
                    style: 'percent',
                    maximumFractionDigits: 1,
                  }).format(maxDiscount / 100),
                })
              : ux('transparent')}
          </span>
        </span>
      </div>
    </header>
  );
}

function CatalogResultsPanel({
  changing,
  view,
  publication,
  dataUpdatedAt,
  locale,
  source,
  query,
  currentQuery,
  hash,
  pricing,
  previews,
  ready,
}: {
  changing: boolean;
  view: 'list' | 'table';
  publication: PublishedModelListProps['publication'];
  dataUpdatedAt?: number;
  locale: string;
  source: string;
  query: PublishedModelsQuery;
  currentQuery: PublishedModelsQuery;
  hash: string;
  pricing: PublishedModelListProps['pricing'];
  previews: PublishedModelListProps['previews'];
  ready: boolean;
}) {
  if (changing) return <CatalogLoading view={view} />;
  if (!publication) return <ContentEmpty />;
  const key = `${locale}:${source}:${publication.docs.map((model) => `${model.id}:${model.revision}`).join(',')}`;
  return (
    <PublicQueryProvider>
      <PublishedModelResults
        key={key}
        publication={publication}
        dataUpdatedAt={dataUpdatedAt}
        locale={locale}
        query={query}
        hash={hash}
        pricing={pricing}
        previews={previews}
        view={view}
        enabled={ready && publishedCatalogHref(currentQuery) === publishedCatalogHref(query)}
      />
    </PublicQueryProvider>
  );
}

function buildCatalogCategories(
  allLabel: string,
  totalDocs: number | undefined,
  facets: PublishedModelListProps['facets'],
) {
  const visible =
    facets?.categories.filter(
      (facet) => facet.showInFilters === true && facet.value !== 'embedding',
    ) ?? [];
  const combinedCount = visible.reduce((sum, facet) => sum + facet.count, 0);
  const allCount = combinedCount > 0 ? combinedCount : totalDocs;
  return [{ value: undefined, label: allLabel, count: allCount }, ...visible];
}

function hasActiveFilters(query: PublishedModelsQuery) {
  return Object.entries(query).some(
    ([key, value]) => key !== 'page' && key !== 'limit' && value !== undefined,
  );
}

function useCatalogSearchInput(querySearch: string | undefined) {
  const normalized = querySearch ?? '';
  const [searchValue, setSearchValue] = useState(normalized);
  const [syncedQuerySearch, setSyncedQuerySearch] = useState(normalized);
  if (syncedQuerySearch !== normalized) {
    setSyncedQuerySearch(normalized);
    setSearchValue(normalized);
  }
  return [searchValue, setSearchValue] as const;
}

export function PublishedModelList({
  locale,
  dataUpdatedAt,
  publication,
  query,
  facets,
  pricing,
  previews,
  structuredData,
}: PublishedModelListProps) {
  const t = useTranslations('catalog');
  const overlay = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<'list' | 'table'>('list');
  const [searchValue, setSearchValue] = useCatalogSearchInput(query.search);
  const router = useRouter();
  const [navigating, startNavigation] = useTransition();
  const locationHash = useSyncExternalStore(
    subscribeLocation,
    () => window.location.hash,
    () => null,
  );
  const ready = locationHash !== null;
  const hash = locationHash ?? '';
  const source = publishedCatalogHref(query, hash);
  const [pending, setPending] = useState({ source, query, hash });
  const target = pending.source === source ? pending : { source, query, hash };
  if (pending.source !== source) setPending(target);
  const currentQuery = target.query;
  const searchRef = useRef<HTMLInputElement>(null);

  function navigate(next: PublishedModelsQuery, fragment: string) {
    setPending({ source, query: next, hash: fragment });
    startNavigation(() => router.push(publishedCatalogHref(next, fragment)));
  }

  useCatalogShortcut(searchRef, false);

  function change(patch: Partial<PublishedModelsQuery>) {
    navigate({ ...currentQuery, ...patch, page: 1 }, target.hash);
  }

  const changing =
    ready && (navigating || publishedCatalogHref(currentQuery) !== publishedCatalogHref(query));
  const categories = buildCatalogCategories(
    t('publishedFilters.all'),
    publication?.totalDocs,
    facets,
  );
  const catalogTotalCount = publication?.totalDocs;
  const hasFilters = hasActiveFilters(currentQuery);
  const maxDiscount = maxCatalogDiscount(pricing);

  return (
    <main
      id="main"
      className="model-catalog-page relative min-h-[75vh] overflow-x-clip bg-surface px-6 pt-24 pb-12 sm:pt-[104px]"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[360px] overflow-hidden"
      >
        <div className="absolute -top-24 start-1/4 h-[320px] w-[520px] rounded-full bg-secondary-container/45 blur-[90px] dark:bg-brand-sky/12" />
        <div className="absolute -top-16 end-1/4 h-[280px] w-[460px] rounded-full bg-tertiary-container/20 blur-[90px] dark:bg-brand-amber/10" />
      </div>
      {structuredData && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData }} />
      )}
      <div className="relative z-10 mx-auto max-w-[1240px]">
        <CatalogHeroHeader totalDocs={catalogTotalCount} maxDiscount={maxDiscount} />

        <CatalogPrimaryBar
          ready={ready}
          searchRef={searchRef}
          searchValue={searchValue}
          categories={categories}
          currentQuery={currentQuery}
          view={view}
          onSearchChange={setSearchValue}
          onSearchSubmit={(event) => {
            event.preventDefault();
            change({ search: searchValue.trim() || undefined });
          }}
          onChange={change}
          onViewChange={setView}
        />

        <CatalogSecondaryFilters
          ready={ready}
          developers={facets?.developers ?? []}
          tasks={facets?.tasks ?? []}
          capabilities={facets?.capabilities ?? []}
          currentQuery={currentQuery}
          hasFilters={hasFilters}
          onChange={change}
          onClearAll={() => {
            setSearchValue('');
            navigate({ limit: currentQuery.limit, page: 1 }, target.hash);
          }}
        />

        <div className="min-w-0" ref={overlay}>
          <OverlayContainer value={overlay}>
            <CatalogResultsPanel
              changing={changing}
              view={view}
              publication={publication}
              dataUpdatedAt={dataUpdatedAt}
              locale={locale}
              source={source}
              query={query}
              currentQuery={currentQuery}
              hash={hash}
              pricing={pricing}
              previews={previews}
              ready={ready}
            />
          </OverlayContainer>
        </div>

        <div className="mt-14">
          <ClosingCta
            variant="banner"
            title="Need team workspaces, per-key budget caps, or a specific model?"
            description="Dedicated throughput, granular usage controls, and direct engineering support."
            actions={
              <>
                <PublishedLink
                  link={{
                    kind: 'internal',
                    path: '/console/support',
                    label: 'Open Console Support',
                  }}
                  className="rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-obsidian transition-all hover:opacity-90 active:scale-95"
                >
                  Open Console Support →
                </PublishedLink>
                <Link
                  href="/pricing"
                  className="rounded-full bg-white/10 px-5 py-2.5 text-sm font-semibold text-white transition-all hover:bg-white/20"
                >
                  Full Pricing Table
                </Link>
              </>
            }
          />
        </div>
      </div>
    </main>
  );
}

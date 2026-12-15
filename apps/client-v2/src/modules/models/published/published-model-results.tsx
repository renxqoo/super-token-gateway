import { useRef, type RefObject } from 'react';
import { useTranslations } from '../../../lib/i18n';
import { localizedPath } from '../../../lib/localized-path';
import { Button } from '../../../components/ui/button';
import { Spinner } from '../../../components/ui/spinner';
import { CatalogEmpty } from '../catalog/catalog-empty';
import { useCatalogPages } from '../catalog/use-catalog-pages';
import type { PublicModelPricing } from '../public-model-pricing-contract';
import type { CatalogModelPreviews } from '../catalog/catalog-model-preview';
import { CatalogProductCard } from '../catalog/catalog-product-card';
import { CatalogDirectoryTable } from '../catalog/catalog-directory-table';
import { publishedCatalogHref, publishedModelHref } from './published-catalog-navigation';
import type {
  PublishedContentPage,
  PublishedModelCard as Model,
  PublishedModelsQuery,
} from '../published-model-contract';

function CatalogPagerFooter({
  view,
  sentinel,
  error,
  hasNextPage,
  loading,
  enabled,
  nextPage,
  locale,
  query,
  hash,
  onLoad,
}: {
  view: 'list' | 'table';
  sentinel: RefObject<HTMLDivElement | null>;
  error: boolean;
  hasNextPage: boolean;
  loading: boolean;
  enabled: boolean;
  nextPage: number;
  locale: string;
  query: PublishedModelsQuery;
  hash: string;
  onLoad: () => void;
}) {
  const t = useTranslations('catalog');
  const auth = useTranslations('auth');
  let label = t('loadMore');
  if (loading) label = t('loadingMore');
  else if (error) label = auth('retry');

  return (
    <div
      className={
        view === 'table'
          ? 'flex flex-wrap items-center gap-3'
          : 'mt-10 flex flex-col items-center gap-3'
      }
      ref={sentinel}
    >
      {error && (
        <p role="alert" className="text-sm text-muted-foreground">
          {auth('errors.network')}
        </p>
      )}
      {hasNextPage ? (
        <>
          <Button
            variant="secondary"
            disabled={!enabled || loading}
            onClick={onLoad}
            className={
              view === 'table'
                ? 'h-8 gap-1.5 rounded-full bg-[#0B0E14] px-4 text-[12px] font-semibold text-white transition-colors hover:bg-[#1E293B] dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary-hover'
                : 'h-10 min-w-40 gap-2 rounded-full bg-surface-container px-6 text-xs font-semibold text-on-surface transition-colors hover:bg-surface-high dark:text-foreground'
            }
          >
            {loading && <Spinner aria-label={t('loadingMore')} className="size-3.5" />}
            {label}
          </Button>
          <a
            rel="next"
            href={localizedPath(locale, publishedCatalogHref({ ...query, page: nextPage }, hash))}
            className="sr-only"
          >
            {`${t('loadMore')} (${nextPage})`}
          </a>
        </>
      ) : (
        <p role="status" className="text-[12.5px] text-[#94A3B8] dark:text-text-tertiary">
          {t('noMore')}
        </p>
      )}
    </div>
  );
}

export function PublishedModelResults({
  publication,
  dataUpdatedAt,
  locale,
  query,
  hash,
  pricing,
  previews,
  view,
  enabled,
}: {
  publication: PublishedContentPage<Model>;
  dataUpdatedAt?: number;
  locale: string;
  query: PublishedModelsQuery;
  hash: string;
  pricing: PublicModelPricing;
  previews: CatalogModelPreviews;
  view: 'list' | 'table';
  enabled: boolean;
}) {
  const t = useTranslations('catalog');
  const auth = useTranslations('auth');
  const sentinel = useRef<HTMLDivElement>(null);
  const pager = useCatalogPages({
    initial: publication,
    dataUpdatedAt,
    pricing,
    previews,
    locale,
    query,
    enabled,
    sentinel,
  });
  const prices = new Map(
    pager.pricing.status === 'available'
      ? pager.pricing.models.map((price) => [price.modelId, price])
      : [],
  );
  const unavailableModelIds = new Set(pager.pricingErrors);
  const pagerFooter = pager.docs.length > 0 && (
    <CatalogPagerFooter
      view={view}
      sentinel={sentinel}
      error={pager.error}
      hasNextPage={pager.page.hasNextPage}
      loading={pager.loading}
      enabled={enabled}
      nextPage={pager.page.page + 1}
      locale={locale}
      query={query}
      hash={hash}
      onLoad={() => void pager.load()}
    />
  );

  return (
    <>
      {(pager.pricing.status === 'unavailable' ||
        pager.pricing.incomplete === true ||
        pager.pricingErrors.length > 0) && (
        <p role="status" className="mb-3 text-xs text-muted-foreground">
          {auth('errors.network')}
        </p>
      )}
      {view === 'table' && pager.docs.length > 0 ? (
        <CatalogDirectoryTable
          models={pager.docs}
          prices={prices}
          unavailableModelIds={unavailableModelIds}
          locale={locale}
          query={query}
          hash={hash}
          loading={pager.loading}
          totalCount={pager.page.totalDocs}
          footer={pagerFooter}
        />
      ) : (
        <>
          <ul
            className="grid grid-cols-1 items-stretch gap-6 md:grid-cols-2 lg:grid-cols-3"
            role="list"
            aria-label={t('models')}
            aria-busy={pager.loading}
          >
            {pager.docs.map((model, index) => (
              <CatalogProductCard
                key={model.id}
                locale={locale}
                model={model}
                priority={index === 0}
                preview={
                  pager.previews[model.id] ??
                  (model.cover ? { ...model.cover, mediaType: 'image' } : null)
                }
                price={prices.get(model.modelId)}
                pricingUnavailable={unavailableModelIds.has(model.modelId)}
                href={publishedModelHref(model, query, hash)}
              />
            ))}
            {pager.docs.length === 0 && <CatalogEmpty />}
          </ul>
          {pagerFooter}
        </>
      )}
      {publication.hasNextPage && (
        <noscript>
          <a
            rel="next"
            href={localizedPath(
              locale,
              publishedCatalogHref({ ...query, page: publication.page + 1 }, hash),
            )}
            className="mt-6 inline-flex min-h-11 items-center"
          >
            {t('loadMore')}
          </a>
        </noscript>
      )}
    </>
  );
}

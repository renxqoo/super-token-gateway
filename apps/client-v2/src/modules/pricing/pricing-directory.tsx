'use client';

import { useDeferredValue, useState } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { ArrowUpRight, Search } from 'lucide-react';
import { localizedPath } from '../../lib/localized-path';
import { Button } from '../../components/ui/button';
import { Spinner } from '../../components/ui/spinner';
import { cn } from '../../lib/cn';
import { useLocale, useTranslations } from '../../lib/i18n';
import { useRouter } from '../../lib/navigation';
import type { PricingDirectoryResource } from './pricing-contract';
import { filterPricingEntries, orderPricedFirst, selectTopProviders } from './pricing-filter';
import { findMaxDiscountPercent } from './pricing-estimator-rates';
import { PricingEstimator } from './pricing-estimator';
import { PricingRatesTable } from './pricing-rates-table';
import { usePublishPricingMaxDiscount } from './pricing-provider';

function PricingFilterBar({
  categories,
  developers,
  totalCount,
  category,
  developer,
  search,
  onDeveloperChange,
  onSearchChange,
}: {
  categories: readonly { value: string; label?: string }[];
  developers: readonly string[];
  totalCount: number;
  category: string;
  developer: string;
  search: string;
  onDeveloperChange: (value: string) => void;
  onSearchChange: (value: string) => void;
}) {
  const t = useTranslations('pricingPage');
  const catalog = useTranslations('catalog');
  const allBase = catalog('publishedFilters.all');
  const allCount = totalCount >= 10 ? `${Math.floor(totalCount / 10) * 10}+` : null;

  return (
    <div className="mb-6 flex flex-col justify-between gap-4 xl:flex-row xl:items-center">
      <Tabs.List
        aria-label={t('categories')}
        className="inline-flex shrink-0 flex-wrap items-center gap-1.5 self-start rounded-full bg-surface-lowest p-1.5 shadow-[0_10px_36px_rgba(15,23,42,0.05)] sm:flex-nowrap dark:bg-card dark:shadow-[0_12px_36px_rgba(0,0,0,0.36)]"
      >
        <Tabs.Tab
          value="all"
          className={cn(
            'rounded-full px-4 py-1.5 text-xs font-semibold whitespace-nowrap transition-all',
            category === 'all'
              ? 'bg-primary text-primary-foreground'
              : 'text-on-surface-variant hover:text-foreground',
          )}
        >
          {allBase}
          {allCount ? (
            <>
              {' '}
              <bdi dir="ltr">{allCount}</bdi>
            </>
          ) : null}
        </Tabs.Tab>
        {categories.map(({ value, label }) => (
          <Tabs.Tab
            key={value}
            value={value}
            className={cn(
              'rounded-full px-4 py-1.5 text-xs font-semibold whitespace-nowrap transition-all',
              category === value
                ? 'bg-primary text-primary-foreground'
                : 'text-on-surface-variant hover:text-foreground',
            )}
          >
            {label ?? value}
          </Tabs.Tab>
        ))}
      </Tabs.List>

      <div className="flex flex-wrap items-center gap-2.5 xl:flex-nowrap">
        <div role="search" aria-label={catalog('search')} className="relative shrink-0">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-outline"
          />
          <input
            type="search"
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            maxLength={120}
            aria-label={catalog('search')}
            placeholder={t('searchPlaceholder')}
            className="w-56 rounded-full border-0 bg-surface-lowest py-2 ps-10 pe-4 text-xs font-medium text-foreground shadow-[0_10px_36px_rgba(15,23,42,0.05)] placeholder:text-outline focus:ring-2 focus:ring-brand-secondary focus:outline-none sm:w-64 xl:w-[218px] dark:bg-card [&::-webkit-search-cancel-button]:hidden"
          />
        </div>

        {developers.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 xl:flex-nowrap">
            {developers.map((dev) => {
              const active = developer === dev;
              return (
                <button
                  key={dev}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onDeveloperChange(active ? '' : dev)}
                  className={cn(
                    'rounded-full px-3 py-1.5 text-xs font-medium whitespace-nowrap shadow-[0_10px_36px_rgba(15,23,42,0.05)] transition-all',
                    active
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-surface-lowest text-on-surface-variant hover:text-foreground dark:bg-card',
                  )}
                >
                  {dev}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function PricingDirectory({ resource }: { resource: PricingDirectoryResource }) {
  const [selected, setCategory] = useState('all');
  const [developer, setDeveloper] = useState('');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const t = useTranslations('pricingPage');
  const catalog = useTranslations('catalog');
  const content = useTranslations('cmsModel');
  const router = useRouter();
  const maxDiscount = resource.status === 'ready' ? findMaxDiscountPercent(resource.entries) : null;
  usePublishPricingMaxDiscount(maxDiscount);

  if (resource.status === 'unavailable')
    return (
      <div className="mb-16 flex flex-wrap items-center justify-between gap-4 rounded-[28px] bg-surface-lowest px-6 py-8 shadow-[0_10px_36px_rgba(15,23,42,0.05)] dark:bg-card">
        <p role="status" className="text-sm text-on-surface-variant">
          {t('unavailable')}
        </p>
        <Button variant="outline" onClick={() => router.refresh()}>
          {t('retry')}
        </Button>
      </div>
    );

  const categories = resource.categories.filter((facet) => facet.showInFilters === true);
  const developers = selectTopProviders(resource.entries, 6);
  const category = categories.some(({ value }) => value === selected) ? selected : 'all';
  const filteredEntries = filterPricingEntries(resource.entries, category, deferredSearch).filter(
    (entry) => !developer || entry.developer === developer,
  );
  const entries = orderPricedFirst(filteredEntries);
  const totalCount = resource.entries.length;
  const roundedLabel = totalCount >= 10 ? `${Math.floor(totalCount / 10) * 10}+` : null;

  return (
    <div>
      <PricingEstimator entries={resource.entries} />

      <section id="rate-directory" aria-labelledby="pricing-directory-title" className="py-16">
        <div className="mb-8">
          <h2
            id="pricing-directory-title"
            className="mb-2 font-heading text-3xl font-extrabold tracking-[-0.03em] text-foreground sm:text-4xl"
          >
            {t('directoryTitle')}
          </h2>
          <p className="text-sm text-on-surface-variant sm:text-base">
            {roundedLabel
              ? t('directoryDescription', { count: roundedLabel })
              : t('directoryDescriptionFallback')}
          </p>
        </div>

        <Tabs.Root
          value={category}
          onValueChange={(value) => {
            if (value === 'all' || categories.some((facet) => facet.value === value))
              setCategory(value);
          }}
        >
          <PricingFilterBar
            categories={categories}
            developers={developers}
            totalCount={totalCount}
            category={category}
            developer={developer}
            search={search}
            onDeveloperChange={setDeveloper}
            onSearchChange={setSearch}
          />

          <Tabs.Panel value={category} className="space-y-6 outline-none">
            {resource.pricesUnavailable && (
              <p
                role="status"
                className="rounded-2xl bg-surface-lowest px-5 py-4 text-sm text-on-surface-variant shadow-[0_10px_36px_rgba(15,23,42,0.05)] dark:bg-card"
              >
                {t('pricesUnavailable')}{' '}
                <Button variant="outline" onClick={() => router.refresh()}>
                  {t('retry')}
                </Button>
              </p>
            )}
            {entries.length === 0 ? (
              <div className="rounded-[28px] bg-surface-lowest p-10 text-center shadow-[0_10px_36px_rgba(15,23,42,0.05)] dark:bg-card">
                <p role="status" className="text-sm text-on-surface-variant">
                  {resource.entries.length === 0 ? content('noContent') : catalog('noMatches')}
                </p>
                {(search || category !== 'all' || developer) && (
                  <Button
                    variant="secondary"
                    className="mt-4"
                    onClick={() => {
                      setSearch('');
                      setCategory('all');
                      setDeveloper('');
                    }}
                  >
                    {catalog('clear')}
                  </Button>
                )}
              </div>
            ) : (
              <PricingRatesTable entries={entries} />
            )}
          </Tabs.Panel>
        </Tabs.Root>
      </section>
    </div>
  );
}

export function PricingDirectoryLoading() {
  const t = useTranslations('catalog');
  const pricing = useTranslations('pricingPage');
  const locale = useLocale();
  return (
    <div className="mb-16 rounded-[28px] bg-surface-lowest px-6 py-12 shadow-[0_10px_36px_rgba(15,23,42,0.05)] dark:bg-card">
      <div aria-busy="true" className="[@media(scripting:none)]:hidden">
        <p
          role="status"
          className="flex items-center justify-center gap-3 text-sm text-on-surface-variant"
        >
          <Spinner />
          {t('loadingMore')}
        </p>
        <div aria-hidden="true" className="mt-8 space-y-4">
          {[0, 1, 2, 3].map((key) => (
            <div key={key} className="h-12 rounded-xl bg-surface-low motion-safe:animate-pulse" />
          ))}
        </div>
      </div>
      <noscript>
        <a
          href={localizedPath(locale, '/pricing?pricing=full#model-rates')}
          className="inline-flex min-h-11 items-center gap-2 text-sm underline-offset-4 hover:underline"
        >
          {pricing('browse')}
          <ArrowUpRight aria-hidden="true" className="size-4" />
        </a>
      </noscript>
    </div>
  );
}

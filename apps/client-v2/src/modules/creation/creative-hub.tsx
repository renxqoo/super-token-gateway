'use client';

import { ArrowDown, ArrowRight, Search, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { ContentEmpty } from '../../components/content/content-empty';
import { ClosingCta } from '../../components/ui/closing-cta';
import { cn } from '../../lib/cn';
import { getDocumentationHref } from '../../lib/documentation';
import { useLocale, useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';
import { CreativeHubCard } from './creative-hub-card';
import {
  filterHubWorks,
  hubKinds,
  type CreativeHubData,
  type HubFilters,
} from './creative-hub-data';
import { useCreativeHubLabels } from './creative-hub-labels';

const batchSize = 12;
const allWorks: HubFilters = { kind: 'all', topic: '', search: '' };

export function CreativeHub({ data }: { data: CreativeHubData }) {
  const locale = useLocale();
  const t = useCreativeHubLabels();
  const [filters, setFilters] = useState(allWorks);
  const [limit, setLimit] = useState(batchSize);
  const filtered = filterHubWorks(data.works, filters, locale);
  const topics = new Map(
    data.works.flatMap((work) => work.topics.map(({ key, name }) => [key, name] as const)),
  );
  function changeFilters(next: HubFilters) {
    setFilters(next);
    setLimit(batchSize);
  }
  return (
    <main id="main" className="mx-auto max-w-7xl px-4 pt-28 pb-16 text-foreground sm:px-6">
      <header className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
        <div>
          <h1 className="font-heading text-4xl leading-tight font-extrabold tracking-[-0.04em] sm:text-5xl">
            {t('title')}
          </h1>
          <p className="mt-2.5 max-w-2xl text-[15px] leading-relaxed text-on-surface-variant sm:text-base">
            {t('description')}
          </p>
        </div>
        <Link
          href="/studio"
          className="inline-flex max-w-full shrink-0 items-center gap-2 rounded-full bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground shadow-[0_10px_28px_rgba(11,13,18,0.16)] transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-ring max-md:self-start md:max-w-[45%]"
        >
          <Sparkles
            aria-hidden
            className="size-[18px] shrink-0 fill-brand-amber text-brand-amber dark:fill-current dark:text-primary-foreground"
          />
          {t('open')} <ArrowRight aria-hidden className="size-3.5 shrink-0 rtl:-scale-x-100" />
        </Link>
      </header>
      <HubFiltersBar topics={[...topics].slice(0, 6)} filters={filters} onChange={changeFilters} />
      <section aria-label={t('all')} className="mt-8 mb-16">
        {data.works.length === 0 && (
          <ContentEmpty variant={data.unavailable ? 'unavailable' : 'empty'} />
        )}
        {data.works.length > 0 && filtered.length === 0 && (
          <div className="flex flex-col items-center gap-4 py-16 text-sm">
            <p role="status" className="text-on-surface-variant">
              {t('empty')}
            </p>
            <button
              type="button"
              className="rounded-full bg-card px-5 py-2.5 font-semibold ambient-card hover:bg-surface-low focus-visible:outline-2"
              onClick={() => changeFilters(allWorks)}
            >
              {t('clear')}
            </button>
          </div>
        )}
        <div className="columns-1 gap-6 not-empty:-mb-6 md:columns-2 lg:columns-3">
          {filtered.slice(0, limit).map((work) => (
            <CreativeHubCard key={`${work.slug}:${work.id}`} work={work} />
          ))}
        </div>
        {filtered.length > limit && (
          <div className="mt-12 flex justify-center">
            <button
              type="button"
              onClick={() => setLimit((current) => current + batchSize)}
              className="inline-flex items-center gap-1 rounded-full bg-card px-6 py-3 text-xs font-semibold text-on-surface shadow-[0_8px_28px_rgba(15,23,42,0.06)] transition-shadow hover:shadow-[0_12px_32px_rgba(15,23,42,0.1)] focus-visible:outline-2"
            >
              {t('more', { count: filtered.length - limit })}{' '}
              <ArrowDown aria-hidden className="size-3.5" />
            </button>
          </div>
        )}
      </section>
      <HubCallout />
    </main>
  );
}

function HubFiltersBar({
  topics,
  filters,
  onChange,
}: {
  topics: [string, string][];
  filters: HubFilters;
  onChange: (value: HubFilters) => void;
}) {
  const t = useCreativeHubLabels();
  const catalog = useTranslations('catalog');
  const button =
    'shrink-0 rounded-full text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring';
  const active = 'bg-primary text-primary-foreground font-semibold';
  return (
    <div className="mt-7 flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-card px-3 py-2 shadow-[0_6px_24px_rgba(15,23,42,0.05)] lg:flex-nowrap lg:rounded-[9999px]">
      <div
        role="group"
        aria-label={catalog('publishedFilters.output')}
        className="flex max-w-full flex-wrap items-center gap-1 lg:shrink-0 lg:max-w-[45%]"
      >
        {(['all', ...hubKinds] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            aria-pressed={filters.kind === kind}
            onClick={() => onChange({ ...filters, kind })}
            className={cn(
              button,
              'px-2.5 py-1.5 sm:px-3.5',
              filters.kind === kind
                ? cn(active, 'sm:px-4')
                : 'text-on-surface-variant hover:bg-surface-low hover:text-on-surface',
            )}
          >
            {kind === 'all' ? t('all') : catalog(`publishedModalities.${kind}`)}
          </button>
        ))}
      </div>
      {topics.length > 0 && (
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:thin] max-lg:order-last max-lg:w-full">
          {topics.map(([key, label]) => (
            <button
              type="button"
              key={key}
              aria-pressed={key === filters.topic}
              onClick={() => onChange({ ...filters, topic: filters.topic === key ? '' : key })}
              className={cn(
                button,
                'px-3 py-1 focus-visible:-outline-offset-2',
                key === filters.topic
                  ? active
                  : 'bg-surface-low text-on-surface-variant hover:text-on-surface',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <label className="relative min-w-0 grow basis-52 lg:w-64 lg:shrink-0 lg:grow-0 lg:basis-auto">
        <Search
          className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-on-surface-variant"
          aria-hidden
        />
        <input
          type="search"
          value={filters.search}
          onChange={(event) => onChange({ ...filters, search: event.currentTarget.value })}
          placeholder={t('search')}
          aria-label={t('search')}
          className="w-full rounded-full border-0 bg-surface-low py-1.5 ps-9 pe-4 text-xs text-on-surface placeholder:text-on-surface-variant focus:ring-2 focus:ring-brand-teal/30 focus:outline-none"
        />
      </label>
    </div>
  );
}

function HubCallout() {
  const t = useCreativeHubLabels();
  const locale = useLocale();
  return (
    <ClosingCta
      variant="banner"
      title={t('cta')}
      description={t('intro')}
      className="p-8 shadow-[0_20px_50px_rgba(9,11,16,0.18)]! [background:radial-gradient(circle_at_12%_110%,rgba(245,158,11,0.22),transparent_48%),radial-gradient(circle_at_88%_-10%,rgba(14,165,233,0.24),transparent_50%),#090B10]! dark:[background:var(--dark-bento-glow)]! sm:p-10 [&>div]:max-lg:flex-col [&>div]:max-lg:items-start [&>div>div]:max-w-full [&>div>div:last-child]:lg:max-w-[48%] [&_p]:mt-2 [&_p]:text-[15px] [&_p]:leading-normal"
      actions={
        <>
          <Link
            href="/studio"
            className="inline-flex items-center gap-1.5 rounded-full bg-white px-5 py-3 text-sm font-semibold text-obsidian-ink transition-colors hover:bg-white/90 focus-visible:outline-2"
          >
            {t('launch')} <ArrowRight aria-hidden className="size-3.5 shrink-0 rtl:-scale-x-100" />
          </Link>
          <a
            href={getDocumentationHref(locale)}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-full bg-white/10 px-5 py-3 text-sm font-medium backdrop-blur-md transition-colors hover:bg-white/15 focus-visible:outline-2"
          >
            {t('docs')}
          </a>
        </>
      }
    />
  );
}

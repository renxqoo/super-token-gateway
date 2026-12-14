'use client';

import type { FormEvent, RefObject } from 'react';
import { ArrowUpRight, LayoutGrid, List, Search } from 'lucide-react';
import { Link } from '../../../lib/navigation';
import { useTranslations } from '../../../lib/i18n';
import { Select } from '../../../components/ui/select';
import { cn } from '../../../lib/cn';
import {
  PUBLISHED_MODEL_CAPABILITIES,
  type PublishedModelsQuery,
} from '../published-model-contract';

const KNOWN_CAPABILITIES: ReadonlySet<string> = new Set(PUBLISHED_MODEL_CAPABILITIES);

function formatFallbackLabel(slug: string) {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function CatalogViewToggle({
  view,
  ready,
  onViewChange,
}: {
  view: 'list' | 'table';
  ready: boolean;
  onViewChange: (view: 'list' | 'table') => void;
}) {
  const t = useTranslations('catalog');
  return (
    <div
      role="group"
      aria-label={t('models')}
      className="inline-flex items-center rounded-xl bg-surface-low p-1"
    >
      <button
        type="button"
        aria-pressed={view === 'list'}
        disabled={!ready}
        onClick={() => onViewChange('list')}
        className={cn(
          'inline-flex items-center justify-center rounded-lg p-1.5 transition-colors',
          view === 'list'
            ? 'bg-primary text-primary-foreground shadow-xs'
            : 'text-on-surface-variant hover:text-foreground',
        )}
      >
        <LayoutGrid className="size-[18px]" aria-hidden="true" />
        <span className="sr-only">{t('views.list')}</span>
      </button>
      <button
        type="button"
        aria-pressed={view === 'table'}
        disabled={!ready}
        onClick={() => onViewChange('table')}
        className={cn(
          'inline-flex items-center justify-center rounded-lg p-1.5 transition-colors',
          view === 'table'
            ? 'bg-primary text-primary-foreground shadow-xs'
            : 'text-on-surface-variant hover:text-foreground',
        )}
      >
        <List className="size-[18px]" aria-hidden="true" />
        <span className="sr-only">{t('views.table')}</span>
      </button>
    </div>
  );
}

export function CatalogPrimaryBar({
  ready,
  searchRef,
  searchValue,
  categories,
  currentQuery,
  view,
  onSearchChange,
  onSearchSubmit,
  onChange,
  onViewChange,
}: {
  ready: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  searchValue: string;
  categories: readonly { value: string | undefined; label?: string; count?: number }[];
  currentQuery: PublishedModelsQuery;
  view: 'list' | 'table';
  onSearchChange: (value: string) => void;
  onSearchSubmit: (event: FormEvent) => void;
  onChange: (patch: Partial<PublishedModelsQuery>) => void;
  onViewChange: (view: 'list' | 'table') => void;
}) {
  const t = useTranslations('catalog');
  return (
    <div className="mb-8 flex flex-col items-stretch justify-between gap-3 rounded-2xl bg-surface-lowest p-2.5 shadow-[0_10px_32px_rgba(15,23,42,0.07)] lg:flex-row lg:items-center dark:bg-card dark:shadow-[0_12px_36px_rgba(0,0,0,0.44)]">
      <form
        onSubmit={onSearchSubmit}
        role="search"
        className="flex min-w-0 flex-1 items-center gap-2.5 ps-3 pe-1"
      >
        <Search className="size-5 shrink-0 text-on-surface-variant" aria-hidden="true" />
        <input
          ref={searchRef}
          disabled={!ready}
          type="search"
          maxLength={120}
          aria-label={t('search')}
          placeholder={t('search')}
          value={searchValue}
          onChange={(event) => onSearchChange(event.currentTarget.value)}
          className="h-10 min-w-0 flex-1 border-0 bg-transparent text-sm text-on-surface placeholder:text-on-surface-variant/70 focus:outline-none dark:text-foreground [&::-webkit-search-cancel-button]:hidden"
        />
        <kbd
          aria-hidden="true"
          className="font-mono-tabular hidden items-center rounded-lg bg-surface-low px-2 py-1 text-[11px] font-medium text-on-surface-variant sm:inline-flex"
        >
          /
        </kbd>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-2 lg:flex-nowrap lg:justify-end">
        <div
          role="group"
          aria-label={t('publishedFilters.category')}
          className="flex w-full min-w-0 flex-wrap gap-1 rounded-xl bg-surface-low p-1 sm:w-auto"
        >
          {categories.map(({ value: category, label, count }) => {
            const active = currentQuery.category === category;
            let formattedCount: string | undefined;
            if (typeof count === 'number' && !currentQuery.budget && !currentQuery.availableOnly) {
              formattedCount = category === undefined ? `${count}+` : String(count);
            }
            return (
              <button
                key={category ?? 'all'}
                type="button"
                disabled={!ready}
                aria-label={label ?? category}
                aria-pressed={active}
                data-count={formattedCount}
                onClick={() => onChange({ category })}
                className={cn(
                  'inline-flex min-h-10 min-w-0 max-w-full flex-auto flex-col items-center justify-center gap-0.5 rounded-lg px-1.5 py-1.5 text-xs wrap-anywhere transition-colors sm:min-h-0 sm:flex-initial sm:flex-row sm:gap-1.5 sm:px-3.5',
                  formattedCount &&
                    'after:font-mono-tabular after:text-[11px] after:content-[attr(data-count)]',
                  active
                    ? 'bg-primary font-semibold text-primary-foreground after:opacity-80'
                    : 'font-medium text-on-surface-variant hover:text-foreground after:text-outline',
                )}
              >
                {label ?? category}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <Select
            value={currentQuery.sort ?? 'order'}
            disabled={!ready}
            label={t('sortBy')}
            options={[
              { value: 'order', label: t('sort.featured') },
              { value: 'updated', label: t('publishedSort.updated') },
              { value: 'name', label: t('publishedSort.name') },
            ]}
            onValueChange={(value) => {
              if (value === 'order' || value === 'updated' || value === 'name')
                onChange({ sort: value });
            }}
            className="min-h-9 min-w-28 rounded-xl bg-surface-low px-3.5 py-2 text-xs font-semibold text-on-surface hover:bg-surface-container dark:text-foreground"
          />
          <CatalogViewToggle view={view} ready={ready} onViewChange={onViewChange} />
        </div>
      </div>
    </div>
  );
}

export function CatalogSecondaryFilters({
  ready,
  developers,
  tasks = [],
  capabilities = [],
  currentQuery,
  hasFilters,
  onChange,
  onClearAll,
}: {
  ready: boolean;
  developers: readonly { value: string; label?: string; count?: number }[];
  tasks?: readonly { value: string; label?: string }[];
  capabilities?: readonly { value: string; label?: string }[];
  currentQuery: PublishedModelsQuery;
  hasFilters: boolean;
  onChange: (patch: Partial<PublishedModelsQuery>) => void;
  onClearAll: () => void;
}) {
  const t = useTranslations('catalog');
  const ux = useTranslations('modelUX');
  const sortedDevelopers = developers.toSorted((a, b) => (b.count ?? 0) - (a.count ?? 0));

  return (
    <div className="mb-8 flex flex-col gap-3">
      <TaskPriceFilters
        ready={ready}
        tasks={tasks}
        currentQuery={currentQuery}
        onChange={onChange}
      />
      {sortedDevelopers.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <button
            type="button"
            disabled={!ready}
            onClick={() => onChange({ developer: undefined })}
            className={cn(
              'shrink-0 rounded-full px-3.5 py-1.5 text-xs whitespace-nowrap transition-all',
              !currentQuery.developer
                ? 'bg-primary font-semibold text-primary-foreground'
                : 'bg-surface-container font-medium text-on-surface-variant hover:bg-surface-high hover:text-foreground',
            )}
          >
            {ux('providers')}
          </button>
          {sortedDevelopers.map((dev) => {
            const active = currentQuery.developer === dev.value;
            return (
              <button
                key={dev.value}
                type="button"
                disabled={!ready}
                onClick={() => onChange({ developer: active ? undefined : dev.value })}
                className={cn(
                  'shrink-0 rounded-full px-3.5 py-1.5 text-xs whitespace-nowrap transition-all',
                  active
                    ? 'bg-primary font-semibold text-primary-foreground'
                    : 'bg-surface-container font-medium text-on-surface-variant hover:bg-surface-high hover:text-foreground',
                )}
              >
                {dev.label ?? dev.value}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex max-w-full items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <label
            className={cn(
              'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 py-1 text-xs whitespace-nowrap transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
              currentQuery.availableOnly === true
                ? 'bg-secondary-container font-semibold text-on-secondary-container'
                : 'bg-surface-low font-medium text-on-surface-variant hover:bg-surface-container hover:text-foreground',
            )}
          >
            <input
              type="checkbox"
              checked={currentQuery.availableOnly === true}
              disabled={!ready}
              onChange={(event) =>
                onChange({ availableOnly: event.currentTarget.checked || undefined })
              }
              className="sr-only"
            />
            <span>{t('directory.onlyCallable')}</span>
            <span
              aria-hidden="true"
              className={cn(
                'size-1.5 rounded-full',
                currentQuery.availableOnly === true
                  ? 'bg-brand-secondary'
                  : 'bg-brand-secondary/70',
              )}
            />
          </label>

          {capabilities.slice(0, 6).map((cap) => {
            const active = currentQuery.capability === cap.value;
            return (
              <button
                key={cap.value}
                type="button"
                disabled={!ready}
                aria-pressed={active}
                onClick={() => onChange({ capability: active ? undefined : cap.value })}
                className={cn(
                  'shrink-0 rounded-full px-3 py-1 text-xs whitespace-nowrap transition-colors',
                  active
                    ? 'bg-secondary-container font-semibold text-on-secondary-container'
                    : 'bg-surface-low font-medium text-on-surface-variant hover:bg-surface-container hover:text-foreground',
                )}
              >
                {resolveCapabilityLabel(t, cap)}
              </button>
            );
          })}

          {hasFilters && (
            <button
              type="button"
              disabled={!ready}
              onClick={onClearAll}
              className="shrink-0 rounded-full px-3 py-1 text-xs font-medium whitespace-nowrap text-brand-secondary hover:underline"
            >
              {t('directory.clearFilters')}
            </button>
          )}
        </div>

        <Link
          href="/pricing"
          className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold whitespace-nowrap text-brand-secondary hover:underline dark:text-secondary-fixed-dim"
        >
          <span>{ux('compare')}</span>
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
}

function TaskPriceFilters({
  ready,
  tasks,
  currentQuery,
  onChange,
}: {
  ready: boolean;
  tasks: readonly { value: string; label?: string }[];
  currentQuery: PublishedModelsQuery;
  onChange: (patch: Partial<PublishedModelsQuery>) => void;
}) {
  const t = useTranslations('catalog');
  const ux = useTranslations('modelUX');
  const media = useTranslations('mediaStudio.title');
  return (
    <div className="flex flex-wrap items-center gap-3">
      {tasks.length > 0 && (
        <Select
          label={t('publishedFilters.task')}
          value={currentQuery.task ?? 'all'}
          disabled={!ready}
          options={[
            {
              value: 'all',
              label: `${t('publishedFilters.task')} · ${t('publishedFilters.all')}`,
            },
            ...tasks.map(({ value }) => ({
              value,
              label: value === 'music-generation' ? media('music') : t(`publishedTasks.${value}`),
            })),
          ]}
          onValueChange={(value) => onChange({ task: value === 'all' ? undefined : value })}
        />
      )}
      <Select
        label={ux('budget')}
        value={currentQuery.budget ?? 'all'}
        disabled={!ready}
        options={[
          { value: 'all', label: `${ux('budget')} · ${t('publishedFilters.all')}` },
          { value: 'under1', label: '< $1' },
          { value: '1to10', label: '$1 – < $10' },
          { value: 'from10', label: '≥ $10' },
        ]}
        onValueChange={(value) =>
          onChange({
            budget:
              value === 'under1' || value === '1to10' || value === 'from10' ? value : undefined,
          })
        }
      />
    </div>
  );
}
function resolveCapabilityLabel(
  t: ReturnType<typeof useTranslations>,
  cap: { value: string; label?: string },
) {
  if (KNOWN_CAPABILITIES.has(cap.value)) {
    return t(`publishedCapabilities.${cap.value}`);
  }
  if (cap.label && cap.label !== cap.value) return cap.label;
  return formatFallbackLabel(cap.value);
}

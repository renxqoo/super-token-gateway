'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icon';
import { Input } from '../../../components/ui/input';
import { Spinner } from '../../../components/ui/spinner';
import { cn } from '../../../lib/cn';
import { useTranslations } from '../../../lib/i18n';
import type { AuthError } from '../../auth';
import { ConsoleResourceError } from '../index';
import type { KeyModelModality, KeyModelOption } from './core-keys-contract';
import { isKeyModelModality } from './core-key-validation';
import { CatalogListBody, MODALITY_KEYS, type GroupedModels } from './core-key-model-catalog-list';
import {
  CatalogBatchPaste,
  CatalogSelectedDock,
  CatalogVendorStrip,
} from './core-key-model-catalog-parts';
import { deriveCatalogView } from './key-form-helpers';
import { useKeyModelsQuery } from './query';

function CatalogToolbar({
  searchRef,
  query,
  modalities,
  modalityFilter,
  onlySelected,
  chosenCount,
  pasteOpen,
  pasteEnabled,
  disabled,
  onQueryChange,
  onModalityChange,
  onToggleOnlySelected,
  onTogglePaste,
}: {
  searchRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  modalities: KeyModelModality[];
  modalityFilter: KeyModelModality | 'all';
  onlySelected: boolean;
  chosenCount: number;
  pasteOpen: boolean;
  pasteEnabled: boolean;
  disabled: boolean;
  onQueryChange: (value: string) => void;
  onModalityChange: (value: KeyModelModality | 'all') => void;
  onToggleOnlySelected: () => void;
  onTogglePaste: () => void;
}) {
  const t = useTranslations('console.keyPage');
  const creation = useTranslations('keyCreation');
  return (
    <div className="flex flex-wrap items-center gap-2 border-b bg-surface-subtle/60 px-3 py-2.5 sm:flex-nowrap">
      <div className="relative min-w-0 flex-1 basis-full sm:basis-auto">
        <Icon
          name="search"
          className="pointer-events-none absolute inset-y-0 start-2.5 text-muted-foreground [&_svg]:size-3.5"
        />
        <Input
          ref={searchRef}
          id="core-key-model-search"
          type="search"
          aria-label={creation('search')}
          placeholder={creation('search')}
          value={query}
          disabled={disabled}
          onChange={(event) => onQueryChange(event.target.value)}
          autoComplete="off"
          className="h-9 w-full rounded-lg ps-8 pe-7 text-[13px] [&::-webkit-search-cancel-button]:hidden"
        />
        {query.length > 0 && (
          <button
            type="button"
            aria-label={t('clearSearch')}
            onClick={() => onQueryChange('')}
            className="absolute inset-y-0 end-1.5 my-auto grid size-6 place-items-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <Icon name="x" className="[&_svg]:size-3" />
          </button>
        )}
      </div>
      {modalities.length >= 2 && (
        <select
          aria-label={t('modelFilterAllTypes')}
          value={modalityFilter}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            if (next === 'all' || isKeyModelModality(next)) onModalityChange(next);
          }}
          className="h-9 flex-1 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground outline-none sm:flex-none"
        >
          <option value="all">{t('modelFilterAllTypes')}</option>
          {modalities.map((modality) => (
            <option key={modality} value={modality}>
              {t(MODALITY_KEYS[modality])}
            </option>
          ))}
        </select>
      )}
      <button
        type="button"
        disabled={disabled}
        aria-pressed={onlySelected}
        onClick={onToggleOnlySelected}
        className={cn(
          'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium whitespace-nowrap transition-colors',
          onlySelected
            ? 'border-primary bg-primary text-primary-foreground'
            : 'border-border bg-background text-secondary-foreground hover:border-border-strong hover:bg-secondary',
        )}
      >
        <span>{t('modelOnlySelected')}</span>
        <span className="tabular-nums">{chosenCount}</span>
      </button>
      <button
        type="button"
        disabled={disabled || !pasteEnabled}
        aria-expanded={pasteOpen}
        onClick={onTogglePaste}
        className={cn(
          'inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border px-3 text-xs font-medium whitespace-nowrap transition-colors',
          pasteOpen
            ? 'border-primary bg-primary text-primary-foreground'
            : 'border-border bg-background text-secondary-foreground hover:border-border-strong hover:bg-secondary',
        )}
      >
        {t('modelPaste')}
      </button>
    </div>
  );
}

function CatalogScrollBody({
  data,
  error,
  isFetching,
  visibleCount,
  groups,
  showGroupHeaders,
  chosenIds,
  disabled,
  onRefresh,
  onToggleModel,
  onToggleGroup,
}: {
  data: KeyModelOption[] | undefined;
  error: AuthError | null;
  isFetching: boolean;
  visibleCount: number;
  groups: GroupedModels[];
  showGroupHeaders: boolean;
  chosenIds: ReadonlySet<string>;
  disabled: boolean;
  onRefresh: () => void;
  onToggleModel: (id: string, checked: boolean) => void;
  onToggleGroup: (ids: string[], check: boolean) => void;
}) {
  const t = useTranslations('console.keyPage');
  const creation = useTranslations('keyCreation');
  let content = null;
  if (!data && !error && isFetching) {
    content = (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        <Spinner aria-label={creation('loading')} className="size-6" />
      </div>
    );
  } else if (error) {
    content = (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <ConsoleResourceError error={error} onRetry={onRefresh} />
        <Button type="button" variant="outline" className="h-8 min-h-8 text-xs" onClick={onRefresh}>
          {t('refresh')}
        </Button>
      </div>
    );
  } else if (data && visibleCount === 0) {
    content = (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
        {creation(data.length > 0 ? 'noMatches' : 'empty')}
      </div>
    );
  } else if (data) {
    content = (
      <CatalogListBody
        groups={groups}
        showGroupHeaders={showGroupHeaders}
        chosenIds={chosenIds}
        disabled={disabled}
        onToggleModel={onToggleModel}
        onToggleGroup={onToggleGroup}
      />
    );
  }
  return (
    <div
      className="h-[210px] overflow-y-auto overscroll-contain"
      aria-label={creation('modelsLabel')}
    >
      {content}
    </div>
  );
}

export function CoreKeyModelCatalog({
  selected,
  disabled = false,
  autoFocusSearch = false,
  showLimit = true,
  onChange,
  onCatalogStateChange,
}: {
  selected: string[];
  disabled?: boolean;
  autoFocusSearch?: boolean;
  showLimit?: boolean;
  onChange: (models: string[]) => void;
  onCatalogStateChange?: (ready: boolean) => void;
}) {
  const t = useTranslations('console.keyPage');
  const creation = useTranslations('keyCreation');
  const { data, error, isFetching, refresh } = useKeyModelsQuery();
  const [query, setQuery] = useState('');
  const [vendorFilter, setVendorFilter] = useState('all');
  const [modalityFilter, setModalityFilter] = useState<KeyModelModality | 'all'>('all');
  const [onlySelected, setOnlySelected] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocusSearch) searchRef.current?.focus();
  }, [autoFocusSearch]);

  useEffect(() => {
    onCatalogStateChange?.(Boolean(data) && !error);
  }, [data, error, onCatalogStateChange]);

  const view = deriveCatalogView({
    data,
    selected,
    query,
    vendorFilter,
    modalityFilter,
    onlySelected,
  });
  const hasFilters =
    query.length > 0 || vendorFilter !== 'all' || modalityFilter !== 'all' || onlySelected;

  function toggleIds(ids: string[], check: boolean) {
    const idSet = new Set(ids);
    onChange(
      check ? [...new Set([...view.chosen, ...ids])] : view.chosen.filter((id) => !idSet.has(id)),
    );
  }

  function resetFilters() {
    setQuery('');
    setVendorFilter('all');
    setModalityFilter('all');
    setOnlySelected(false);
  }

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-background">
      <CatalogToolbar
        searchRef={searchRef}
        query={query}
        modalities={view.modalities}
        modalityFilter={modalityFilter}
        onlySelected={onlySelected}
        chosenCount={view.chosen.length}
        pasteOpen={pasteOpen}
        pasteEnabled={Boolean(data && data.length > 0)}
        disabled={disabled}
        onQueryChange={setQuery}
        onModalityChange={setModalityFilter}
        onToggleOnlySelected={() => setOnlySelected((value) => !value)}
        onTogglePaste={() => setPasteOpen((open) => !open)}
      />
      {pasteOpen && data && (
        <CatalogBatchPaste
          models={data}
          onImport={(matched) => onChange([...new Set([...view.chosen, ...matched])])}
          onClose={() => setPasteOpen(false)}
        />
      )}
      {data && view.vendors.length >= 2 && (
        <CatalogVendorStrip
          vendors={view.vendors}
          totalVisible={view.baseMatched.length}
          activeVendor={view.activeVendor}
          onSelect={setVendorFilter}
        />
      )}
      <div className="flex items-center justify-between gap-2 border-b bg-surface-subtle/40 px-3.5 py-2 text-xs">
        <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={view.allVisibleSelected}
            ref={(element) => {
              if (element) element.indeterminate = view.partiallySelected;
            }}
            disabled={disabled || view.selectable.length === 0}
            onChange={(event) => toggleIds(view.selectable, event.target.checked)}
          />
          {creation('onlySelected')}
        </label>
        {hasFilters && (
          <button
            type="button"
            onClick={resetFilters}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            {t('modelResetFilters')}
          </button>
        )}
      </div>
      <CatalogScrollBody
        data={data}
        error={error}
        isFetching={isFetching}
        visibleCount={view.visible.length}
        groups={view.groups}
        showGroupHeaders={view.vendors.length >= 2}
        chosenIds={view.chosenIds}
        disabled={disabled}
        onRefresh={() => void refresh()}
        onToggleModel={(id, checked) => toggleIds([id], checked)}
        onToggleGroup={toggleIds}
      />
      <CatalogSelectedDock
        selected={view.chosen}
        showLimit={showLimit}
        vendorByModel={view.vendorByModel}
        disabled={disabled}
        onRemove={(id) => onChange(view.chosen.filter((item) => item !== id))}
        onClear={() => {
          setOnlySelected(false);
          onChange([]);
        }}
      />
    </div>
  );
}

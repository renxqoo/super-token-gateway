'use client';

import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { usePublishedSite } from '../../modules/site';
import { useLocale } from '../../lib/i18n';
import { useRouter } from '../../lib/navigation';
import { toast } from '../ui/toast';
import { copyText } from '../../lib/copy-text';
import { useDebouncedValue } from '../../lib/use-debounced-value';
import { cn } from '../../lib/cn';
import {
  buildQuickJumps,
  paletteLabels,
  parsePaletteModels,
  type PaletteModel,
  type ScopeFilter,
} from './command-palette-data';
import { PaletteResults } from './command-palette-results';

const scopes: readonly ScopeFilter[] = ['all', 'models', 'docs', 'tools', 'pricing'];

function usePaletteFetch(open: boolean, locale: string, term: string) {
  const [result, setResult] = useState<{ key: string; models: PaletteModel[] } | null>(null);
  const key = `${locale}:${term}`;
  useEffect(() => {
    if (!open) return () => {};
    const controller = new AbortController();
    const params = new URLSearchParams({ locale, limit: '6' });
    if (term) params.set('search', term);
    async function load() {
      try {
        const response = await fetch(`/api/content-models?${params.toString()}`, {
          signal: controller.signal,
        });
        const { models } = parsePaletteModels(response.ok ? await response.json() : null);
        if (!controller.signal.aborted) setResult({ key, models });
      } catch {
        if (!controller.signal.aborted) setResult({ key, models: [] });
      }
    }
    void load();
    return () => controller.abort();
  }, [open, locale, term, key]);
  return result?.key === key ? result.models : null;
}

function PaletteHeader({
  inputRef,
  onKeyDown,
  query,
  scope,
  counts,
  onQueryChange,
  onScopeChange,
}: {
  onKeyDown: React.KeyboardEventHandler<HTMLInputElement>;
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  scope: ScopeFilter;
  counts: Record<ScopeFilter, number>;
  onQueryChange: (value: string) => void;
  onScopeChange: (value: ScopeFilter) => void;
}) {
  const copy = paletteLabels(useLocale());
  return (
    <>
      <div className="flex items-center gap-3.5 border-b border-surface-container px-6 py-5">
        <Search className="size-[22px] shrink-0 text-brand-secondary" aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          maxLength={120}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={copy.search}
          aria-label={copy.search}
          className="min-w-0 w-full bg-transparent text-lg font-medium tracking-tight text-foreground placeholder:text-text-tertiary focus:outline-none [&::-webkit-search-cancel-button]:hidden"
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              onQueryChange('');
              inputRef.current?.focus();
            }}
            aria-label={copy.clear}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-low text-on-surface-variant transition-colors hover:bg-surface-container hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        )}
        <kbd className="keycap font-mono-tabular hidden rounded-lg border border-outline-variant/30 bg-surface px-2.5 py-1 text-[11px] font-semibold text-on-surface-variant sm:inline-block">
          ESC
        </kbd>
      </div>

      <div className="flex shrink-0 items-center gap-2 overflow-x-auto bg-surface px-6 py-3">
        {scopes.map((item) => {
          const active = scope === item;
          return (
            <button
              key={item}
              type="button"
              aria-pressed={active}
              onClick={() => onScopeChange(item)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors',
                active
                  ? 'bg-primary text-primary-foreground shadow-xs'
                  : 'bg-surface-container text-on-surface-variant hover:text-foreground',
              )}
            >
              <span>{copy[item]}</span>
              <span
                className={cn(
                  'font-mono-tabular text-[11px]',
                  active ? 'opacity-80' : 'text-outline',
                )}
              >
                {counts[item]}
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
}

function PaletteFooter({ apiOrigin }: { apiOrigin?: string | null }) {
  const copy = paletteLabels(useLocale());
  return (
    <div className="hidden shrink-0 flex-wrap items-center justify-between gap-2 border-t border-surface-container bg-surface px-6 py-3 text-xs text-on-surface-variant sm:flex">
      <div className="flex gap-4">
        <span>↑ ↓ {copy.navigate}</span>
        <span>↵ {copy.open}</span>
        <span>⌘C {copy.copy}</span>
      </div>
      {apiOrigin !== undefined && (
        <bdi className="max-w-full truncate font-mono-tabular">
          {apiOrigin ? `${apiOrigin}/v1` : '-'}
        </bdi>
      )}
    </div>
  );
}

export function useCommandPaletteShortcut(
  open: boolean,
  onOpenChange: (open: boolean) => void,
  enabled = true,
) {
  useEffect(() => {
    function handleGlobalKeyDown(event: KeyboardEvent) {
      if (
        !event.isComposing &&
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault();
        onOpenChange(!open);
      }
    }
    if (!enabled) return () => {};
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [open, onOpenChange, enabled]);
}

function paletteResults({
  docsUrl,
  locale,
  query,
  scope,
  models,
  debouncedQuery,
}: {
  locale: string;
  docsUrl?: string;
  query: string;
  scope: ScopeFilter;
  models: PaletteModel[] | null;
  debouncedQuery: string;
}) {
  const matchedJumps = buildQuickJumps(locale, docsUrl).filter((item) => {
    if (!query.trim()) return true;
    return `${item.title} ${item.subtitle} ${item.aliases}`
      .toLowerCase()
      .includes(query.trim().toLowerCase());
  });
  const quickJumps =
    scope === 'all' ? matchedJumps : matchedJumps.filter((item) => item.scope === scope);

  const loading = query.trim() !== debouncedQuery || !models;
  const readyModels = loading ? [] : models;
  const includeModels = scope === 'all' || scope === 'models';
  const loadingModels = includeModels && loading;
  const shownModels = includeModels ? readyModels : [];
  const counts: Record<ScopeFilter, number> = {
    all: readyModels.length + matchedJumps.length,
    models: readyModels.length,
    docs: matchedJumps.filter((item) => item.scope === 'docs').length,
    tools: matchedJumps.filter((item) => item.scope === 'tools').length,
    pricing: matchedJumps.filter((item) => item.scope === 'pricing').length,
  };
  const flatItems = [
    ...shownModels.map((model) => ({
      href: `/models/${model.slug}`,
      external: false,
      modelId: model.modelId,
    })),
    ...quickJumps.map((item) => ({ ...item, external: Boolean(item.external), modelId: null })),
  ];
  return { flatItems, quickJumps, shownModels, counts, loadingModels };
}
function isCopyShortcut(event: React.KeyboardEvent<HTMLInputElement>) {
  return (
    (event.metaKey || event.ctrlKey) &&
    event.key.toLowerCase() === 'c' &&
    event.currentTarget.selectionStart === event.currentTarget.selectionEnd
  );
}
export function GlobalCommandPalette({
  apiOrigin,
  onNavigate,
  open,
  onOpenChange,
}: {
  apiOrigin?: string | null;
  onNavigate?: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const locale = useLocale();
  const router = useRouter();
  const copy = paletteLabels(locale);
  const results = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<ScopeFilter>('all');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const debounced = useDebouncedValue(query.trim(), 180);
  const debouncedQuery = debounced.value ?? '';
  const models = usePaletteFetch(open, locale, debouncedQuery);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return () => {};
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const docsUrl = usePublishedSite()?.header.docsUrl;
  const { flatItems, quickJumps, shownModels, counts, loadingModels } = paletteResults({
    docsUrl,
    locale,
    query,
    scope,
    models,
    debouncedQuery,
  });
  const activeIndex = flatItems.length > 0 ? Math.min(selectedIndex, flatItems.length - 1) : -1;

  function navigateTo(href: string, external: boolean) {
    onOpenChange(false);
    if (external) window.open(href, '_blank', 'noopener,noreferrer');
    else {
      onNavigate?.();
      router.push(href);
    }
  }

  async function copySelectedModelId(modelId: string) {
    const ok = await copyText(modelId);
    if (!mountedRef.current) return;
    if (!ok) {
      toast.add({ title: copy.copyFailed, type: 'error' });
      return;
    }
    setCopiedId(modelId);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setCopiedId(null);
    }, 1400);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (flatItems.length === 0) return;
      event.preventDefault();
      const next =
        (activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + flatItems.length) % flatItems.length;
      setSelectedIndex(next);
      results.current?.querySelectorAll('button')[next]?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const target = activeIndex >= 0 ? flatItems[activeIndex] : null;
    if (!target) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      navigateTo(target.href, target.external);
    } else if (isCopyShortcut(event) && target.modelId) {
      event.preventDefault();
      void copySelectedModelId(target.modelId);
    }
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-[100] bg-obsidian/45 backdrop-blur-md" />
        <DialogPrimitive.Popup
          aria-label={copy.search}
          className="fixed left-1/2 top-1/2 z-[110] flex max-h-[calc(100dvh-24px)] w-[min(740px,calc(100vw-24px))] flex-col -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[28px] bg-surface-lowest shadow-dialog outline-none dark:bg-obsidian-elevated"
        >
          <PaletteHeader
            inputRef={inputRef}
            onKeyDown={handleKeyDown}
            query={query}
            scope={scope}
            counts={counts}
            onQueryChange={(value) => {
              setQuery(value);
              setSelectedIndex(0);
            }}
            onScopeChange={(value) => {
              setScope(value);
              setSelectedIndex(0);
            }}
          />

          <div ref={results} className="min-h-0 max-h-[58dvh] overflow-y-auto overscroll-contain">
            <PaletteResults
              loading={loadingModels}
              debouncedQuery={debouncedQuery}
              shownModels={shownModels}
              quickJumps={quickJumps}
              activeIndex={activeIndex}
              copiedId={copiedId}
              onSelectIndex={setSelectedIndex}
              onNavigate={navigateTo}
            />
          </div>

          <PaletteFooter apiOrigin={apiOrigin} />
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

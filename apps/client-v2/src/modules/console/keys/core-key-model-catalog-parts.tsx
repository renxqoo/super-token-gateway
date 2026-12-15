'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icon';
import { cn } from '../../../lib/cn';
import { useTranslations } from '../../../lib/i18n';
import type { KeyModelOption } from './core-keys-contract';
import { parseBatchModelTokens, vendorDotClass } from './key-form-helpers';

export interface VendorSummary {
  name: string;
  visibleCount: number;
  selectedCount: number;
}

export function CatalogVendorStrip({
  vendors,
  totalVisible,
  activeVendor,
  onSelect,
}: {
  vendors: VendorSummary[];
  totalVisible: number;
  activeVendor: string;
  onSelect: (vendor: string) => void;
}) {
  const t = useTranslations('console.keyPage');
  const stripRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  function syncEdges() {
    const el = stripRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    setEdges({ left: el.scrollLeft > 4, right: maxScroll > 4 && el.scrollLeft < maxScroll - 4 });
  }

  useEffect(() => {
    const id =
      vendors.length > 0
        ? requestAnimationFrame(() => {
            const el = stripRef.current;
            if (!el) return;
            const maxScroll = el.scrollWidth - el.clientWidth;
            setEdges({
              left: el.scrollLeft > 4,
              right: maxScroll > 4 && el.scrollLeft < maxScroll - 4,
            });
          })
        : null;
    return () => {
      if (id !== null) cancelAnimationFrame(id);
    };
  }, [vendors.length]);

  return (
    <div className="relative flex items-center border-b">
      {edges.left && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => stripRef.current?.scrollBy({ left: -160, behavior: 'smooth' })}
          className="absolute inset-y-0 start-0 z-10 flex w-9 items-center justify-start bg-gradient-to-r from-background via-background/85 to-transparent ps-1.5 text-muted-foreground hover:text-foreground"
        >
          <span className="grid size-5.5 place-items-center rounded-md border border-border bg-background shadow-xs">
            <Icon name="chevron-left" className="rtl:rotate-180 [&_svg]:size-3" />
          </span>
        </button>
      )}
      <div
        ref={stripRef}
        onScroll={syncEdges}
        className="flex flex-1 items-center gap-1.5 overflow-x-auto px-3 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <button
          type="button"
          onClick={() => onSelect('all')}
          className={cn(
            'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors',
            activeVendor === 'all'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
          )}
        >
          <span>{t('modelFilterAllVendors')}</span>
          <span
            className={cn(
              'rounded-full px-1.5 text-[10.5px] font-semibold tabular-nums',
              activeVendor === 'all'
                ? 'bg-primary-foreground/20 text-primary-foreground'
                : 'bg-black/6 text-foreground',
            )}
          >
            {totalVisible}
          </span>
        </button>
        {vendors.map((vendor) => {
          const active = activeVendor === vendor.name;
          return (
            <button
              key={vendor.name}
              type="button"
              onClick={() => onSelect(vendor.name)}
              className={cn(
                'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors',
                active
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
              )}
            >
              <span
                aria-hidden="true"
                className={cn('size-1.5 shrink-0 rounded-full', vendorDotClass(vendor.name))}
              />
              <span>{vendor.name}</span>
              <span
                className={cn(
                  'rounded-full px-1.5 text-[10.5px] font-semibold tabular-nums',
                  active
                    ? 'bg-primary-foreground/20 text-primary-foreground'
                    : 'bg-black/6 text-muted-foreground',
                )}
              >
                {vendor.selectedCount > 0
                  ? `${vendor.selectedCount}/${vendor.visibleCount}`
                  : vendor.visibleCount}
              </span>
            </button>
          );
        })}
      </div>
      {edges.right && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => stripRef.current?.scrollBy({ left: 160, behavior: 'smooth' })}
          className="absolute inset-y-0 end-0 z-10 flex w-9 items-center justify-end bg-gradient-to-l from-background via-background/85 to-transparent pe-1.5 text-muted-foreground hover:text-foreground"
        >
          <span className="grid size-5.5 place-items-center rounded-md border border-border bg-background shadow-xs">
            <Icon name="chevron-right" className="rtl:rotate-180 [&_svg]:size-3" />
          </span>
        </button>
      )}
    </div>
  );
}

export function CatalogBatchPaste({
  models,
  onImport,
  onClose,
}: {
  models: KeyModelOption[];
  onImport: (matchedIds: string[]) => void;
  onClose: () => void;
}) {
  const t = useTranslations('console.keyPage');
  const [text, setText] = useState('');
  const parsed = parseBatchModelTokens(text, models);
  return (
    <div className="flex flex-col gap-2 border-b bg-surface-subtle/80 px-3.5 py-3">
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={t('modelPastePlaceholder')}
        rows={2}
        className="min-h-14 w-full resize-y rounded-lg border border-input bg-background px-2.5 py-2 font-mono text-xs text-foreground outline-none focus:border-foreground"
      />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-muted-foreground">
          {parsed.tokens.length > 0 && (
            <>
              <span className="font-semibold text-emerald-700">
                {t('modelPasteMatched', { count: parsed.matched.length })}
              </span>
              {parsed.unmatched.length > 0 && (
                <>
                  <span className="mx-1.5">·</span>
                  <span className="text-rose-700">
                    {t('modelPasteIgnored', { count: parsed.unmatched.length })}
                  </span>
                </>
              )}
            </>
          )}
        </span>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            className="h-7 min-h-7 px-2.5 text-xs"
            onClick={onClose}
          >
            {t('cancel')}
          </Button>
          <Button
            type="button"
            disabled={parsed.matched.length === 0}
            className="h-7 min-h-7 px-3 text-xs"
            onClick={() => {
              onImport(parsed.matched);
              setText('');
              onClose();
            }}
          >
            {t('modelPasteImport')}
          </Button>
        </div>
      </div>
    </div>
  );
}

function dockMeterTone(count: number) {
  if (count >= 50) return 'bg-rose-500';
  if (count >= 40) return 'bg-amber-500';
  return 'bg-primary';
}

export function CatalogSelectedDock({
  selected,
  showLimit,
  vendorByModel,
  disabled,
  onRemove,
  onClear,
}: {
  selected: string[];
  showLimit: boolean;
  vendorByModel: Map<string, string>;
  disabled: boolean;
  onRemove: (id: string) => void;
  onClear: () => void;
}) {
  const t = useTranslations('console.keyPage');
  const creation = useTranslations('keyCreation');
  const [expanded, setExpanded] = useState(false);
  const count = selected.length;
  const meterWidth = Math.min(100, Math.round((count / 50) * 100));
  const meterTone = dockMeterTone(count);
  const showExpanded = expanded && count > 0;
  const preview = selected.slice(0, 2);
  const hiddenCount = count - preview.length;

  function renderChip(id: string) {
    const vendor = vendorByModel.get(id) ?? 'Other';
    const shortName = id.includes('/') ? (id.split('/').pop() ?? id) : id;
    return (
      <span
        key={id}
        title={id}
        className="inline-flex h-6.5 max-w-44 shrink-0 items-center gap-1.5 rounded-md border border-border bg-background ps-2 pe-1 font-mono text-[11px] text-foreground"
      >
        <span
          aria-hidden="true"
          className={cn('size-1.5 shrink-0 rounded-full', vendorDotClass(vendor))}
        />
        <span dir="ltr" className="truncate">
          {shortName}
        </span>
        <button
          type="button"
          disabled={disabled}
          aria-label={creation('removeModel', { model: id })}
          onClick={() => onRemove(id)}
          className="grid size-4 shrink-0 place-items-center rounded text-muted-foreground hover:bg-rose-50 hover:text-rose-700"
        >
          <Icon name="x" className="[&_svg]:size-3" />
        </button>
      </span>
    );
  }

  let previewContent = null;
  if (count === 0) {
    previewContent = (
      <span className="truncate text-xs text-muted-foreground">{t('modelDockHint')}</span>
    );
  } else if (!showExpanded) {
    previewContent = (
      <>
        {preview.map(renderChip)}
        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium text-muted-foreground hover:bg-secondary hover:text-foreground tabular-nums"
          >
            +{hiddenCount}
          </button>
        )}
      </>
    );
  }

  return (
    <div className="border-t bg-surface-subtle/70">
      {showLimit && (
        <div className="h-0.5 w-full bg-border">
          <div
            className={cn('h-full transition-all', meterTone)}
            style={{ width: `${meterWidth}%` }}
          />
        </div>
      )}
      <div className="flex min-h-11 items-center gap-2.5 px-3.5 py-2">
        <span
          aria-live="polite"
          className={cn(
            'shrink-0 text-xs font-semibold tabular-nums',
            showLimit && count > 50 ? 'text-rose-700' : 'text-foreground',
          )}
        >
          {creation('selectionCount', { count })}
          {showLimit && <span className="font-normal text-muted-foreground"> / 50</span>}
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {previewContent}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {count > 2 && (
            <button
              type="button"
              onClick={() => setExpanded((open) => !open)}
              className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              {showExpanded ? t('modelDockCollapse') : `${t('modelDockExpand')} (${count})`}
            </button>
          )}
          <button
            type="button"
            disabled={disabled || count === 0}
            onClick={() => {
              setExpanded(false);
              onClear();
            }}
            className="rounded-md px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {creation('clearSelection')}
          </button>
        </div>
      </div>
      {showExpanded && (
        <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto px-3.5 pb-3">
          {selected.map(renderChip)}
        </div>
      )}
    </div>
  );
}

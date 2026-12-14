'use client';

import { BookOpen, Code2, CreditCard, Key, Sparkles, Terminal } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useLocale } from '../../lib/i18n';
import { paletteLabels, type PaletteModel, type QuickJumpItem } from './command-palette-data';

function ModelActionHint({ copied, active }: { copied: boolean; active: boolean }) {
  const copy = paletteLabels(useLocale());
  if (copied) {
    return (
      <span className="font-mono-tabular text-[11px] font-semibold text-savings-foreground">
        {copy.copied}
      </span>
    );
  }
  if (!active) return null;
  return (
    <span className="font-mono-tabular hidden rounded-full bg-primary px-2.5 py-1 text-[11px] font-semibold text-primary-foreground sm:inline-flex">
      {copy.open} ↵
    </span>
  );
}

function QuickIcon({ icon }: { icon: QuickJumpItem['icon'] }) {
  const cls = 'size-[18px] shrink-0 text-on-surface-variant';
  if (icon === 'terminal') return <Terminal className={cls} aria-hidden="true" />;
  if (icon === 'code') return <Code2 className={cls} aria-hidden="true" />;
  if (icon === 'sparkles') return <Sparkles className={cls} aria-hidden="true" />;
  if (icon === 'key') return <Key className={cls} aria-hidden="true" />;
  if (icon === 'pricing') return <CreditCard className={cls} aria-hidden="true" />;
  return <BookOpen className={cls} aria-hidden="true" />;
}

export function PaletteResults({
  loading,
  debouncedQuery,
  shownModels,
  quickJumps,
  activeIndex,
  copiedId,
  onSelectIndex,
  onNavigate,
}: {
  loading: boolean;
  debouncedQuery: string;
  shownModels: PaletteModel[];
  quickJumps: QuickJumpItem[];
  activeIndex: number;
  copiedId: string | null;
  onSelectIndex: (index: number) => void;
  onNavigate: (href: string, external: boolean) => void;
}) {
  const copy = paletteLabels(useLocale());
  if (!loading && shownModels.length === 0 && quickJumps.length === 0) {
    return <div className="py-12 text-center">-</div>;
  }
  return (
    <>
      {loading && shownModels.length === 0 && (
        <div className="space-y-2 px-4 py-3">
          <div className="h-16 animate-pulse rounded-2xl bg-surface-low" />
          <div className="h-16 animate-pulse rounded-2xl bg-surface-low" />
        </div>
      )}
      {shownModels.length > 0 && (
        <div className="px-4 py-3">
          <div className="px-3 pb-2 font-mono-tabular text-[11px] font-semibold tracking-wider text-outline uppercase">
            {copy.models} {debouncedQuery && <bdi>· {debouncedQuery}</bdi>}
          </div>
          <div className="space-y-1">
            {shownModels.map((model, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={model.slug}
                  type="button"
                  onMouseEnter={() => onSelectIndex(idx)}
                  onClick={() => onNavigate(`/models/${model.slug}`, false)}
                  className={cn(
                    'flex w-full items-center justify-between gap-3 rounded-2xl px-3 py-2.5 text-start transition-colors',
                    active ? 'bg-surface-low' : 'hover:bg-surface-low/60',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-3.5">
                    <div className="dark-bento-glow size-11 shrink-0 overflow-hidden rounded-xl bg-obsidian-elevated">
                      {model.coverUrl ? (
                        <img src={model.coverUrl} alt="" className="size-full object-cover" />
                      ) : (
                        <div className="dark-bento-glow flex size-full items-center justify-center text-white">
                          <Sparkles className="size-4 text-tertiary-container" aria-hidden="true" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-foreground">
                          {model.name}
                        </span>
                        <span
                          className={cn(
                            'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium text-on-surface-variant capitalize',
                            active ? 'bg-surface-lowest' : 'bg-surface-container',
                          )}
                        >
                          {model.categoryName}
                        </span>
                      </div>
                      <div className="font-mono-tabular mt-0.5 truncate text-xs text-outline">
                        {model.modelId}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5">
                    {model.priceText && (
                      <span
                        className={cn(
                          'font-mono-tabular hidden text-xs text-foreground sm:inline',
                          active ? 'font-bold' : 'font-medium',
                        )}
                      >
                        {model.priceText}
                      </span>
                    )}
                    {model.discountPercent && model.discountPercent > 0 ? (
                      <span className="font-mono-tabular rounded-full bg-savings-surface px-2.5 py-0.5 text-[11px] font-semibold text-savings-foreground">
                        -{model.discountPercent.toFixed(1)}%
                      </span>
                    ) : null}
                    <ModelActionHint copied={copiedId === model.modelId} active={active} />
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <QuickJumpList
        quickJumps={quickJumps}
        offset={shownModels.length}
        activeIndex={activeIndex}
        onSelectIndex={onSelectIndex}
        onNavigate={onNavigate}
      />
    </>
  );
}

function QuickJumpList({
  quickJumps,
  offset,
  activeIndex,
  onSelectIndex,
  onNavigate,
}: {
  quickJumps: QuickJumpItem[];
  offset: number;
  activeIndex: number;
  onSelectIndex: (index: number) => void;
  onNavigate: (href: string, external: boolean) => void;
}) {
  const copy = paletteLabels(useLocale());
  if (quickJumps.length === 0) return null;
  return (
    <div className="border-t border-surface-container px-4 py-3">
      <div className="font-mono-tabular px-3 pb-2 text-[11px] font-semibold tracking-wider text-outline uppercase">
        {copy.shortcuts}
      </div>
      <div className="space-y-0.5">
        {quickJumps.map((item, idx) => {
          const flatIdx = offset + idx;
          return (
            <button
              key={item.id}
              type="button"
              onMouseEnter={() => onSelectIndex(flatIdx)}
              onClick={() => onNavigate(item.href, Boolean(item.external))}
              className={cn(
                'flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-start transition-colors',
                flatIdx === activeIndex ? 'bg-surface-low' : 'hover:bg-surface-low/60',
              )}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <QuickIcon icon={item.icon} />
                <span className="truncate text-xs font-semibold text-foreground">{item.title}</span>
              </div>
              <span className="font-mono-tabular hidden shrink-0 text-[11px] text-outline sm:inline">
                {item.subtitle}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

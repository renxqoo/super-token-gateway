'use client';

import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from '../../lib/i18n';
import { cn } from '../../lib/cn';
import type { PublishedBlogTagFacet } from './blog-contract';
import { MAX_BLOG_QUERY_LENGTH } from './blog-query';

export interface BlogFilterBarProps {
  tags: readonly PublishedBlogTagFacet[];
  selectedTag?: string;
  query: string;
  onSelectTag: (tag?: string) => void;
  onSubmitQuery: (query: string) => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const { tagName } = target;
  return (
    tagName === 'INPUT' ||
    tagName === 'TEXTAREA' ||
    tagName === 'SELECT' ||
    target.isContentEditable
  );
}

export function BlogFilterBar({
  tags,
  selectedTag,
  query,
  onSelectTag,
  onSubmitQuery,
}: BlogFilterBarProps) {
  const t = useTranslations('blogPage');
  const inputRef = useRef<HTMLInputElement>(null);
  const focusPendingRef = useRef(false);
  const [draft, setDraft] = useState(query);
  const [prevQuery, setPrevQuery] = useState(query);
  const [searchOpen, setSearchOpen] = useState(Boolean(query));
  if (prevQuery !== query) {
    setPrevQuery(query);
    setDraft(query);
    if (query) setSearchOpen(true);
  }

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableElement(event.target)) return;
      event.preventDefault();
      if (inputRef.current) {
        inputRef.current.focus();
      } else {
        focusPendingRef.current = true;
        setSearchOpen(true);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmitQuery(draft.trim());
  }

  function handleClear() {
    setDraft('');
    setSearchOpen(false);
    onSubmitQuery('');
  }

  const showSearch = searchOpen || Boolean(query);

  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <div
        role="group"
        aria-label={t('tagFiltersLabel')}
        className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto rounded-full bg-surface-container p-1"
      >
        <button
          type="button"
          aria-pressed={!selectedTag}
          onClick={() => onSelectTag()}
          className={cn(
            'inline-flex shrink-0 items-center rounded-full px-3.5 py-1.5 text-xs transition-all',
            !selectedTag
              ? 'bg-primary font-semibold text-primary-foreground'
              : 'font-medium text-on-surface-variant hover:text-foreground',
          )}
        >
          {t('allTags')}
        </button>
        {tags.map((tag) => {
          const active = selectedTag === tag.id;
          return (
            <button
              key={tag.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelectTag(active ? undefined : tag.id)}
              className={cn(
                'inline-flex shrink-0 items-center rounded-full px-3.5 py-1.5 text-xs transition-all',
                active
                  ? 'bg-primary font-semibold text-primary-foreground'
                  : 'font-medium text-on-surface-variant hover:text-foreground',
              )}
            >
              {tag.title}
            </button>
          );
        })}
      </div>

      {showSearch && (
        <form role="search" onSubmit={handleSubmit} className="relative w-full shrink-0 sm:w-56">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute start-3.5 top-1/2 size-3.5 -translate-y-1/2 text-text-tertiary"
          />
          <input
            ref={(node) => {
              inputRef.current = node;
              if (node && focusPendingRef.current) {
                focusPendingRef.current = false;
                node.focus();
              }
            }}
            type="search"
            name="q"
            value={draft}
            maxLength={MAX_BLOG_QUERY_LENGTH}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !draft && !query) {
                setSearchOpen(false);
              }
            }}
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchLabel')}
            className="h-9 w-full rounded-full bg-card ps-9 pe-9 text-xs text-foreground shadow-[0_4px_16px_rgba(15,23,42,0.05)] placeholder:text-text-tertiary focus:ring-2 focus:ring-brand-sky/25 focus:outline-none dark:ambient-card [&::-webkit-search-cancel-button]:hidden"
          />
          <button
            type="button"
            onClick={handleClear}
            aria-label={t('clearSearch')}
            className="absolute end-1.5 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-on-surface-variant hover:bg-surface-container hover:text-foreground"
          >
            <X aria-hidden="true" className="size-3.5" />
          </button>
        </form>
      )}
    </div>
  );
}

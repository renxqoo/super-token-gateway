'use client';

import { ChevronDown } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import type { BlogHeading } from './blog-contract';

function scrollToHeading(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
}

export function BlogTocDesktop({ headings }: { headings: readonly BlogHeading[] }) {
  const t = useTranslations('blogPage');
  const [activeId, setActiveId] = useState<string>(headings[0]?.id ?? '');
  const headingIdsKey = headings.map((heading) => heading.id).join('|');

  useEffect(() => {
    const ids = headingIdsKey ? headingIdsKey.split('|') : [];
    const elements = ids
      .map((id) => document.getElementById(id))
      .filter((node): node is HTMLElement => node !== null);
    if (elements.length === 0) return () => {};

    let frame: number | undefined;
    function updateActiveSection() {
      frame = undefined;
      const offset = Number.parseFloat(getComputedStyle(elements[0]).scrollMarginTop) + 1;
      let first = 0;
      let last = elements.length - 1;
      while (first < last) {
        const middle = Math.ceil((first + last) / 2);
        if (elements[middle].getBoundingClientRect().top <= offset) first = middle;
        else last = middle - 1;
      }
      setActiveId(elements[first].id);
    }
    function scheduleUpdate() {
      frame ??= window.requestAnimationFrame(updateActiveSection);
    }
    scheduleUpdate();
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
    };
  }, [headingIdsKey]);

  if (headings.length === 0) return null;

  return (
    <div className="px-1">
      <nav
        aria-label={t('onThisPage')}
        className="max-h-[calc(100vh-22rem)] overflow-y-auto pe-1 pb-2"
      >
        <p className="font-mono-tabular mb-3 text-[11px] font-semibold tracking-wider text-on-surface-variant uppercase">
          {t('onThisPage')}
        </p>
        <ol className="flex flex-col gap-2.5 text-sm">
          {headings.map((heading) => {
            const active = activeId === heading.id;
            return (
              <li key={heading.id}>
                <a
                  href={`#${heading.id}`}
                  aria-current={active ? 'location' : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    setActiveId(heading.id);
                    scrollToHeading(heading.id);
                    window.history.replaceState(null, '', `#${heading.id}`);
                  }}
                  className={cn(
                    'block leading-snug transition-colors',
                    heading.level === 3 && 'ps-3 text-[13px]',
                    active
                      ? 'font-semibold text-brand-secondary'
                      : 'text-on-surface-variant hover:text-foreground',
                  )}
                >
                  {heading.title}
                </a>
              </li>
            );
          })}
        </ol>
      </nav>
    </div>
  );
}

export function BlogTocMobile({ headings }: { headings: readonly BlogHeading[] }) {
  const t = useTranslations('blogPage');
  if (headings.length === 0) return null;

  return (
    <details className="mb-6 rounded-2xl bg-card px-5 py-3.5 shadow-[0_8px_28px_rgba(15,23,42,0.05)] dark:ambient-card lg:hidden">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-foreground [&::-webkit-details-marker]:hidden">
        <span>{t('onThisPage')}</span>
        <ChevronDown aria-hidden="true" className="size-4 text-on-surface-variant" />
      </summary>
      <nav aria-label={t('onThisPage')} className="mt-3 border-t border-divider pt-3">
        <ol className="space-y-2">
          {headings.map((heading) => (
            <li key={heading.id} className={heading.level === 3 ? 'ps-4' : undefined}>
              <a
                href={`#${heading.id}`}
                onClick={(event) => {
                  event.preventDefault();
                  scrollToHeading(heading.id);
                  window.history.replaceState(null, '', `#${heading.id}`);
                }}
                className="block rounded py-0.5 text-sm leading-6 text-on-surface-variant hover:text-foreground"
              >
                {heading.title}
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </details>
  );
}

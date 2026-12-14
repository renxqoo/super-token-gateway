'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '../../../lib/cn';
import type { PublishedModelKind } from '../published-model-contract';
import { useTranslations } from '../../../lib/i18n';

interface NavTab {
  id: string;
  title: string;
}

export function PublishedModelSections({
  kind,
  children,
  overview,
  showcase,
  integration,
  playground,
  pricing,
  hasCompare,
  hasParameters,
  hasFaq,
}: {
  kind: PublishedModelKind;
  children: ReactNode;
  overview: ReactNode;
  showcase?: ReactNode;
  integration: ReactNode;
  playground?: ReactNode;
  pricing?: ReactNode;
  hasCompare: boolean;
  hasParameters: boolean;
  hasFaq: boolean;
}) {
  const t = useTranslations('modelDetail');
  const reference = useTranslations('cmsModel');
  const label = useTranslations('modelSections');

  const text = kind === 'text' || kind === 'embedding';
  const sections = [
    { id: 'studio', title: t('tabs.playground'), content: playground },
    {
      id: 'examples',
      title: text || kind === 'audio' ? label('useCases') : reference('examples'),
      content: showcase,
    },
    { id: 'overview', title: t('overview.about'), content: overview },
    { id: 'pricing', title: reference('pricing'), content: pricing },
    { id: 'integration', title: t('apiAccess'), content: integration },
  ].filter(({ content }) => Boolean(content));
  const tabs = sections.flatMap(({ id, title }) =>
    id === 'overview' && hasParameters
      ? [
          { id, title },
          { id: 'model-input-parameters', title: reference('parameters') },
        ]
      : [{ id, title }],
  );
  if (hasCompare) tabs.push({ id: 'compare', title: label(hasFaq ? 'compareFaq' : 'compare') });
  else if (hasFaq) tabs.push({ id: 'faq', title: reference('faq') });

  return (
    <div className="model-detail-page relative min-w-0">
      <SectionNavigation tabs={tabs} kind={kind} text={text} />
      <div
        className={cn(
          'mx-auto min-w-0 max-w-[1240px] space-y-10 px-4 sm:px-6',
          text ? 'mt-12 pb-24' : 'mt-10 pb-20',
        )}
      >
        {sections.map(({ id, title, content }) => (
          <section
            key={id}
            id={id}
            aria-label={title}
            className={cn(
              'min-w-0 scroll-mt-14',
              (id === 'studio' || id === 'examples') && (text ? 'mb-24' : 'mb-20'),
            )}
          >
            {id === 'studio' && (
              <h2
                id="playground"
                className="mb-5 scroll-mt-14 font-heading text-2xl font-extrabold tracking-tight"
              >
                {title}
              </h2>
            )}
            {content}
          </section>
        ))}
      </div>
      {children}
    </div>
  );
}

function SectionNavigation({
  tabs,
  kind,
  text,
}: {
  tabs: NavTab[];
  kind: PublishedModelKind;
  text: boolean;
}) {
  const t = useTranslations('modelDetail');
  const active = useCurrentSection(tabs.map(({ id }) => id).join(','), tabs[0].id);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = strip.current;
    const link = container?.querySelector(`a[href="#${active}"]`);
    if (!container || !link || container.scrollWidth <= container.clientWidth) return;
    const bounds = container.getBoundingClientRect();
    const item = link.getBoundingClientRect();
    if (item.left < bounds.left || item.right > bounds.right) {
      container.scrollBy({ left: (item.left + item.right - bounds.left - bounds.right) / 2 });
    }
  }, [active]);
  return (
    <nav
      data-model-workspace={active}
      aria-label={t('sections')}
      className={cn(
        'sticky top-20 z-30 mx-auto flex max-w-[1240px] px-4 sm:px-6',
        kind === 'video' ? 'justify-start' : 'justify-center',
        text ? '-mt-4' : '-mt-6',
        kind === 'audio' && '-mt-7',
      )}
    >
      <div
        ref={strip}
        className="inline-flex max-w-full items-center gap-1.5 overflow-x-auto rounded-full bg-surface-lowest/92 p-1.5 backdrop-blur-xl ambient-bar-shadow [scrollbar-width:none] dark:bg-obsidian-elevated/92"
      >
        {tabs.map(({ id, title }) => (
          <a
            key={id}
            aria-label={title}
            title={title}
            href={`#${id}`}
            aria-current={active === id ? 'location' : undefined}
            onFocus={(event) =>
              event.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
            }
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-2 text-xs whitespace-nowrap sm:px-5 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
              kind === 'video' && 'text-sm',

              id === 'integration' && 'font-mono-tabular',
              active === id
                ? 'bg-primary font-semibold text-primary-foreground shadow-xs'
                : 'font-medium text-on-surface-variant hover:bg-surface-low hover:text-foreground',
            )}
          >
            {id === 'integration' && <span aria-hidden="true">&lt;/&gt;</span>}
            <span>{id === 'integration' ? 'API' : title}</span>
          </a>
        ))}
      </div>
    </nav>
  );
}
function useCurrentSection(sectionIds: string, initial: string) {
  const [active, setActive] = useState(initial);
  useEffect(() => {
    const ids = sectionIds.split(',');
    let frame: number | null = null;
    let offset = readScrollOffset();
    function readScrollOffset() {
      const root = getComputedStyle(document.documentElement);
      const rem = Number.parseFloat(root.fontSize) || 16;
      const scrollPadding = Number.parseFloat(root.scrollPaddingTop) || 6 * rem;
      const section = document.getElementById('overview');
      const margin = section ? Number.parseFloat(getComputedStyle(section).scrollMarginTop) : 0;
      return scrollPadding + (margin || 3.5 * rem) + 1;
    }
    function update() {
      frame = null;
      const visible = ids.flatMap((id) => {
        const top = document.getElementById(id)?.getBoundingClientRect().top;
        return top !== undefined && top <= offset ? [{ id, top }] : [];
      });
      const [current] = visible.toSorted((a, b) => b.top - a.top);
      const hashId = window.location.hash.slice(1);
      const hash = visible.find(({ id }) => hashId === id);
      const target = ids.includes(hashId) ? document.getElementById(hashId) : null;
      const atBottom =
        window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      const targetRect = target?.getBoundingClientRect();
      const visibleTarget =
        targetRect && targetRect.bottom > 0 && targetRect.top < window.innerHeight;
      setActive(
        ((atBottom && visibleTarget) || (hash && hash.top === current?.top)
          ? hashId
          : current?.id) ??
          ids[0] ??
          'overview',
      );
    }
    function schedule() {
      frame ??= window.requestAnimationFrame(update);
    }
    function onResize() {
      offset = readScrollOffset();
      schedule();
    }
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('hashchange', schedule);
    window.addEventListener('popstate', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('hashchange', schedule);
      window.removeEventListener('popstate', schedule);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [sectionIds]);
  return active;
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Gift,
  Info,
  Megaphone,
  Sparkles,
  X,
} from 'lucide-react';
import { useLocale, useTranslations } from '../../lib/i18n';
import { useAuth } from '../auth/session';
import { ConsoleEntryContext, PublishedLink } from '../site';
import { Button } from '../../components/ui/button';
import { PublicQueryProvider } from '../../lib/query';
import { cn } from '../../lib/cn';
import type { AnnouncementSnapshot } from './announcement-contract';
import { useAnnouncementFeed } from './use-announcement-feed';
import { useAnnouncementRotation } from './use-announcement-rotation';

const controls = ['label', 'close', 'previous', 'next'] as const;
const icons = { none: null, megaphone: Megaphone, gift: Gift, sparkles: Sparkles, info: Info };
const themes = {
  brand: 'border-b border-white/10 bg-obsidian text-white',
  dark: 'border-b border-white/10 bg-obsidian text-white',
  light: 'border-b border-divider bg-surface-lowest text-foreground',
};

export function AnnouncementBar({ initial }: { initial: AnnouncementSnapshot }) {
  const locale = useLocale();
  const pathname = usePathname();
  const search = useSearchParams();
  const t = useTranslations('site');
  const available = controls.every((key) => t.has(`announcements.${key}`));
  useEffect(() => {
    if (!available)
      console.warn('Announcements hidden: incomplete CMS interface messages', { locale });
  }, [available, locale]);
  if (!available) return null;
  return (
    <PublicQueryProvider key={`${locale}:${pathname}?${search.toString()}`}>
      <AnnouncementInstance
        key={`${locale}:${pathname}?${search.toString()}`}
        initial={initial}
        locale={locale}
      />
    </PublicQueryProvider>
  );
}

function AnnouncementInstance({
  initial,
  locale,
}: {
  initial: AnnouncementSnapshot;
  locale: string;
}) {
  const t = useTranslations('site.announcements');
  const auth = useAuth();
  const [closed, setClosed] = useState(false);
  const announcements = useAnnouncementFeed(initial, locale, closed);
  const [index, setIndex] = useState(0);
  const element = useRef<HTMLElement>(null);
  const announcement = announcements[index % announcements.length];
  useAnnouncementRotation({
    element,
    count: announcements.length,
    activeId: announcement?.id,
    paused: closed,
    advance: () => setIndex((value) => (value + 1) % announcements.length),
  });
  const visible = !closed && Boolean(announcement);
  useEffect(() => {
    const bar = element.current;
    if (!visible || !bar) return () => {};
    const root = bar.ownerDocument.documentElement;
    const updateHeight = () => {
      root.style.setProperty('--announcement-height', `${bar.getBoundingClientRect().height}px`);
    };
    updateHeight();
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateHeight) : null;
    observer?.observe(bar);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--announcement-height');
    };
  }, [visible]);
  if (closed || !announcement) return null;
  const Icon = icons[announcement.icon];
  const messageClass = 'flex min-h-7 min-w-0 items-center gap-2';
  const message = (
    <>
      {Icon && <Icon aria-hidden="true" className="size-4 shrink-0" />}
      <span className="min-w-0 wrap-anywhere">{announcement.message}</span>
    </>
  );
  const controlClass =
    'size-7 min-h-0 shrink-0 rounded-md text-inherit transition-none hover:bg-current/10 hover:text-inherit focus-visible:bg-current/10 focus-visible:text-inherit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current';
  return (
    <ConsoleEntryContext value={!auth.isLogin}>
      <aside
        ref={element}
        aria-label={t('label')}
        className={cn(
          'relative z-40 flex min-h-9 w-full items-center gap-2 px-3 py-0.5 text-sm sm:gap-3 sm:px-6 rtl:flex-row-reverse',
          themes[announcement.theme],
        )}
      >
        <div className="mx-auto flex w-full min-w-0 max-w-[1440px] items-center gap-2 sm:gap-3">
          <div className="flex min-w-0 flex-1 justify-center leading-5">
            {announcement.link ? (
              <PublishedLink
                link={announcement.link}
                aria-label={`${announcement.message} — ${announcement.link.label}`}
                {...(announcement.link.kind === 'external'
                  ? { target: '_blank', rel: 'noopener noreferrer' }
                  : {})}
                className={cn(
                  messageClass,
                  'rounded-md underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current',
                )}
              >
                {message}
                <ArrowUpRight aria-hidden="true" className="size-4 shrink-0 rtl:-scale-x-100" />
              </PublishedLink>
            ) : (
              <span className={messageClass}>{message}</span>
            )}
          </div>
          {announcements.length > 1 && (
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                variant="ghost"
                size="icon"
                className={controlClass}
                aria-label={t('previous')}
                onClick={() =>
                  setIndex((value) => (value + announcements.length - 1) % announcements.length)
                }
              >
                <ChevronLeft aria-hidden="true" className="size-4 rtl:rotate-180" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className={controlClass}
                aria-label={t('next')}
                onClick={() => setIndex((value) => (value + 1) % announcements.length)}
              >
                <ChevronRight aria-hidden="true" className="size-4 rtl:rotate-180" />
              </Button>
            </div>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon"
          className={controlClass}
          aria-label={t('close')}
          onClick={() => setClosed(true)}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </aside>
    </ConsoleEntryContext>
  );
}

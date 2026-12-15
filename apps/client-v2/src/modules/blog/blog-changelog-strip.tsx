'use client';

import { getDocumentationHref } from '../../lib/documentation';
import { useTranslations } from '../../lib/i18n';
import type { PublishedBlogPostSummary } from './blog-contract';

const CHANGELOG_BADGE_TONES = [
  'bg-emerald-500/15 text-emerald-400',
  'bg-sky-500/15 text-sky-400',
  'bg-amber-500/15 text-amber-400',
] as const;

export function BlogChangelogStrip({
  posts,
  locale,
}: {
  posts: readonly PublishedBlogPostSummary[];
  locale: string;
}) {
  const t = useTranslations('blogPage');
  if (posts.length === 0) return null;
  const docsHref = getDocumentationHref(locale);
  return (
    <section
      id="changelog"
      className="relative mt-14 overflow-hidden rounded-[32px] bg-obsidian dark:bg-card p-8 text-white shadow-2xl sm:p-10"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 -left-24 size-96 rounded-full bg-amber-500/10 blur-3xl dark:grayscale"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-24 -bottom-24 size-96 rounded-full bg-sky-500/10 blur-3xl dark:grayscale"
      />
      <div className="relative z-10 flex flex-col justify-between gap-4 border-b border-white/10 pb-8 sm:flex-row sm:items-end">
        <div>
          <div className="font-mono-tabular inline-flex items-center gap-2 text-xs tracking-wider text-amber-400 uppercase dark:text-foreground">
            <span
              className="size-2 animate-pulse rounded-full bg-amber-400 dark:bg-foreground"
              aria-hidden="true"
            />
            <span>{t('changelogEyebrow')}</span>
          </div>
          <h2 className="mt-2 font-heading text-2xl font-bold tracking-tight text-white sm:text-3xl">
            {t('changelogTitle')}
          </h2>
        </div>
        <a
          href={docsHref}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-400 transition-colors hover:text-sky-300 dark:text-brand dark:hover:text-brand-secondary-dim"
        >
          <span>{t('changelogDocsCta')}</span>
          <span aria-hidden="true">↗</span>
        </a>
      </div>
      <div className="relative z-10 divide-y divide-white/10">
        {posts.slice(0, 5).map((post, idx) => {
          const tag = post.tags.find((entry) => entry.title.trim().toLowerCase() !== 'sponsored');
          const badgeLabel = (tag?.title ?? t('changelogFallbackTag')).slice(0, 10).toUpperCase();
          const isoDate = post.publishedAt.slice(0, 10);
          return (
            <div
              key={post.id}
              className="flex flex-col gap-3 py-5 md:flex-row md:items-center md:gap-6"
            >
              <span className="font-mono-tabular w-28 shrink-0 text-xs text-slate-400 dark:text-muted-foreground">
                {isoDate}
              </span>
              <span
                className={`font-mono-tabular inline-flex w-24 shrink-0 items-center justify-center truncate rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${CHANGELOG_BADGE_TONES[idx % CHANGELOG_BADGE_TONES.length]}`}
              >
                {badgeLabel}
              </span>
              <div className="min-w-0 flex-1">
                <span className="text-sm font-semibold text-white">{post.title}</span>
                {post.summary && (
                  <span className="text-sm text-slate-400 dark:text-muted-foreground">
                    {' '}
                    — {post.summary}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

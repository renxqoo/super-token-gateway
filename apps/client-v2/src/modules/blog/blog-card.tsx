'use client';

import { useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';
import type { PublishedBlogPostSummary } from './blog-contract';
import { formatBlogDate, publishedBlogPostHref } from './blog-query';

export interface BlogCardProps {
  post: PublishedBlogPostSummary;
  formattingLocale: string;
  featured?: boolean;
  variant?: 'default' | 'featured' | 'related';
  heading?: 'h2' | 'h3';
}

function tagBadgeTone(title: string) {
  const normalized = title.trim().toLowerCase();
  if (
    normalized.includes('changelog') ||
    normalized.includes('product') ||
    normalized.includes('release')
  ) {
    return 'bg-tertiary-container/30 text-tertiary-dim dark:text-tertiary-container';
  }
  if (normalized.includes('engineering') || normalized.includes('pricing')) {
    return 'bg-surface-container text-on-surface';
  }
  return 'bg-secondary-container text-on-secondary-container';
}

function FeaturedBlogCard({
  post,
  href,
  dateLabel,
  primaryTag,
  heading: Heading,
}: {
  post: PublishedBlogPostSummary;
  href: string;
  dateLabel: string;
  primaryTag?: { title: string };
  heading: 'h2' | 'h3';
}) {
  const t = useTranslations('blogPage');
  const metaParts = [
    dateLabel,
    post.readingTimeMinutes > 0 ? t('readingTime', { minutes: post.readingTimeMinutes }) : '',
  ].filter(Boolean);

  return (
    <article
      data-featured-lead="true"
      className="group grid overflow-hidden rounded-[28px] bg-card shadow-[0_12px_40px_rgba(15,23,42,0.06)] dark:ambient-shadow-lg lg:grid-cols-12"
    >
      <Link
        href={href}
        prefetch={false}
        tabIndex={-1}
        aria-hidden="true"
        className="relative block aspect-[16/10] overflow-hidden bg-obsidian-elevated sm:aspect-auto sm:min-h-[280px] lg:col-span-6 lg:min-h-[420px]"
      >
        {post.cover ? (
          <img
            src={post.cover.url}
            alt={post.cover.decorative ? '' : post.cover.alt || post.title}
            loading="eager"
            decoding="async"
            className="absolute inset-0 size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="dark-bento-glow flex size-full items-end p-8 text-white">
            <span className="font-mono-tabular text-xs tracking-widest text-white/60 uppercase">
              OneAster
            </span>
          </div>
        )}
        <span className="absolute start-5 top-5 inline-flex items-center rounded-full bg-surface-lowest/85 px-3.5 py-1.5 text-xs font-semibold text-foreground backdrop-blur-md">
          {t('featuredBadge')}
          {primaryTag ? ` · ${primaryTag.title}` : ''}
        </span>
      </Link>

      <div className="flex flex-col justify-between gap-6 p-8 sm:p-10 lg:col-span-6">
        <div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            {primaryTag && (
              <span className="inline-flex items-center rounded-full bg-secondary-container px-3 py-1 font-semibold text-on-secondary-container">
                {primaryTag.title}
              </span>
            )}
            {metaParts.length > 0 && (
              <span className="font-mono-tabular text-on-surface-variant">
                {metaParts.join(' · ')}
              </span>
            )}
          </div>

          <Heading className="mt-5 font-heading text-2xl leading-snug font-bold tracking-tight text-foreground sm:text-3xl">
            <Link
              href={href}
              prefetch={false}
              className="transition-colors hover:text-brand-secondary"
            >
              {post.title}
            </Link>
          </Heading>

          {post.summary && (
            <p className="mt-4 line-clamp-3 text-base leading-relaxed text-on-surface-variant">
              {post.summary}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-4">
          <span className="text-sm font-medium text-on-surface-variant">{t('byline')}</span>
          <Link
            href={href}
            prefetch={false}
            className="inline-flex shrink-0 items-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-medium whitespace-nowrap text-primary-foreground transition-all hover:opacity-90 active:scale-95"
          >
            <span>{t('readArticle')}</span>
            <span aria-hidden="true" className="rtl:inline-block rtl:rotate-180">
              →
            </span>
          </Link>
        </div>
      </div>
    </article>
  );
}

function RelatedBlogCard({
  post,
  href,
  primaryTag,
  heading: Heading,
}: {
  post: PublishedBlogPostSummary;
  href: string;
  primaryTag?: { title: string };
  heading: 'h2' | 'h3';
}) {
  const t = useTranslations('blogPage');

  return (
    <article
      data-related-card="true"
      className="group flex h-full flex-col overflow-hidden rounded-[24px] bg-card shadow-[0_10px_36px_rgba(15,23,42,0.05)] transition-all hover:shadow-[0_16px_44px_rgba(15,23,42,0.08)] dark:ambient-shadow"
    >
      <Link
        href={href}
        prefetch={false}
        tabIndex={-1}
        aria-hidden="true"
        className="block h-48 w-full overflow-hidden bg-surface-container"
      >
        {post.cover ? (
          <img
            src={post.cover.url}
            alt={post.cover.decorative ? '' : post.cover.alt || post.title}
            width={post.cover.width ?? undefined}
            height={post.cover.height ?? undefined}
            loading="lazy"
            decoding="async"
            className="size-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="dark-bento-glow flex size-full items-end p-5 text-white">
            <span className="font-mono-tabular text-[11px] tracking-widest text-white/60 uppercase">
              OneAster
            </span>
          </div>
        )}
      </Link>

      <div className="flex flex-1 flex-col justify-between p-6">
        <div>
          {primaryTag && (
            <span className="inline-block rounded-full bg-surface-low px-2.5 py-0.5 text-[11px] font-semibold text-on-surface-variant">
              {primaryTag.title}
            </span>
          )}
          <Heading className="mt-3 font-heading text-lg leading-snug font-bold text-foreground transition-colors group-hover:text-brand-secondary">
            <Link href={href} prefetch={false}>
              {post.title}
            </Link>
          </Heading>
        </div>

        <div className="mt-5">
          <Link
            href={href}
            prefetch={false}
            className="inline-flex items-center gap-1 text-xs font-semibold text-brand-secondary hover:underline"
          >
            <span>{t('readShort')}</span>
            <span aria-hidden="true" className="rtl:inline-block rtl:rotate-180">
              →
            </span>
          </Link>
        </div>
      </div>
    </article>
  );
}

export function BlogCard({
  post,
  formattingLocale,
  featured = false,
  variant,
  heading = 'h2',
}: BlogCardProps) {
  const t = useTranslations('blogPage');
  const href = publishedBlogPostHref(post.slug);
  const dateLabel = formatBlogDate(post.publishedAt, formattingLocale);
  const primaryTag = post.tags.find((tag) => tag.title.trim().toLowerCase() !== 'sponsored');
  const resolvedVariant = variant ?? (featured ? 'featured' : 'default');
  const Heading = heading;

  if (resolvedVariant === 'featured') {
    return (
      <FeaturedBlogCard
        post={post}
        href={href}
        dateLabel={dateLabel}
        primaryTag={primaryTag}
        heading={heading}
      />
    );
  }

  if (resolvedVariant === 'related') {
    return <RelatedBlogCard post={post} href={href} primaryTag={primaryTag} heading={heading} />;
  }

  return (
    <article className="group flex h-full flex-col justify-between overflow-hidden rounded-[24px] bg-card shadow-[0_10px_36px_rgba(15,23,42,0.05)] transition-transform duration-200 hover:-translate-y-0.5 dark:ambient-shadow">
      <div>
        <Link
          href={href}
          prefetch={false}
          tabIndex={-1}
          aria-hidden="true"
          className="relative block h-[180px] w-full overflow-hidden bg-obsidian-elevated"
        >
          {post.cover ? (
            <img
              src={post.cover.url}
              alt={post.cover.decorative ? '' : post.cover.alt || post.title}
              width={post.cover.width ?? undefined}
              height={post.cover.height ?? undefined}
              loading="lazy"
              decoding="async"
              className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            />
          ) : (
            <div className="dark-bento-glow flex size-full items-end p-5 text-white">
              <span className="font-mono-tabular text-[11px] tracking-widest text-white/60 uppercase">
                OneAster
              </span>
            </div>
          )}
        </Link>

        <div className="p-6">
          <div className="flex items-center justify-between gap-2">
            {primaryTag ? (
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${tagBadgeTone(primaryTag.title)}`}
              >
                {primaryTag.title}
              </span>
            ) : (
              <span />
            )}
            {dateLabel && (
              <time
                dateTime={post.publishedAt}
                className="font-mono-tabular text-[11px] text-on-surface-variant"
              >
                {dateLabel}
              </time>
            )}
          </div>

          <Heading className="mt-3.5 font-heading text-lg leading-snug font-bold tracking-tight text-foreground">
            <Link
              href={href}
              prefetch={false}
              className="transition-colors hover:text-brand-secondary"
            >
              {post.title}
            </Link>
          </Heading>

          {post.summary && (
            <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-on-surface-variant">
              {post.summary}
            </p>
          )}
        </div>
      </div>

      <div className="px-6 pt-1 pb-6">
        <Link
          href={href}
          prefetch={false}
          className="inline-flex items-center gap-1 text-sm font-semibold text-brand-secondary hover:underline"
        >
          <span>{t('readShort')}</span>
          <span aria-hidden="true" className="rtl:inline-block rtl:rotate-180">
            →
          </span>
        </Link>
      </div>
    </article>
  );
}

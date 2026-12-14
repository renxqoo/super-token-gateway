'use client';

import { Link2, Share2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { copyText } from '../../lib/copy-text';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';
import { BrandMark } from '../../components/ui/brand-mark';
import { PreviewNotice } from '../cms-model-page';
import type { PublishedBlogPost, PublishedBlogPostSummary } from './blog-contract';
import { BlogCard } from './blog-card';
import { BlogClosingCta } from './blog-closing-cta';
import { BlogPlatformQuickCard } from './blog-featured-model-card';
import { BlogProvider } from './blog-provider';
import { formatBlogDate, publishedBlogHref } from './blog-query';
import { BlogBodyRenderer } from './blog-rich-text-blocks';
import { extractBlogToc } from './blog-toc';
import { BlogTocDesktop, BlogTocMobile } from './blog-toc-nav';
import type { ArticleBlockSlots } from './article-blocks/article-block-contract';

export interface BlogDetailPageProps {
  post: PublishedBlogPost;
  related: readonly PublishedBlogPostSummary[];
  locale: string;
  preview?: boolean;
  structuredData?: string | null;
  articleBlocks?: ArticleBlockSlots;
  sidebarCard?: ReactNode;
}

export function BlogDetailPage(props: BlogDetailPageProps) {
  return (
    <BlogProvider>
      <BlogDetailContent {...props} />
    </BlogProvider>
  );
}

function BlogDetailHeader({
  post,
  dateLabel,
  copiedLink,
  onCopyLink,
  onShare,
}: {
  post: PublishedBlogPost;
  dateLabel: string;
  copiedLink: boolean;
  onCopyLink: () => void;
  onShare: () => void;
}) {
  const t = useTranslations('blogPage');
  const visibleTags = post.tags.filter((tag) => tag.title.trim().toLowerCase() !== 'sponsored');
  const breadcrumbTag = visibleTags.length >= 2 ? visibleTags[0] : undefined;
  const pillTag = visibleTags.length >= 2 ? visibleTags[1] : visibleTags[0];

  return (
    <header>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <nav
          aria-label={t('breadcrumbLabel')}
          className="flex flex-wrap items-center gap-3 text-sm"
        >
          <Link
            href="/blog"
            className="font-medium text-on-surface-variant transition-colors hover:text-foreground"
          >
            {t('title')}
          </Link>
          {breadcrumbTag && (
            <>
              <span aria-hidden="true" className="text-outline-variant">
                /
              </span>
              <Link
                href={publishedBlogHref({ tag: breadcrumbTag.id })}
                className="font-medium text-on-surface-variant transition-colors hover:text-foreground"
              >
                {breadcrumbTag.title}
              </Link>
            </>
          )}
        </nav>

        {pillTag && (
          <Link
            href={publishedBlogHref({ tag: pillTag.id })}
            className="inline-flex items-center rounded-full bg-secondary-container px-3 py-0.5 text-xs font-semibold text-on-secondary-container transition-opacity hover:opacity-90"
          >
            {pillTag.title}
          </Link>
        )}

        {dateLabel && (
          <span className="font-mono-tabular ms-auto text-xs text-on-surface-variant sm:ms-2">
            {dateLabel}
            {post.readingTimeMinutes > 0
              ? ` · ${t('readingTime', { minutes: post.readingTimeMinutes })}`
              : ''}
          </span>
        )}
      </div>

      <h1 className="mt-5 font-heading text-3xl leading-[1.08] font-extrabold tracking-[-0.04em] text-foreground sm:text-5xl lg:text-[52px]">
        {post.title}
      </h1>

      {post.summary && (
        <p className="mt-5 max-w-3xl text-lg leading-relaxed text-on-surface-variant sm:text-xl">
          {post.summary}
        </p>
      )}

      <div className="mt-7 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm">
            <BrandMark tone="dark" className="size-5" />
          </div>
          <div>
            <div className="text-sm font-semibold text-foreground">{t('authorName')}</div>
            <div className="text-xs text-on-surface-variant">{t('authorRole')}</div>
          </div>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onCopyLink}
            className="inline-flex items-center gap-1.5 rounded-full bg-card px-4 py-2 text-xs font-semibold text-foreground shadow-[0_4px_16px_rgba(15,23,42,0.05)] transition-colors hover:bg-surface-low dark:ambient-card"
          >
            <Link2 className="size-3.5" aria-hidden="true" />
            <span>{copiedLink ? t('copiedLink') : t('copyLink')}</span>
          </button>
          <button
            type="button"
            onClick={onShare}
            className="inline-flex items-center gap-1.5 rounded-full bg-card px-4 py-2 text-xs font-semibold text-foreground shadow-[0_4px_16px_rgba(15,23,42,0.05)] transition-colors hover:bg-surface-low dark:ambient-card"
          >
            <Share2 className="size-3.5" aria-hidden="true" />
            <span>{t('share')}</span>
          </button>
        </div>
      </div>
    </header>
  );
}

function useCopyPageLink() {
  const [copiedLink, setCopiedLink] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  async function handleCopyLink() {
    if (typeof window === 'undefined') return;
    const ok = await copyText(window.location.href);
    if (ok && mounted.current) {
      setCopiedLink(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => {
        if (mounted.current) setCopiedLink(false);
      }, 1600);
    }
  }

  return { copiedLink, handleCopyLink };
}

function BlogRelatedSection({
  related,
  formattingLocale,
}: {
  related: readonly PublishedBlogPostSummary[];
  formattingLocale: string;
}) {
  const t = useTranslations('blogPage');
  if (related.length === 0) return null;
  return (
    <section
      aria-labelledby="blog-related-heading"
      className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8"
    >
      <div className="mb-8 flex items-center justify-between gap-4">
        <h2
          id="blog-related-heading"
          className="font-heading text-2xl font-bold tracking-[-0.02em] text-foreground sm:text-3xl"
        >
          {t('relatedTitle')}
        </h2>
        <Link
          href="/blog"
          className="inline-flex items-center gap-1 text-sm font-semibold text-brand-secondary hover:underline"
        >
          <span>{t('viewAllPosts')}</span>
          <span aria-hidden="true" className="rtl:inline-block rtl:rotate-180">
            →
          </span>
        </Link>
      </div>
      <div className="grid grid-cols-1 gap-7 md:grid-cols-3">
        {related.slice(0, 3).map((item) => (
          <BlogCard
            key={item.id}
            post={item}
            formattingLocale={formattingLocale}
            variant="related"
            heading="h3"
          />
        ))}
      </div>
    </section>
  );
}

function BlogDetailContent({
  post,
  related,
  locale,
  preview = false,
  structuredData,
  articleBlocks,
  sidebarCard,
}: BlogDetailPageProps) {
  const t = useTranslations('blogPage');
  const formattingLocale = useFormattingLocale();
  const { headings, headingIds } = extractBlogToc(post.body);
  const dateLabel = formatBlogDate(post.publishedAt, formattingLocale);
  const { copiedLink, handleCopyLink } = useCopyPageLink();
  const visibleTags = post.tags.filter((tag) => tag.title.trim().toLowerCase() !== 'sponsored');

  async function handleShare() {
    if (typeof window === 'undefined') return;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: post.title, url: window.location.href });
        return;
      } catch {
        return;
      }
    }
    await handleCopyLink();
  }

  return (
    <main id="main" className="min-h-[75vh] bg-surface">
      {structuredData ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData }} />
      ) : null}

      <section className="mx-auto max-w-5xl px-4 pt-28 pb-10 sm:px-6 lg:px-8">
        {preview && (
          <div className="mb-6">
            <PreviewNotice />
          </div>
        )}

        <BlogDetailHeader
          post={post}
          dateLabel={dateLabel}
          copiedLink={copiedLink}
          onCopyLink={() => void handleCopyLink()}
          onShare={() => void handleShare()}
        />

        {post.cover && (
          <div className="mt-8 h-[320px] overflow-hidden rounded-[28px] bg-surface-container shadow-[0_16px_48px_rgba(15,23,42,0.08)] sm:h-[460px] dark:ambient-shadow-lg">
            <img
              src={post.cover.url}
              alt={post.cover.decorative ? '' : post.cover.alt || post.title}
              loading="eager"
              decoding="async"
              className="size-full object-cover"
            />
          </div>
        )}
      </section>

      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <BlogTocMobile headings={headings} />
        <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12">
          <aside className="hidden flex-col gap-6 lg:sticky lg:top-24 lg:col-span-3 lg:flex">
            <BlogTocDesktop headings={headings} />
            {sidebarCard ?? <BlogPlatformQuickCard />}
          </aside>

          <article className="min-w-0 rounded-[32px] bg-card p-7 shadow-[0_10px_36px_rgba(15,23,42,0.05)] sm:p-10 md:p-12 dark:ambient-shadow lg:col-span-9">
            <BlogBodyRenderer
              content={post.body}
              headingIds={headingIds}
              locale={locale}
              articleBlocks={articleBlocks}
            />
            <div className="mt-10 flex flex-wrap items-center justify-between gap-4 border-t border-divider pt-7">
              <div className="flex flex-wrap items-center gap-2">
                {visibleTags.map((tag) => (
                  <Link
                    key={tag.id}
                    href={publishedBlogHref({ tag: tag.id })}
                    className="rounded-full bg-surface-low px-3 py-1 text-xs font-medium text-on-surface-variant transition-colors hover:bg-surface-container hover:text-foreground"
                  >
                    #{tag.title.replace(/\s+/g, '')}
                  </Link>
                ))}
              </div>
              <Link
                href="/blog"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-secondary hover:underline"
              >
                <span aria-hidden="true" className="rtl:inline-block rtl:rotate-180">
                  ←
                </span>
                <span>{t('backToBlog')}</span>
              </Link>
            </div>
          </article>
        </div>
      </div>

      <BlogRelatedSection related={related} formattingLocale={formattingLocale} />

      <BlogClosingCta variant="detail" />
    </main>
  );
}

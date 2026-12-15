import { Link } from '../../lib/navigation';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { PublishedLink } from '../site';
import type { PublicHome } from './published-home-contract';

export interface HomeNewsArticle {
  id: string;
  slug: string;
  title: string;
  summary: string;
  tag: string | null;
  publishedAt: string;
  coverUrl: string | null;
  coverAlt: string;
  href: string;
}

function formatMonthYear(iso: string, locale: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(locale, {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  } catch {
    return iso.slice(0, 7);
  }
}

export function HomeNews({
  posts,
  locale,
  news,
}: {
  posts: readonly HomeNewsArticle[];
  locale: string;
  news: PublicHome['news'];
}) {
  const t = useTranslations('homeDisplay');
  if (posts.length === 0) return null;
  const shown = posts.slice(0, 4);

  return (
    <section className="mx-auto max-w-[1192px] px-6 py-16" id="blog">
      <div className="mb-10 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h2 className="mb-2 font-heading text-[32px] leading-[1.15] font-bold tracking-[-0.03em] text-[#0B0E14] sm:text-[38px] dark:text-foreground">
            {news.title}
          </h2>

          <p className="text-[15px] text-pretty text-[#475569] dark:text-muted-foreground">
            {news.description}
          </p>
        </div>
        {news.moreLink && (
          <PublishedLink
            link={news.moreLink}
            className="shrink-0 text-[14px] font-semibold text-brand-teal hover:underline"
          >
            {news.moreLink.label} <span className="inline-block rtl:rotate-180">→</span>
          </PublishedLink>
        )}
      </div>

      <div
        className={cn(
          'grid grid-cols-1 gap-5',
          shown.length === 2 && 'sm:grid-cols-2',
          shown.length === 3 && 'sm:grid-cols-2 lg:grid-cols-3',
          shown.length >= 4 && 'sm:grid-cols-2 lg:grid-cols-4',
        )}
      >
        {shown.map((post) => {
          const dateLabel = formatMonthYear(post.publishedAt, locale);
          const metaParts = [post.tag, dateLabel].filter(Boolean).join(' · ');
          return (
            <article
              key={post.id}
              className="group flex flex-col justify-between overflow-hidden rounded-[26px] bg-white shadow-[0_10px_36px_rgba(15,23,42,0.05)] transition-transform duration-200 hover:-translate-y-0.5 dark:bg-card dark:shadow-[0_12px_36px_rgba(0,0,0,0.36)]"
            >
              <div>
                <div
                  className={cn(
                    'w-full overflow-hidden bg-surface-low',
                    shown.length <= 2 ? 'aspect-video max-h-56' : 'h-40',
                  )}
                >
                  {post.coverUrl ? (
                    <img
                      src={post.coverUrl}
                      alt={post.coverAlt}
                      loading="lazy"
                      decoding="async"
                      className="size-full object-cover transition-transform duration-500 group-hover:scale-105"
                    />
                  ) : (
                    <div
                      aria-hidden="true"
                      className="size-full bg-[radial-gradient(circle_at_75%_25%,rgba(14,116,144,0.22),transparent_65%),linear-gradient(135deg,#eef2f6_0%,#dfe6ec_100%)] dark:[background:var(--dark-bento-glow)]"
                    />
                  )}
                </div>
                <div className="p-5">
                  <p className="font-mono-tabular mb-2 text-[11px] text-[#64748B] dark:text-muted-foreground">
                    {metaParts}
                  </p>
                  <h3 className="font-heading mb-2 line-clamp-2 text-[16px] leading-[1.35] font-bold text-[#0B0E14] transition-colors group-hover:text-[#0E7490] dark:text-foreground dark:group-hover:text-brand-secondary-dim">
                    <Link href={post.href}>{post.title}</Link>
                  </h3>
                  <p className="line-clamp-2 text-[13px] leading-[1.5] text-[#475569] dark:text-muted-foreground">
                    {post.summary}
                  </p>
                </div>
              </div>
              <div className="px-5 pb-5">
                <Link
                  href={post.href}
                  className="text-[13px] font-semibold text-brand-teal hover:underline"
                >
                  {t('article')}{' '}
                  <span aria-hidden="true" className="inline-block rtl:rotate-180">
                    →
                  </span>
                </Link>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

'use client';

import { useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';
import { PublishedLink } from '../site';

export function BlogClosingCta({
  variant,
  featuredModelName,
}: {
  variant: 'list' | 'detail';
  featuredModelName?: string;
}) {
  const t = useTranslations('blogPage');

  if (variant === 'detail') {
    const title = featuredModelName
      ? t('detailCtaModelTitle', { model: featuredModelName })
      : t('detailCtaTitle');
    return (
      <section className="relative overflow-hidden bg-[#0B0E14] text-white dark:bg-footer-background">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 left-1/4 size-96 rounded-full bg-[#0EA5E9]/15 dark:bg-white/5 blur-[120px]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 right-1/4 size-96 rounded-full bg-[#F59E0B]/15 dark:bg-white/5 blur-[120px]"
        />
        <div className="relative z-10 mx-auto max-w-5xl border-b border-white/10 px-4 pt-20 pb-16 text-center sm:px-6 lg:px-8">
          <h2 className="font-heading text-3xl leading-tight font-extrabold tracking-[-0.03em] text-white sm:text-4xl lg:text-[42px]">
            {title}
          </h2>
          <p className="mx-auto mt-4 max-w-2xl text-base text-[#94A3B8] dark:text-on-surface-variant">
            {t('detailCtaDescription')}
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3.5">
            <PublishedLink
              link={{
                kind: 'action',
                action: 'console',
                section: 'keys',
                label: t('getApiKey'),
              }}
              className="inline-flex items-center rounded-full bg-white px-6 py-3 text-sm font-semibold text-[#0B0D12] transition-colors hover:bg-slate-100 dark:text-primary-foreground dark:hover:bg-primary-hover"
            >
              {t('getApiKey')}
            </PublishedLink>
            <Link
              href="/create"
              className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/15"
            >
              <span>{t('exploreCreativeHub')}</span>
              <span aria-hidden="true" className="rtl:inline-block rtl:rotate-180">
                →
              </span>
            </Link>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="relative overflow-hidden bg-[#0B0E14] text-white dark:bg-footer-background">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-1/2 h-48 w-[720px] -translate-x-1/2 bg-gradient-to-r from-amber-500/10 via-sky-500/10 to-teal-500/10 blur-3xl dark:grayscale"
      />
      <div className="relative z-10 mx-auto max-w-7xl px-6 sm:px-8">
        <div className="mx-auto max-w-2xl border-b border-white/10 pt-20 pb-16 text-center">
          <h2 className="font-heading text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
            {t('listCtaTitle')}
          </h2>
          <p className="mt-3 text-sm text-slate-400 dark:text-on-surface-variant sm:text-base">
            {t('listCtaDescription')}
          </p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <PublishedLink
              link={{
                kind: 'action',
                action: 'console',
                section: 'keys',
                label: t('getApiKey'),
              }}
              className="inline-flex items-center gap-2 rounded-full bg-white px-6 py-3 text-sm font-semibold text-[#0B0D12] transition-all hover:bg-slate-100 dark:text-primary-foreground dark:hover:bg-primary-hover active:scale-95"
            >
              <span>{t('getApiKey')}</span>
              <span aria-hidden="true" className="rtl:inline-block rtl:rotate-180">
                →
              </span>
            </PublishedLink>
            <Link
              href="/models"
              className="inline-flex items-center gap-2 rounded-full bg-white/10 px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-white/15"
            >
              {t('exploreModels')}
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

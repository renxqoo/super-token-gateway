'use client';

import { Suspense, use, type ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';

import { createTranslator, useMessages } from 'next-intl';
import { useFormattingLocale } from '../../lib/i18n';
import { PublishedLink } from '../site';
import type { PublicHome } from './published-home-contract';
import { HeroVideoBackdrop } from './home-hero-backdrop';

function splitHeroTitle({ title, accent }: PublicHome['hero']): [string, string] {
  return accent ? [title.slice(0, -accent.length), accent] : [title, ''];
}
function ModelCount({ total }: { total: Promise<number | null> }) {
  const t = createTranslator({
    locale: useFormattingLocale(),
    messages: useMessages(),
    namespace: 'homeDisplay',
  });
  const count = use(total);
  if (!count || count < 0) return null;
  return (
    <div className="inline-flex max-w-full items-center gap-2 rounded-full bg-white/85 px-3.5 py-1.5 text-xs font-medium text-[#0B0E14] shadow-[0_4px_16px_rgba(15,23,42,0.06)] ring-1 ring-white backdrop-blur-md dark:bg-obsidian-elevated/85 dark:text-foreground dark:ring-white/10">
      <span className="size-2 shrink-0 rounded-full bg-brand-amber" aria-hidden="true" />
      <span className="text-balance">{t('modelCount', { count })}</span>
    </div>
  );
}

export function HomeHero({
  hero,
  dock,
  modelTotal,
}: {
  hero: PublicHome['hero'];
  dock?: ReactNode;
  modelTotal?: Promise<number | null>;
}) {
  const [leadTitle, accentTitle] = splitHeroTitle(hero);
  const { primaryLink: primary, secondaryLink: secondary, background } = hero;
  return (
    <section
      aria-labelledby="home-title"
      aria-busy={false}
      className="relative w-full overflow-hidden pt-16 lg:flex lg:min-h-[calc(100dvh-var(--announcement-height,0px))] lg:flex-col lg:justify-center"
    >
      {background && !background.video ? (
        <img
          src={background.url}
          alt=""
          className="pointer-events-none absolute inset-0 size-full object-cover dark:opacity-30"
        />
      ) : (
        background?.poster && (
          <HeroVideoBackdrop
            key={background?.url}
            src={background.url}
            poster={background.poster}
          />
        )
      )}

      <div className="relative z-10 mx-auto w-full max-w-[848px] px-4 pt-9 pb-8 text-center sm:px-6 sm:pt-14 sm:pb-10">
        <div className="mb-5 flex min-h-8 items-center justify-center sm:mb-6">
          {modelTotal && (
            <Suspense fallback={null}>
              <ModelCount total={modelTotal} />
            </Suspense>
          )}
        </div>

        <h1
          id="home-title"
          aria-label={hero.title}
          className="mx-auto mb-5 font-heading text-[clamp(2rem,10.8vw,2.75rem)] leading-[1.06] font-extrabold tracking-[-0.04em] [font-optical-sizing:none] text-balance wrap-anywhere text-[#0B0E14] sm:text-[58px] sm:text-pretty dark:text-foreground"
        >
          {leadTitle}
          {accentTitle ? (
            <span className="text-brand-teal [&:lang(zh)]:inline-block [&:lang(zh)]:text-balance">
              {accentTitle}
            </span>
          ) : null}
        </h1>

        <p className="mx-auto mb-7 max-w-[650px] text-[16px] leading-[1.6] [font-optical-sizing:none] font-medium text-balance wrap-anywhere text-[#1E293B] sm:mb-8 sm:text-[17px] dark:text-white/80">
          {hero.description}
        </p>

        <div className="flex flex-wrap items-center justify-center gap-2.5 sm:gap-3.5">
          <PublishedLink
            link={primary}
            className="inline-flex items-center gap-2 rounded-full bg-[#0B0E14] px-4 py-3 text-[13px] leading-[1.5] font-semibold wrap-anywhere text-white shadow-[0_12px_28px_rgba(11,14,20,0.22)] transition-all hover:bg-[#1E293B] active:scale-[0.98] sm:px-6 sm:text-[14px] dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary-hover"
          >
            <span>{primary.label}</span>
            <ArrowRight className="size-4 shrink-0 rtl:rotate-180" aria-hidden="true" />
          </PublishedLink>
          <PublishedLink
            link={secondary}
            className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-3 text-[13px] leading-[1.5] font-semibold wrap-anywhere text-[#0B0E14] shadow-[0_8px_24px_rgba(15,23,42,0.08)] transition-all hover:bg-slate-50 sm:px-6 sm:text-[14px] dark:bg-surface-low dark:text-foreground dark:hover:bg-surface-container"
          />
        </div>
      </div>

      {dock && <div className="relative z-10 mx-auto w-full max-w-[1160px] px-4 pb-12">{dock}</div>}
    </section>
  );
}

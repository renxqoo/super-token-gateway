'use client';

import type { ReactNode } from 'react';
import { Minus, Plus, ReceiptText, ShieldCheck, Users } from 'lucide-react';
import { ContentRichText } from '../../components/content';
import { useLocale, useTranslations } from '../../lib/i18n';
import { getDocumentationHref } from '../../lib/documentation';
import { PublishedLink } from '../site';
import type { PublicHome } from '../home';
import { PricingProvider, usePricingMaxDiscount } from './pricing-provider';

const GUARDRAIL_CARDS = [
  {
    key: 'budget',
    titleKey: 'guardrailBudgetTitle',
    bodyKey: 'guardrailBudgetBody',
    iconClass:
      'mb-5 flex size-10 items-center justify-center rounded-full bg-tertiary-container/15 text-tertiary-container',
    Icon: ShieldCheck,
  },
  {
    key: 'team',
    titleKey: 'guardrailTeamTitle',
    bodyKey: 'guardrailTeamBody',
    iconClass:
      'mb-5 flex size-10 items-center justify-center rounded-full bg-brand-secondary/25 text-[#c9e6ff] dark:text-foreground',
    Icon: Users,
  },
  {
    key: 'ledger',
    titleKey: 'guardrailLedgerTitle',
    bodyKey: 'guardrailLedgerBody',
    iconClass: 'mb-5 flex size-10 items-center justify-center rounded-full bg-white/10 text-white',
    Icon: ReceiptText,
  },
] as const;

export function PricingPage({
  children,
  home,
  initialMaxDiscount = null,
}: {
  children: ReactNode;
  home: PublicHome | null;
  initialMaxDiscount?: string | null;
}) {
  return (
    <PricingProvider initialMaxDiscount={initialMaxDiscount}>
      <PricingContent home={home}>{children}</PricingContent>
    </PricingProvider>
  );
}

function PricingHeroBadge() {
  const t = useTranslations('pricingPage');
  const maxDiscount = usePricingMaxDiscount();
  return (
    <div className="mb-7 inline-flex items-center gap-2 rounded-full bg-surface-lowest px-4 py-1.5 text-xs font-medium text-on-surface-variant shadow-[0_10px_36px_rgba(15,23,42,0.05)] dark:bg-card dark:shadow-[0_12px_36px_rgba(0,0,0,0.36)]">
      <span className="size-2 rounded-full bg-brand-secondary" aria-hidden="true" />
      <span>{maxDiscount ? t('badgeWithSavings', { percent: maxDiscount }) : t('badge')}</span>
    </div>
  );
}

function PricingGuardrailsBand() {
  const t = useTranslations('pricingPage');
  return (
    <section
      aria-labelledby="pricing-control-title"
      className="relative overflow-hidden bg-[#0c0f10] dark:bg-surface-dim px-6 py-20 text-white"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 -left-24 size-[480px] rounded-full opacity-20 blur-3xl dark:grayscale"
        style={{ background: 'radial-gradient(circle, #fea619 0%, transparent 70%)' }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-24 -bottom-24 size-[520px] rounded-full opacity-25 blur-3xl dark:grayscale"
        style={{ background: 'radial-gradient(circle, #006592 0%, transparent 70%)' }}
      />
      <div className="relative mx-auto max-w-7xl">
        <div className="mb-12 max-w-2xl">
          <p className="font-mono-tabular mb-3 text-[11px] font-semibold tracking-[0.12em] text-tertiary-container uppercase">
            {t('controlEyebrow')}
          </p>
          <h2
            id="pricing-control-title"
            className="font-heading text-3xl font-extrabold tracking-[-0.03em] text-white sm:text-4xl"
          >
            {t('controlTitle')}
          </h2>
        </div>
        <ul className="grid grid-cols-1 gap-6 md:grid-cols-3">
          {GUARDRAIL_CARDS.map(({ key, titleKey, bodyKey, iconClass, Icon }) => (
            <li key={key} className="rounded-2xl bg-white/[0.05] p-7 backdrop-blur-md">
              <span className={iconClass}>
                <Icon aria-hidden="true" className="size-5" />
              </span>
              <h3 className="font-heading mb-2 text-lg font-bold text-white">{t(titleKey)}</h3>
              <p className="text-sm leading-relaxed text-[#9b9d9f] dark:text-on-surface-variant">
                {t(bodyKey)}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function PricingFaqSection({ items }: { items: NonNullable<PublicHome>['faq']['items'] }) {
  const t = useTranslations('pricingPage');
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="pricing-faq-title" className="px-6 py-20">
      <div className="mx-auto max-w-7xl">
        <h2
          id="pricing-faq-title"
          className="mb-8 font-heading text-3xl font-extrabold tracking-[-0.03em] text-foreground sm:text-4xl"
        >
          {t('faqTitle')}
        </h2>
        <div
          data-faq-list
          className="overflow-hidden rounded-[28px] bg-surface-lowest shadow-[0_10px_36px_rgba(15,23,42,0.05)] divide-y divide-surface-low dark:bg-card dark:divide-divider dark:shadow-[0_12px_36px_rgba(0,0,0,0.36)]"
        >
          {items.map((item, idx) => (
            <details key={item.id} open={idx === 0} className="group">
              <summary className="flex w-full cursor-pointer list-none items-center justify-between gap-4 px-6 py-6 text-start transition-colors hover:bg-surface-low/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-8 [&::-webkit-details-marker]:hidden">
                <span className="flex items-center gap-5">
                  <span className="font-mono-tabular w-5 shrink-0 text-xs font-semibold text-outline">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <span className="font-heading text-base font-semibold text-foreground sm:text-lg">
                    {item.question}
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-low text-foreground"
                >
                  <Plus className="size-4 group-open:hidden" />
                  <Minus className="hidden size-4 group-open:block" />
                </span>
              </summary>
              <div className="px-6 pb-6 ps-16 text-sm leading-relaxed text-on-surface-variant sm:px-8 sm:ps-[72px] [&_p:first-child]:mt-0 [&_p:last-child]:mb-0">
                <ContentRichText content={item.answer} />
              </div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function PricingClosingSection({ locale }: { locale: string }) {
  const t = useTranslations('pricingPage');
  return (
    <section
      aria-labelledby="pricing-closing-title"
      className="relative overflow-hidden bg-[#0B0E14] text-white dark:bg-footer-background"
    >
      <div className="mx-auto max-w-7xl border-b border-white/10 px-6 pt-20 pb-16 text-center">
        <h2
          id="pricing-closing-title"
          className="mx-auto mb-6 max-w-2xl font-heading text-3xl font-extrabold tracking-[-0.03em] text-white sm:text-4xl"
        >
          {t('closingTitle')}
        </h2>
        <div className="flex flex-wrap items-center justify-center gap-3.5">
          <PublishedLink
            link={{ kind: 'action', action: 'console', section: 'keys', label: t('start') }}
            className="inline-flex items-center gap-1.5 rounded-full bg-white px-6 py-3 text-sm font-semibold text-[#0c0f10] dark:text-primary-foreground transition-all hover:opacity-90 active:scale-[0.98]"
          >
            <span>{t('start')}</span>
            <span aria-hidden="true">→</span>
          </PublishedLink>
          <a
            href={getDocumentationHref(locale)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center rounded-full bg-white/10 px-6 py-3 text-sm font-semibold text-white transition-all hover:bg-white/15"
          >
            {t('docs')}
          </a>
        </div>
      </div>
    </section>
  );
}

function PricingContent({ children, home }: { children: ReactNode; home: PublicHome | null }) {
  const t = useTranslations('pricingPage');
  const locale = useLocale();
  return (
    <main id="main" className="relative overflow-x-clip bg-surface">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[420px] opacity-60 dark:opacity-20 dark:grayscale"
        style={{
          background:
            'radial-gradient(ellipse 70% 55% at 50% 0%, rgba(201, 230, 255, 0.75) 0%, rgba(254, 166, 25, 0.08) 45%, rgba(248, 249, 251, 0) 100%)',
        }}
      />
      <section aria-labelledby="pricing-page-title" className="relative z-10 px-6 pt-32 pb-14">
        <div className="mx-auto max-w-4xl text-center">
          <PricingHeroBadge />
          <h1
            id="pricing-page-title"
            className="mb-6 font-heading text-4xl leading-[1.06] font-extrabold tracking-[-0.04em] text-foreground sm:text-5xl lg:text-[60px]"
          >
            <span>{t('title')} </span>
            <span className="text-brand-secondary">{t('accent')}</span>
          </h1>
          <p className="mx-auto mb-9 max-w-2xl text-base leading-relaxed text-on-surface-variant sm:text-lg">
            {t('description')}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3.5">
            <PublishedLink
              link={{ kind: 'action', action: 'console', section: 'keys', label: t('start') }}
              className="inline-flex items-center gap-1.5 rounded-full bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:opacity-90 active:scale-[0.98]"
            >
              <span>{t('start')}</span>
              <span aria-hidden="true">→</span>
            </PublishedLink>
            <a
              href="#rate-directory"
              className="inline-flex items-center gap-1.5 rounded-full bg-surface-lowest px-6 py-3 text-sm font-semibold text-foreground shadow-[0_10px_36px_rgba(15,23,42,0.05)] transition-all hover:bg-surface-low active:scale-[0.98] dark:bg-card dark:hover:bg-surface-low"
            >
              <span>{t('browse')}</span>
              <span aria-hidden="true">↓</span>
            </a>
          </div>
        </div>
      </section>

      <div id="model-rates" className="relative z-10 px-6">
        <div className="mx-auto max-w-7xl">{children}</div>
      </div>

      <PricingGuardrailsBand />

      {home && <PricingFaqSection items={home.faq.items} />}

      <PricingClosingSection locale={locale} />
    </main>
  );
}

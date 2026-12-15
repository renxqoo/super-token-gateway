'use client';

import { useSyncExternalStore, useState, type ReactNode } from 'react';
import { useTranslations } from '../../../lib/i18n';
import Link from 'next/link';
import { localizedPath } from '../../../lib/localized-path';
import { copyText } from '../../../lib/copy-text';
import { ArrowRight, Check, Copy } from 'lucide-react';
import { Icon } from '../../../components/ui/icon';
import { cn } from '../../../lib/cn';
import type { PublishedModelKind } from '../published-model-contract';
import { safePublishedCatalogHref } from './published-catalog-navigation';

function subscribe(onChange: () => void) {
  window.addEventListener('popstate', onChange);
  return () => window.removeEventListener('popstate', onChange);
}

function HeroBreadcrumb({
  locale,
  back,
  developer,
  currentCrumb,
  t,
}: {
  locale: string;
  back: string;
  developer?: string;
  currentCrumb?: string;
  t: ReturnType<typeof useTranslations<'modelDetail'>>;
}) {
  return (
    <nav
      aria-label={t('breadcrumb')}
      className="relative mb-5 flex min-w-0 flex-wrap items-center gap-2 text-xs font-medium text-white/60"
    >
      <Link
        href={localizedPath(locale, back)}
        className="inline-flex min-h-5 items-center gap-1 rounded-sm transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Icon name="chevron-left" className="rtl:rotate-180 [&_svg]:size-3.5" />
        {t('backToCatalog')}
      </Link>
      {developer && (
        <>
          <span aria-hidden="true">/</span>
          <span>{developer}</span>
        </>
      )}
      {currentCrumb && (
        <>
          <span aria-hidden="true">/</span>
          <span aria-current="page" className="text-white">
            {currentCrumb}
          </span>
        </>
      )}
    </nav>
  );
}

function HeroIdentityBlock({
  kind,
  modelId,
  badge,
  heading,
  metadata,
}: {
  kind: PublishedModelKind;
  modelId: string;
  badge?: ReactNode;
  heading?: ReactNode;
  metadata?: ReactNode;
}) {
  if (kind === 'audio') {
    return (
      <>
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          {badge}
          <CopyModelId modelId={modelId} />
          {metadata && <span className="font-mono-tabular text-xs text-white/50">{metadata}</span>}
        </div>
        <div className="mt-4">{heading}</div>
      </>
    );
  }
  if (kind === 'video') {
    return (
      <>
        {badge}
        <div className="mt-3.5 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2.5">
          {heading}
          <CopyModelId modelId={modelId} accent="sky" />
          {metadata && <span className="font-mono-tabular text-xs text-white/50">{metadata}</span>}
        </div>
      </>
    );
  }
  return (
    <>
      {badge}
      <div className="mt-3.5">{heading}</div>
      <div className="mt-3.5 flex min-w-0 flex-wrap items-center gap-3">
        <CopyModelId modelId={modelId} />
        {metadata && <span className="font-mono-tabular text-xs text-white/50">{metadata}</span>}
      </div>
    </>
  );
}

export function PublishedModelActions({
  model,
  locale,
  kind = 'text',
  catalogHref = '/models',
  category,
  developer,
  modelName,
  price,
  badge,
  heading,
  summary,
  metadata,
  variants,
  action,
  primaryAction,
  ecosystemAction,
  children,
}: {
  model: { modelId: string };
  locale: string;
  kind?: PublishedModelKind;
  catalogHref?: string;
  category?: string;
  developer?: string;
  modelName?: string;
  price?: ReactNode;
  badge?: ReactNode;
  heading?: ReactNode;
  summary?: ReactNode;
  metadata?: ReactNode;
  variants?: ReactNode;
  action?: { href: string; label: string };
  primaryAction?: { href: string; label: string };
  ecosystemAction?: { href: string; label: string };
  children?: ReactNode;
}) {
  const t = useTranslations('modelDetail');
  const back = useSyncExternalStore(
    subscribe,
    () => {
      const values = new URLSearchParams(window.location.search).getAll('catalog');
      return values.length === 1
        ? safePublishedCatalogHref(values[0])
        : safePublishedCatalogHref(catalogHref);
    },
    () => safePublishedCatalogHref(catalogHref),
  );
  const hasActions = Boolean(primaryAction ?? action ?? ecosystemAction);

  return (
    <header className="model-detail-header relative">
      <div className="grid min-w-0 items-start gap-8 lg:grid-cols-12 lg:gap-10">
        <div className="min-w-0 lg:col-span-7">
          <HeroBreadcrumb
            locale={locale}
            back={back}
            developer={developer}
            currentCrumb={modelName ?? category}
            t={t}
          />
          <HeroIdentityBlock
            kind={kind}
            modelId={model.modelId}
            badge={badge}
            heading={heading}
            metadata={metadata}
          />
          {summary && (
            <div
              data-model-introduction
              className={cn(
                'mt-5 max-w-2xl text-base leading-relaxed text-white/80 sm:text-lg',
                kind === 'text' && 'max-w-xl',
              )}
            >
              {summary}
            </div>
          )}
          {variants}
          {children}
          {hasActions && (
            <div className="mt-8 flex flex-wrap items-center gap-3">
              {primaryAction && <HeroAction {...primaryAction} primary />}
              {action && <HeroAction {...action} />}
              {ecosystemAction && (
                <Link
                  href={localizedPath(locale, ecosystemAction.href)}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white/12 px-6 py-3 text-sm font-semibold text-white backdrop-blur-md transition-colors hover:bg-white/20"
                >
                  {ecosystemAction.label}
                </Link>
              )}
            </div>
          )}
        </div>
        {price && (
          <div data-model-hero-price className="min-w-0 lg:col-span-5 lg:mt-2">
            {price}
          </div>
        )}
      </div>
    </header>
  );
}

function HeroAction({
  href,
  label,
  primary = false,
}: {
  href: string;
  label: string;
  primary?: boolean;
}) {
  return (
    <a
      href={href}
      className={cn(
        'inline-flex min-h-11 max-w-full items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        primary
          ? 'bg-white text-obsidian shadow-lg hover:scale-[1.02] hover:bg-white/95 active:scale-95'
          : 'bg-white/12 text-white backdrop-blur-md hover:bg-white/20',
      )}
    >
      <span className="min-w-0 wrap-anywhere">{label}</span>
      {primary && <ArrowRight aria-hidden="true" className="size-4 shrink-0 rtl:rotate-180" />}
    </a>
  );
}

function CopyModelId({
  modelId,
  accent = 'neutral',
}: {
  modelId: string;
  accent?: 'neutral' | 'sky';
}) {
  const t = useTranslations('modelDetail');
  const notice = useTranslations('demo');
  const [copied, setCopied] = useState<boolean | null>(null);

  async function copy() {
    try {
      setCopied(await copyText(modelId));
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="min-w-0">
      <button
        type="button"
        className={cn(
          'inline-flex max-w-full items-center gap-2 rounded-full bg-white/10 px-3.5 py-1.5 backdrop-blur-md transition-colors hover:bg-white/18 focus-visible:outline-2 focus-visible:outline-ring',
          accent === 'sky' ? 'text-secondary-fixed-dim' : 'text-white/90',
        )}
        onClick={() => void copy()}
        aria-label={t('copyId')}
      >
        <code
          dir="ltr"
          className="font-mono-tabular min-w-0 text-xs select-text wrap-anywhere"
          translate="no"
        >
          {modelId}
        </code>
        {copied ? (
          <Check className="size-3.5 shrink-0 text-emerald-300" aria-hidden="true" />
        ) : (
          <Copy className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
        )}
      </button>
      {copied !== null && (
        <p role="status" className="sr-only">
          {copied ? notice('copySuccess') : notice('copyFailure')}
        </p>
      )}
    </div>
  );
}

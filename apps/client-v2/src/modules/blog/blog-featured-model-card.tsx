'use client';

import { useEffect, useRef, useState } from 'react';
import { copyText } from '../../lib/copy-text';
import { useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';

export interface BlogFeaturedModelSummary {
  modelId: string;
  displayName: string;
  priceLabel?: string;
  referencePriceLabel?: string;
  discountLabel?: string;
}

export function BlogPlatformQuickCard() {
  const t = useTranslations('blogPage');
  return (
    <div className="rounded-[24px] bg-card p-5 shadow-[0_8px_28px_rgba(15,23,42,0.05)] dark:ambient-card">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono-tabular text-[10px] font-semibold tracking-wider text-on-surface-variant uppercase">
          {t('platformCardEyebrow')}
        </span>
        <span className="font-mono-tabular inline-flex items-center rounded-full bg-savings-surface px-2.5 py-0.5 text-xs font-semibold text-savings-foreground">
          {t('platformCardBadge')}
        </span>
      </div>
      <h3 className="mt-3 font-heading text-lg font-bold text-foreground">
        {t('platformCardTitle')}
      </h3>
      <div className="font-mono-tabular mt-1 text-xs text-on-surface-variant">
        api.oneaster.ai/v1
      </div>
      <p className="mt-3 text-xs leading-relaxed text-on-surface-variant">
        {t('platformCardDescription')}
      </p>
      <div className="mt-5 flex flex-col gap-2">
        <Link
          href="/models"
          className="inline-flex w-full items-center justify-center gap-1 rounded-full bg-primary px-4 py-2.5 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90"
        >
          <span>{t('exploreModelLibrary')}</span>
          <span aria-hidden="true" className="rtl:inline-block rtl:rotate-180">
            →
          </span>
        </Link>
        <Link
          href="/pricing"
          className="inline-flex w-full items-center justify-center rounded-full bg-surface-low px-4 py-2 text-xs font-semibold text-foreground transition-colors hover:bg-surface-container"
        >
          {t('compareLivePricing')}
        </Link>
      </div>
    </div>
  );
}

export function BlogFeaturedModelCard({ model }: { model: BlogFeaturedModelSummary }) {
  const t = useTranslations('blogPage');
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopyModelId() {
    const ok = await copyText(model.modelId);
    if (!ok || !mountedRef.current) return;
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (mountedRef.current) setCopied(false);
    }, 1600);
  }

  return (
    <div
      data-featured-model-card="true"
      className="rounded-[24px] bg-card p-5 shadow-[0_8px_28px_rgba(15,23,42,0.05)] dark:ambient-card"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono-tabular text-[10px] font-semibold tracking-wider text-on-surface-variant uppercase">
          {t('featuredModelEyebrow')}
        </span>
        {model.discountLabel && (
          <span className="font-mono-tabular inline-flex items-center rounded-full bg-savings-surface px-2.5 py-0.5 text-xs font-semibold text-savings-foreground">
            {model.discountLabel}
          </span>
        )}
      </div>
      <h3 className="mt-3 font-heading text-lg font-bold text-foreground">{model.displayName}</h3>
      <div className="font-mono-tabular mt-1 text-xs break-all text-on-surface-variant">
        {model.modelId}
      </div>
      {model.priceLabel && (
        <div className="mt-4 flex flex-wrap items-baseline gap-2">
          <span className="font-mono-tabular text-xl font-bold text-foreground">
            {model.priceLabel}
          </span>
          {model.referencePriceLabel && (
            <span className="font-mono-tabular text-xs text-on-surface-variant line-through">
              {model.referencePriceLabel}
            </span>
          )}
        </div>
      )}
      <div className="mt-5 flex flex-col gap-2">
        <Link
          href="/create"
          className="inline-flex w-full items-center justify-center gap-1 rounded-full bg-primary px-4 py-2.5 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90"
        >
          <span>{t('tryCreativeHub')}</span>
          <span aria-hidden="true" className="rtl:inline-block rtl:rotate-180">
            →
          </span>
        </Link>
        <button
          type="button"
          onClick={() => void handleCopyModelId()}
          className="inline-flex w-full items-center justify-center rounded-full bg-surface-low px-4 py-2 text-xs font-semibold text-foreground transition-colors hover:bg-surface-container"
        >
          {copied ? t('copiedLink') : t('copyModelId')}
        </button>
      </div>
    </div>
  );
}

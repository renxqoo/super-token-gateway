'use client';

import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { localizedPath } from '../../../lib/localized-path';
import { useTranslations } from '../../../lib/i18n';
import { cn } from '../../../lib/cn';
import type { PublishedModelCard } from '../published-model-contract';
import { canTryModel, type CoreModelPricing } from '../public-model-pricing-contract';
import { CatalogCardFrame } from './catalog-card-frame';
import { CatalogDirectoryPriceView, CatalogDiscountBadge } from './catalog-directory-price-view';
import type { CatalogModelPreview } from './catalog-model-preview';

function hashModelTone(value: string) {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) % 97;
  }
  return hash % 2 === 0;
}

function AudioWaveformMedia({ modelId }: { modelId: string }) {
  const altTone = hashModelTone(modelId);
  const bars = [
    { h: 'h-5', a: 'bg-secondary-fixed-dim/40', b: 'bg-indigo-400/40' },
    { h: 'h-9', a: 'bg-secondary-fixed-dim/60', b: 'bg-indigo-400/60' },
    { h: 'h-14', a: 'bg-secondary-fixed-dim/85', b: 'bg-indigo-300/85' },
    { h: 'h-8', a: 'bg-secondary-fixed-dim/70', b: 'bg-indigo-400/70' },
    { h: 'h-16', a: 'bg-secondary-container', b: 'bg-indigo-200' },
    { h: 'h-11', a: 'bg-secondary-fixed-dim/90', b: 'bg-indigo-300/90' },
    { h: 'h-6', a: 'bg-secondary-fixed-dim/60', b: 'bg-indigo-400/60' },
    { h: 'h-12', a: 'bg-secondary-fixed-dim/80', b: 'bg-indigo-300/80' },
    { h: 'h-7', a: 'bg-secondary-fixed-dim/50', b: 'bg-indigo-400/50' },
    { h: 'h-4', a: 'bg-secondary-fixed-dim/35', b: 'bg-indigo-400/35' },
  ];
  return (
    <div className="relative flex size-full items-center justify-center overflow-hidden bg-[#0C0F10] dark:grayscale">
      <div
        className={cn(
          'absolute inset-0 bg-gradient-to-br',
          altTone
            ? 'from-[#004463] via-[#0C0F10] to-[#005980]/60'
            : 'from-indigo-950 via-[#0C0F10] to-[#005980]/40',
        )}
      />
      <div
        className={cn(
          'absolute top-1/2 size-40 -translate-y-1/2 rounded-full blur-2xl',
          altTone ? 'start-1/3 bg-[#AADAFF]/25' : 'end-1/4 bg-indigo-500/20',
        )}
      />
      <div
        className="relative flex h-full w-full items-center justify-center gap-1.5 px-8"
        aria-hidden="true"
      >
        {bars.map((bar, idx) => (
          <span key={idx} className={cn('w-1.5 rounded-full', bar.h, altTone ? bar.a : bar.b)} />
        ))}
      </div>
    </div>
  );
}

function cardPicture(model: PublishedModelCard, preview: CatalogModelPreview | null) {
  const url = preview?.mediaType === 'image' ? preview.url : preview?.posterUrl;
  const candidates = [url && preview ? { url, alt: preview.alt } : null, model.cover];
  const cover = candidates.find(
    (asset) => asset && asset.url !== model.logo?.url && asset.url !== model.developerLogo?.url,
  );
  return { image: cover ?? candidates[0] ?? model.cover, isLogo: !cover };
}

function ProductCardMedia({
  model,
  preview,
  priority,
}: {
  model: PublishedModelCard;
  preview: CatalogModelPreview | null;
  priority: boolean;
}) {
  const { modelKind: kind, modelId } = model;
  const { image, isLogo } = cardPicture(model, preview);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (image && failedUrl !== image.url) {
    return (
      <img
        src={image.url}
        alt={image.alt || model.name}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        onError={() => setFailedUrl(image.url)}
        className={
          isLogo
            ? 'absolute inset-0 m-auto size-20 rounded-2xl bg-white object-contain p-2 shadow-sm'
            : 'size-full object-cover transition-transform duration-500 group-hover/product:scale-105'
        }
      />
    );
  }
  if (kind === 'audio') {
    return <AudioWaveformMedia modelId={modelId} />;
  }
  let endpointPath = '/v1/chat/completions';
  let statusTag = 'stream: true';
  let accentClass = 'from-[#10B981] to-[#0EA5E9]';
  if (kind === 'video') {
    endpointPath = '/v1/videos/generations';
    statusTag = 'async: task_id';
    accentClass = 'from-[#F59E0B] to-[#0EA5E9]';
  } else if (kind === 'image') {
    endpointPath = '/v1/images/generations';
    statusTag = 'output: png / webp';
    accentClass = 'from-[#0EA5E9] to-[#34D399]';
  }
  return (
    <div
      aria-hidden="true"
      className="relative flex size-full flex-col justify-end overflow-hidden bg-[#0B0E14] dark:bg-surface-dim p-5 text-white"
    >
      <div className="pointer-events-none absolute -top-12 -end-8 size-44 rounded-full bg-[#0E7490]/30 dark:bg-white/10 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-10 -start-6 size-36 rounded-full bg-[#F59E0B]/18 dark:bg-white/5 blur-3xl" />
      <div className="relative z-10 space-y-2.5">
        <div className="font-mono-tabular text-[11px] text-slate-300 dark:text-on-surface-variant">
          POST {endpointPath}
        </div>
        <div className="font-mono-tabular flex items-center justify-between gap-2 text-[11px]">
          <span className="shrink-0 text-[#34D399]">{statusTag}</span>
          <span className="truncate text-brand-amber">{modelId}</span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className={cn(
              'h-full w-3/4 rounded-full bg-gradient-to-r dark:from-muted-foreground dark:to-foreground',
              accentClass,
            )}
          />
        </div>
      </div>
    </div>
  );
}

function ProductSourceBadge({ preview }: { preview: CatalogModelPreview | null }) {
  if (!preview?.sourceUrl) return null;
  const label = preview.sourceLabel ?? preview.alt;
  return (
    <a
      href={preview.sourceUrl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      title={label}
      className="absolute start-3.5 top-[148px] grid size-6 place-items-center rounded-full bg-obsidian/75 text-white opacity-0 transition-opacity focus-visible:opacity-100 group-hover/product:opacity-100"
    >
      <ArrowUpRight aria-hidden="true" className="size-3" />
    </a>
  );
}

function resolveProductPricing(
  price: CoreModelPricing | undefined,
  kind: string,
  pricingUnavailable: boolean,
) {
  const displayPrice = price?.pricingStatus === 'available' ? price.directoryPrice : null;
  const unconfirmed =
    pricingUnavailable || (kind === 'video' && price?.pricingStatus === 'unavailable');
  return { displayPrice, unconfirmed };
}

export function CatalogProductCard({
  model,
  href,
  locale,
  price,
  pricingUnavailable = false,
  preview,
  priority,
}: {
  model: PublishedModelCard;
  href: string;
  locale: string;
  price: CoreModelPricing | undefined;
  pricingUnavailable?: boolean;
  preview: CatalogModelPreview | null;
  priority: boolean;
}) {
  const t = useTranslations('catalog');
  const labels = useTranslations('homeDisplay');
  const kind = model.modelKind;
  const { displayPrice, unconfirmed } = resolveProductPricing(price, kind, pricingUnavailable);
  const category = model.category.name ?? t(`publishedCategories.${kind}`);

  return (
    <CatalogCardFrame className="group/product relative flex flex-col overflow-hidden p-0">
      <a
        href={localizedPath(locale, href)}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t('viewDetails', { model: model.name })}
        className="flex h-full min-w-0 flex-col rounded-2xl outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-ring"
      >
        <div className="relative aspect-video w-full overflow-hidden bg-surface-container dark:bg-obsidian-elevated">
          <ProductCardMedia model={model} preview={preview} priority={priority} />
          <span className="font-mono-tabular absolute start-3 top-3 rounded-full bg-[#0C0F10]/70 px-2.5 py-1 text-[10px] font-semibold tracking-wider text-white uppercase backdrop-blur-md">
            {category}
          </span>
          {displayPrice?.discount ? (
            <span className="absolute end-3 top-3">
              <CatalogDiscountBadge value={displayPrice} />
            </span>
          ) : null}
        </div>

        <div className="flex flex-1 flex-col justify-between gap-4 p-5">
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <h2 className="line-clamp-1 font-heading text-lg font-bold tracking-tight text-on-surface transition-colors group-hover/product:text-brand-secondary dark:text-foreground dark:group-hover/product:text-brand-sky">
                <bdi>{model.name}</bdi>
              </h2>
              <span className="shrink-0 text-xs font-medium text-on-surface-variant">
                {model.developer}
              </span>
            </div>
            <p className="font-mono-tabular mb-2.5 truncate text-[11px] text-on-surface-variant/80">
              {model.modelId}
            </p>
            <p className="line-clamp-2 text-sm leading-relaxed text-on-surface-variant">
              {model.summary}
            </p>
          </div>
          <div className="flex items-center justify-between gap-3 pt-2">
            <div className="font-mono-tabular min-w-0 text-sm font-bold text-on-surface dark:text-foreground">
              <CatalogDirectoryPriceView
                value={displayPrice}
                variant="card"
                unconfirmed={unconfirmed}
              />
            </div>
            <span className="inline-flex shrink-0 items-center rounded-full bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground transition-all group-hover/product:opacity-90 active:scale-95">
              {canTryModel({
                modelId: model.modelId,
                modelKind: model.modelKind,
                price,
                priceUnavailable: pricingUnavailable,
              })
                ? labels('tryModel')
                : t('view')}{' '}
              →
            </span>
          </div>
        </div>
      </a>

      <ProductSourceBadge preview={preview} />
    </CatalogCardFrame>
  );
}

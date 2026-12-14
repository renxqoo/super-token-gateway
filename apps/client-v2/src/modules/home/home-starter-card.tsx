'use client';

import { Image, Play, Video } from 'lucide-react';
import { useTranslations } from '../../lib/i18n';
import { ModelCoverLogo } from '../models/home';
import { cn } from '../../lib/cn';
import type { HomeCatalogModel } from './home-catalog-contract';
import { HomeCatalogPrice } from './home-catalog-price';

function discountPercentOf(model: HomeCatalogModel): number | null {
  const raw = model.price?.directoryPrice?.discount;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  if (raw > 1) return null;
  const pct = raw * 100;
  return Math.round(pct * 10) / 10;
}

function TextStreamVisual({ model }: { model: HomeCatalogModel }) {
  return (
    <div className="flex size-full flex-col justify-between bg-[#0B0E14] dark:bg-obsidian-elevated p-3.5 text-start">
      <div className="font-mono-tabular my-auto space-y-1.5 text-[11px]">
        <div className="truncate text-slate-300 dark:text-on-surface-variant">
          {model.developer}
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="shrink-0 text-[#34D399]">›</span>
          <span className="truncate text-brand-amber">{model.slug}</span>
        </div>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
        <div className="h-full w-4/5 rounded-full bg-gradient-to-r from-[#10B981] to-[#0EA5E9] dark:from-muted-foreground dark:to-foreground" />
      </div>
    </div>
  );
}

function AudioStreamVisual({ index }: { index: number }) {
  const heights =
    index % 2 === 0
      ? ['h-4', 'h-9', 'h-6', 'h-12', 'h-7', 'h-10', 'h-5', 'h-8', 'h-4']
      : ['h-5', 'h-10', 'h-7', 'h-11', 'h-6', 'h-9', 'h-8', 'h-5', 'h-4'];
  return (
    <div className="flex size-full flex-col justify-between bg-[#0B0E14] dark:bg-obsidian-elevated p-3.5">
      <div aria-hidden="true" className="my-auto flex items-center justify-center gap-1.5 py-2">
        {heights.map((h, i) => (
          <span
            key={i}
            className={cn(
              'w-1.5 rounded-full',
              h,
              i % 3 === 0
                ? 'bg-[#34D399] dark:bg-foreground'
                : 'bg-[#38BDF8]/85 dark:bg-muted-foreground',
            )}
          />
        ))}
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
        <div className="h-full w-2/3 rounded-full bg-gradient-to-r from-[#0E7490] to-[#34D399] dark:from-muted-foreground dark:to-foreground" />
      </div>
    </div>
  );
}

function CardMediaSurface({ model, index }: { model: HomeCatalogModel; index: number }) {
  const isText = model.medium === 'text' || model.medium === 'embedding';
  if (model.preview?.url) {
    return (
      <div
        role="img"
        aria-label={model.preview.alt || model.name}
        style={{ backgroundImage: `url("${model.preview.url}")` }}
        className="relative size-full bg-cover bg-center transition-transform duration-500 group-hover:scale-105 inert:hidden"
      >
        {isText && model.developerLogo && <ModelCoverLogo logo={model.developerLogo} />}
      </div>
    );
  }
  if (isText) return <TextStreamVisual model={model} />;
  if (model.medium === 'audio') return <AudioStreamVisual index={index} />;
  const isVideo = model.medium === 'video';
  const Icon = isVideo ? Video : Image;
  return (
    <div
      aria-hidden="true"
      className={cn(
        'relative grid size-full place-items-center overflow-hidden text-white dark:[background:var(--dark-bento-glow)]',
        isVideo
          ? 'bg-[radial-gradient(ellipse_at_5%_95%,#157e91,transparent_60%),radial-gradient(ellipse_at_80%_-10%,#67c6d1,transparent_62%),linear-gradient(135deg,#092235,#123f50)]'
          : 'bg-[radial-gradient(ellipse_at_5%_100%,#f7b775,transparent_66%),radial-gradient(ellipse_at_90%_0%,#7696ca,transparent_70%),linear-gradient(135deg,#a05256,#4b3a64)]',
      )}
    >
      <span className="absolute h-[185%] w-[42%] rotate-45 rounded-[50%] bg-gradient-to-r from-white/5 to-white/25 ring-1 ring-white/15" />
      <span className="absolute h-[205%] w-[62%] rotate-45 rounded-[50%] ring-1 ring-white/20" />
      {model.developerLogo ? (
        <ModelCoverLogo logo={model.developerLogo} />
      ) : (
        <Icon className="relative size-10 stroke-[1.5] drop-shadow" />
      )}
    </div>
  );
}

export function StarterShowcaseCard({
  model,
  index,
  pricePending = false,
}: {
  model: HomeCatalogModel;
  index: number;
  pricePending?: boolean;
}) {
  const discount = discountPercentOf(model);
  const isVideo = model.medium === 'video';
  const lightDiscount = Boolean(model.preview?.url) || isVideo || model.medium === 'image';

  return (
    <li
      data-starter-model={model.slug}
      className="group flex min-w-0 flex-col overflow-hidden rounded-2xl bg-[#F8FAFC] shadow-[0_4px_20px_rgba(15,23,42,0.04)] transition-[translate,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_30px_rgba(15,23,42,0.08)] dark:bg-card"
    >
      <a href={model.href} className="flex flex-1 flex-col outline-offset-2">
        <div className="relative h-40 w-full overflow-hidden bg-[#0B0E14] dark:bg-obsidian-elevated">
          <CardMediaSurface model={model} index={index} />
          {discount !== null && (
            <span
              className={cn(
                'font-mono-tabular absolute top-3 end-3 rounded-full px-2 py-0.5 text-[11px] font-semibold',
                lightDiscount ? 'bg-[#ECFDF5] text-[#047857]' : 'bg-[#052E24] text-[#34D399]',
              )}
            >
              -{discount.toFixed(1)}%
            </span>
          )}
          {isVideo && model.preview?.url && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="flex size-10 items-center justify-center rounded-full bg-white/25 text-white backdrop-blur-md ring-1 ring-white/50">
                <Play className="size-4 fill-current" aria-hidden="true" />
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-1 flex-col justify-between bg-white p-4 dark:bg-card">
          <div>
            <div className="font-mono-tabular mb-1 truncate text-[10px] font-semibold tracking-wider text-[#64748B] uppercase dark:text-muted-foreground">
              {model.developer}
            </div>
            <h3 className="font-heading truncate text-[15px] font-bold text-[#0B0E14] transition-colors group-hover:text-[#0E7490] dark:text-foreground dark:group-hover:text-brand-secondary-dim">
              {model.name}
            </h3>
            {model.summary && (
              <p className="mt-0.5 line-clamp-3 text-[12px] wrap-anywhere text-[#475569] dark:text-muted-foreground">
                {model.summary}
              </p>
            )}
          </div>

          <div className="mt-3 flex flex-col gap-3 border-t border-slate-100 pt-2.5 dark:border-divider">
            <HomeCatalogPrice price={model.price} pending={pricePending} />
            <ModelAction />
          </div>
        </div>
      </a>
    </li>
  );
}

function ModelAction() {
  const site = useTranslations('site');
  return (
    <span className="rounded-full bg-white px-2.5 py-2 text-center text-[12px] font-semibold text-[#0B0E14] ring-1 ring-slate-200 transition-colors group-hover:bg-slate-50 dark:bg-surface-low dark:text-foreground dark:ring-white/15 dark:group-hover:bg-surface-container">
      {site('explore')}{' '}
      <span aria-hidden="true" className="inline-block rtl:rotate-180">
        →
      </span>
    </span>
  );
}

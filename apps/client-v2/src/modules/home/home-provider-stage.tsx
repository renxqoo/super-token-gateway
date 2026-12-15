'use client';

import { useDirection } from '@base-ui/react/direction-provider';
import { useState, type KeyboardEvent } from 'react';
import { PublishedLink } from '../site';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import { cn } from '../../lib/cn';
import type { HomeCatalogModel } from './home-catalog-contract';
import type { PublicHome } from './published-home-contract';
import { HomeRateUnit } from './home-catalog-price';
import { extractCompactRate } from './home-price-helpers';
import { resolveStageSlot, type ProviderGroup, type StageSlot } from './home-provider-stage-model';
import './animation/provider-stage.css';

function formatProviderHeadline(group: ProviderGroup) {
  const [first, second] = group.models;
  if (!first) return group.provider;
  if (second) {
    const combined = `${first.name} & ${second.name}`;
    if (combined.length <= 32) return combined;
  }
  return first.name;
}

function PeekOverlay({
  group,
  align,
  formattingLocale,
  onSelect,
}: {
  group: ProviderGroup;
  align: 'start' | 'end';
  formattingLocale: string;
  onSelect: () => void;
}) {
  const [leadModel] = group.models;
  const labels = useTranslations('homeDisplay');
  const rate = leadModel ? extractCompactRate(leadModel.price, formattingLocale) : null;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-label={labels('showProvider', { provider: group.provider })}
      className={cn(
        'provider-stage-peek-content absolute inset-y-0 z-30 hidden w-[calc(var(--stage-peek)/var(--stage-scale))] cursor-pointer flex-col justify-between gap-4 px-6 py-7 text-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white lg:flex',
        align === 'end' ? 'end-0' : 'start-0',
      )}
    >
      <span className="block w-full">
        <span className="font-mono-tabular mb-2 block wrap-anywhere text-xs text-slate-300 dark:text-on-surface-variant">
          {group.provider}
        </span>
        <span className="font-heading line-clamp-2 text-[20px] leading-snug font-bold wrap-anywhere text-white">
          {leadModel?.name ?? group.provider}
        </span>
      </span>
      {rate && (
        <span className="flex w-full flex-wrap items-center gap-2.5">
          {rate.discountPercent ? (
            <span
              dir="ltr"
              className="font-mono-tabular rounded-full bg-[#052E24] px-2.5 py-1 text-xs font-semibold text-[#34D399]"
            >
              -{rate.discountPercent.toFixed(1)}%
            </span>
          ) : null}
          <span className="font-mono-tabular text-[13px] wrap-anywhere text-slate-200 dark:text-on-surface">
            <bdi dir="ltr">{rate.amount}</bdi> <HomeRateUnit unit={rate.unit} />
          </span>
        </span>
      )}
    </button>
  );
}

function SubCardMetric({
  model,
  formattingLocale,
}: {
  model: HomeCatalogModel;
  formattingLocale: string;
}) {
  const rate = extractCompactRate(model.price, formattingLocale);
  const t = useTranslations('homeUi.catalog');
  if (rate?.discountPercent) {
    return (
      <span className="font-mono-tabular inline-block rounded-full bg-[#052E24] px-2 py-0.5 text-[10px] font-semibold text-[#34D399]">
        -{rate.discountPercent.toFixed(1)}%
      </span>
    );
  }
  if (rate) {
    return (
      <span className="flex flex-wrap gap-x-1 text-[10.5px] wrap-anywhere text-slate-300 dark:text-on-surface-variant">
        <bdi className="font-mono-tabular" dir="ltr">
          {rate.amount}
        </bdi>
        <span>
          <HomeRateUnit unit={rate.unit} />
        </span>
      </span>
    );
  }
  return (
    <span className="font-mono-tabular block truncate text-[11px] text-slate-400 dark:text-muted-foreground capitalize">
      {t(model.medium === 'embedding' ? 'text' : model.medium)}
    </span>
  );
}

function ActiveSubCards({
  models,
  formattingLocale,
  interactive,
}: {
  models: readonly HomeCatalogModel[];
  formattingLocale: string;
  interactive: boolean;
}) {
  return (
    <div
      className={cn(
        'grid gap-2.5',
        models.length === 1 && 'grid-cols-1',
        models.length === 2 && 'grid-cols-2',
        models.length >= 3 && 'grid-cols-1 sm:grid-cols-3',
      )}
    >
      {models.map((model) => (
        <a
          key={model.slug}
          href={model.href}
          tabIndex={interactive ? undefined : -1}
          className="min-w-0 rounded-xl bg-white/5 p-3 transition-colors hover:bg-white/10 lg:px-2.5"
        >
          <p className="mb-1.5 line-clamp-2 text-xs font-semibold wrap-anywhere text-white">
            {model.name}
          </p>
          <SubCardMetric model={model} formattingLocale={formattingLocale} />
        </a>
      ))}
    </div>
  );
}

function ProviderDeckCard({
  group,
  slot,
  formattingLocale,
  onSelect,
  artwork,
}: {
  group: ProviderGroup;
  slot: StageSlot;
  formattingLocale: string;
  onSelect: () => void;
  artwork?: string;
}) {
  const isActive = slot === 'active';
  const isPeek = slot === 'prev' || slot === 'next';
  const visibleModels = group.models.slice(0, 3);
  const headline = formatProviderHeadline(group);
  const description = group.summary;

  return (
    <div
      data-slot={slot}
      aria-hidden={!isActive && !isPeek}
      className={cn(
        'provider-stage-card col-start-1 row-start-1 w-full min-w-0 justify-self-center overflow-hidden text-white lg:w-[65%]',
        isActive
          ? 'rounded-[28px] bg-[#0B0E14] dark:bg-card shadow-[0_24px_64px_rgba(15,23,42,0.22)]'
          : 'rounded-[26px] bg-[#12161F] dark:bg-surface-low shadow-xl',
      )}
    >
      {isPeek && (
        <PeekOverlay
          group={group}
          align={slot === 'next' ? 'end' : 'start'}
          formattingLocale={formattingLocale}
          onSelect={onSelect}
        />
      )}

      <div
        className="provider-stage-active-content relative z-10 flex h-full flex-col md:flex-row"
        aria-hidden={!isActive}
      >
        <div className="flex min-w-0 flex-1 flex-col justify-between gap-5 bg-[#0B0E14] dark:bg-card p-5 sm:p-8 md:has-[+div]:w-[56%] md:has-[+div]:flex-none lg:py-6 lg:ps-7 lg:pe-5">
          <div>
            <span className="font-mono-tabular mb-2 block truncate text-[11px] font-semibold tracking-wider text-brand-amber uppercase">
              {group.provider}
            </span>

            <h3 className="mb-2 text-balance wrap-anywhere font-heading text-[22px] leading-tight font-bold text-white sm:text-[26px] lg:text-[clamp(22px,2.15cqw,26px)]">
              {headline}
            </h3>
            {description && (
              <p className="mb-5 line-clamp-2 text-[13px] leading-[1.55] text-slate-300 dark:text-on-surface-variant">
                {description}
              </p>
            )}

            <ActiveSubCards
              models={visibleModels}
              formattingLocale={formattingLocale}
              interactive={isActive}
            />
          </div>

          {(group.primaryLink ?? group.secondaryLink) && (
            <div className="flex flex-wrap items-center gap-3 text-[13px] wrap-anywhere lg:gap-2 lg:text-xs">
              {group.primaryLink && (
                <PublishedLink
                  link={group.primaryLink}
                  tabIndex={isActive ? undefined : -1}
                  className="rounded-full bg-white px-5 py-2.5 font-semibold text-[#0B0E14] transition-colors hover:bg-slate-100 dark:text-primary-foreground dark:hover:bg-primary-hover lg:px-3.5"
                >
                  {group.primaryLink.label}{' '}
                  <span aria-hidden="true" className="inline-block rtl:rotate-180">
                    →
                  </span>
                </PublishedLink>
              )}
              {group.secondaryLink && (
                <PublishedLink
                  link={group.secondaryLink}
                  tabIndex={isActive ? undefined : -1}
                  className="rounded-full bg-white/10 px-5 py-2.5 font-medium text-white transition-colors hover:bg-white/15 lg:px-3.5"
                />
              )}
            </div>
          )}
        </div>

        {artwork && (
          <div className="relative hidden overflow-hidden bg-[#0B0E14] dark:bg-card md:block md:w-[44%]">
            <img
              src={artwork}
              alt=""
              loading="lazy"
              className="provider-stage-bg pointer-events-none absolute inset-0 size-full object-cover"
            />
          </div>
        )}
      </div>
    </div>
  );
}

export function HomeProviderStage({
  groups,
  providers,
}: {
  groups: ProviderGroup[];
  providers: NonNullable<PublicHome['providers']>;
}) {
  const direction = useDirection();
  const formattingLocale = useFormattingLocale();
  const [activeIndex, setActiveIndex] = useState(0);
  if (groups.length === 0) return null;

  const safeIndex = activeIndex % groups.length;
  const goPrev = () => setActiveIndex((safeIndex - 1 + groups.length) % groups.length);
  const goNext = () => setActiveIndex((safeIndex + 1) % groups.length);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (groups.length <= 1) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    if (event.key === (direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight')) goNext();
    else goPrev();
  }

  return (
    <section className="mx-auto max-w-[1192px] overflow-x-clip px-6 py-20" id="providers">
      <div className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <h2 className="font-heading text-[32px] leading-[1.15] font-bold tracking-[-0.03em] text-[#0B0E14] sm:text-[38px] dark:text-foreground">
          {providers.title}
        </h2>
        {providers.allModelsLink && (
          <PublishedLink
            link={providers.allModelsLink}
            className="shrink-0 text-[14px] font-semibold text-brand-teal hover:underline"
          >
            {providers.allModelsLink.label}{' '}
            <span aria-hidden="true" className="inline-block rtl:rotate-180">
              →
            </span>
          </PublishedLink>
        )}
      </div>

      <div className="mb-10 flex justify-center">
        <div className="inline-flex flex-wrap items-center justify-center gap-1 rounded-[24px] sm:rounded-full bg-white p-1.5 shadow-[0_6px_24px_rgba(15,23,42,0.05)] dark:bg-card">
          {groups.map((group, idx) => (
            <button
              key={group.id}
              type="button"
              aria-pressed={idx === safeIndex}
              onClick={() => setActiveIndex(idx)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[13px] transition-all duration-300',
                idx === safeIndex
                  ? 'bg-[#0B0E14] font-semibold text-white dark:bg-primary dark:text-primary-foreground'
                  : 'font-medium text-[#475569] hover:text-[#0B0E14] dark:text-muted-foreground dark:hover:text-foreground',
              )}
            >
              {idx === safeIndex && (
                <span
                  className="size-1.5 rounded-full bg-brand-amber dark:bg-primary-foreground"
                  aria-hidden="true"
                />
              )}
              <span>{group.provider}</span>
            </button>
          ))}
        </div>
      </div>

      <div
        onKeyDown={handleKeyDown}
        className="@container relative grid w-full grid-cols-1 md:min-h-[390px]"
      >
        {groups.map((group, idx) => (
          <ProviderDeckCard
            key={group.id}
            group={group}
            artwork={providers.artwork?.url}
            slot={resolveStageSlot(idx, safeIndex, groups.length)}
            formattingLocale={formattingLocale}
            onSelect={() => setActiveIndex(idx)}
          />
        ))}
      </div>
    </section>
  );
}

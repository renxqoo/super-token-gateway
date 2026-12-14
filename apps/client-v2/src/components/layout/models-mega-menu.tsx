'use client';

import { Popover } from '@base-ui/react/popover';
import { queryOptions, useQueries } from '@tanstack/react-query';
import {
  ArrowRight,
  ArrowUpRight,
  CloudOff,
  PackageOpen,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { useState, type RefObject } from 'react';
import { cn } from '../../lib/cn';
import { useFormatter, useFormattingLocale, useLocale, useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';
import { runQueryRead, usePublicQueryClient } from '../../lib/query';
import { Button } from '../ui/button';
import { ButtonLink } from '../ui/button-link';
import { usePublishedSite } from '../../modules/site';
import { EndpointPill } from '../ui/endpoint-pill';
import { Skeleton } from '../ui/skeleton';
import {
  MEGA_MENU_MODALITIES,
  parseMegaMenuCatalog,
  type MegaMenuModel,
  type ModalityKey,
} from './models-mega-menu-data';
import { MegaMenuRail } from './models-mega-menu-rail';
import { useHeaderLabels } from './site-header-labels';

const previewLimit = 6;

function menuQuery(category: ModalityKey, locale: string, formattingLocale: string) {
  const params = new URLSearchParams({ locale, limit: String(previewLimit) });
  if (category !== 'directory') params.set('category', category);
  return queryOptions({
    queryKey: ['public', 'models', 'menu', locale, formattingLocale, category],
    staleTime: 30000,
    queryFn: ({ signal }) =>
      runQueryRead(
        async (readSignal) => {
          const response = await fetch(`/api/content-models?${params}`, { signal: readSignal });
          if (!response.ok) throw new Error('catalog_unavailable');
          return parseMegaMenuCatalog(await response.json(), formattingLocale);
        },
        { signal, retry: false },
      ),
  });
}

function useMegaMenuCatalog(modality: ModalityKey) {
  const locale = useLocale();
  const formattingLocale = useFormattingLocale();
  const client = usePublicQueryClient();
  const queries = [menuQuery('directory', locale, formattingLocale)];
  if (modality !== 'directory') queries.push(menuQuery(modality, locale, formattingLocale));
  const [directory, filtered] = useQueries({ queries }, client);

  return {
    active: filtered ?? directory,
    counts: directory.data
      ? { ...directory.data.counts, directory: directory.data.total }
      : undefined,
  };
}

function ModelThumbnail({ model, count }: { model: MegaMenuModel; count: number }) {
  const [failedCover, setFailedCover] = useState(false);
  const [failedLogo, setFailedLogo] = useState(false);
  const cover = failedCover ? null : model.coverUrl;
  const image = cover ?? (failedLogo ? null : model.logoUrl);
  return (
    <span
      className={cn(
        'relative grid min-h-[84px] shrink-0 place-items-center self-stretch overflow-hidden rounded-[10px] bg-surface-low',
        !cover && image && 'bg-surface-subtle dark:bg-surface-low',
        count === 1 && 'w-[48%]',
        count === 2 && 'h-44',
        count > 2 && count <= 4 && 'w-[36%]',
        count > 4 && 'w-[88px] xl:w-32 2xl:w-36',
      )}
    >
      {image ? (
        <img
          key={image}
          src={image}
          alt=""
          decoding="async"
          onError={() => (cover ? setFailedCover(true) : setFailedLogo(true))}
          className={cn(
            cover
              ? 'absolute inset-0 size-full object-cover motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-105'
              : 'size-14 rounded-xl bg-white object-contain p-1.5',
            !cover && count <= 2 && 'size-20',
          )}
        />
      ) : (
        <Sparkles className="size-6 text-muted-foreground" aria-hidden="true" />
      )}
    </span>
  );
}

function ModelPrice({ model }: { model: MegaMenuModel }) {
  const format = useFormatter();
  if (!model.priceText) return null;
  return (
    <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
      <span
        dir="ltr"
        className="font-mono-tabular text-[13px] leading-5 font-medium text-foreground wrap-anywhere"
      >
        {model.priceText}
      </span>
      {model.discountPercent !== null && model.discountPercent > 0 && (
        <span className="rounded-full bg-savings-surface px-2 text-[11px] leading-5 font-semibold text-savings-foreground tabular-nums">
          {format.number(-model.discountPercent / 100, {
            style: 'percent',
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          })}
        </span>
      )}
    </span>
  );
}

function ModelCard({
  model,
  count,
  onClose,
}: {
  model: MegaMenuModel;
  count: number;
  onClose: () => void;
}) {
  return (
    <Link
      href={`/models/${model.slug}`}
      onClick={onClose}
      className={cn(
        'group flex min-w-0 items-center gap-3 rounded-2xl border border-border bg-card p-2.5 hover:border-border-strong hover:shadow-ambient focus-visible:border-border-strong motion-safe:transition-[border-color,box-shadow] xl:gap-4',
        count === 1 && 'col-span-full pe-6 xl:gap-7',
        count === 2 && 'flex-col items-stretch',
        count > 2 && 'pe-3.5 xl:pe-4',
      )}
    >
      <ModelThumbnail key={model.coverUrl ?? model.logoUrl} model={model} count={count} />
      <span className={cn('min-w-0 flex-1', count === 2 && 'px-2 pb-1')}>
        <span className="flex items-center justify-between gap-1.5">
          <bdi
            className={cn(
              'truncate text-[15px] leading-5 font-semibold tracking-tight text-foreground xl:text-base',
              count <= 2 && 'text-lg leading-6 xl:text-lg/6',
            )}
            title={model.name}
          >
            {model.name}
          </bdi>
          <ArrowUpRight
            className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground motion-safe:transition-transform motion-safe:group-hover:-translate-y-0.5 rtl:-rotate-90"
            aria-hidden="true"
          />
        </span>
        <span className="mt-1 block truncate text-[13px] leading-5 text-on-surface-variant">
          {model.developer && <bdi>{model.developer}</bdi>}
          {model.developer && model.categoryName && ' · '}
          <span className="capitalize">{model.categoryName}</span>
        </span>
        {count <= 2 && model.summary && (
          <span
            className={cn(
              'mt-2 line-clamp-2 text-sm leading-5 text-on-surface wrap-anywhere',
              count === 1 && 'mt-4 line-clamp-4',
            )}
          >
            {model.summary}
          </span>
        )}
        <ModelPrice model={model} />
      </span>
    </Link>
  );
}

function MegaMenuGrid({
  models,
  loading,
  onRetry,
  onClose,
}: {
  models?: MegaMenuModel[];
  loading: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const t = useTranslations('site.contentFeedback');
  const unavailable = !models;
  const StateIcon = unavailable ? CloudOff : PackageOpen;
  const visibleModels = models?.slice(0, previewLimit) ?? [];
  return (
    <div className="grid min-h-[342px] auto-rows-fr grid-cols-2 gap-3" aria-busy={loading}>
      {loading &&
        Array.from({ length: previewLimit }, (_, index) => (
          <div
            key={index}
            className="flex items-center gap-4 rounded-2xl border border-border bg-card p-2.5"
            aria-hidden="true"
          >
            <Skeleton className="h-[84px] w-[88px] xl:w-32 2xl:w-36" />
            <div className="flex-1 space-y-3">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
        ))}
      {visibleModels.map((model) => (
        <ModelCard key={model.slug} model={model} count={visibleModels.length} onClose={onClose} />
      ))}
      {!loading && visibleModels.length === 0 && (
        <div className="col-span-full flex flex-col items-center justify-center gap-4 rounded-2xl bg-surface-subtle p-6 text-center">
          <StateIcon className="size-7 text-muted-foreground" aria-hidden="true" />
          <p role="status" className="text-sm font-medium text-foreground">
            {t(unavailable ? 'unavailableTitle' : 'emptyTitle')}
          </p>
          {unavailable ? (
            <Button size="sm" onClick={onRetry}>
              <RefreshCw aria-hidden="true" />
              {t('retry')}
            </Button>
          ) : (
            <ButtonLink href="/models" onClick={onClose} size="sm">
              {t('browseModels')}
              <ArrowRight className="rtl:rotate-180" aria-hidden="true" />
            </ButtonLink>
          )}
        </div>
      )}
    </div>
  );
}

function MegaMenuContent({ onClose }: { onClose: () => void }) {
  const labels = useHeaderLabels();
  const t = useTranslations('site');
  const format = useFormatter();
  const [modality, setModality] = useState<ModalityKey>('directory');
  const { active, counts } = useMegaMenuCatalog(modality);
  const config =
    MEGA_MENU_MODALITIES.find(({ key }) => key === modality) ?? MEGA_MENU_MODALITIES[0];
  const total = active.data?.total ?? 0;
  const endpoint = usePublishedSite()?.apiBaseUrl;
  return (
    <div className="mx-auto flex max-w-[1536px] gap-5 px-8 py-6 xl:gap-7 xl:px-12">
      <MegaMenuRail modality={modality} counts={counts} onSelect={setModality} onClose={onClose} />
      <div className="min-w-0 flex-1">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h2
            aria-live="polite"
            className="me-auto font-heading text-xl leading-7 font-semibold tracking-tight text-foreground"
          >
            {labels(modality)}
          </h2>
          {endpoint && (
            <EndpointPill
              endpoint={endpoint.replace(/^https?:\/\//u, '')}
              copyValue={endpoint}
              prefix={labels('endpoint')}
              copiedLabel={labels('copied')}
              variant="tonal"
              className="min-h-9 border border-border bg-header-background px-3.5 motion-reduce:transition-none"
            />
          )}
          <ButtonLink
            href={config.href}
            onClick={onClose}
            size="sm"
            className="min-h-9 gap-2 text-[13px]"
          >
            <span>
              {labels('all')}
              {total > 0 && ` (${format.number(total)})`}
            </span>
            <ArrowRight className="rtl:rotate-180" aria-hidden="true" />
          </ButtonLink>
          <Popover.Close
            aria-label={t('closeNavigation')}
            className="grid size-9 shrink-0 place-items-center rounded-full text-on-surface-variant hover:bg-surface-low hover:text-foreground motion-safe:transition-colors"
          >
            <X className="size-[18px]" aria-hidden="true" />
          </Popover.Close>
        </div>
        <MegaMenuGrid
          models={active.data?.models}
          loading={active.isLoading}
          onClose={onClose}
          onRetry={() => void active.refetch()}
        />
      </div>
    </div>
  );
}

export function ModelsMegaMenu({
  anchor,
  onClose,
}: {
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const labels = useHeaderLabels();
  return (
    <Popover.Portal>
      <Popover.Backdrop className="fixed inset-0 z-40 bg-obsidian/20 backdrop-blur-[2px]" />
      <Popover.Positioner
        anchor={anchor}
        positionMethod="fixed"
        collisionPadding={0}
        className="z-60 w-(--anchor-width)"
      >
        <Popover.Popup
          aria-label={labels('models')}
          className="max-h-(--available-height) overflow-y-auto overscroll-contain bg-header-background leading-normal shadow-bar outline-none"
        >
          <MegaMenuContent onClose={onClose} />
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}

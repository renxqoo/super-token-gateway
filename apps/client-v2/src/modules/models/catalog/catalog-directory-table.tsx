'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, AudioLines, Check, Copy, Film, ImageIcon, Sparkles } from 'lucide-react';
import { useTranslations } from '../../../lib/i18n';
import { localizedPath } from '../../../lib/localized-path';
import { cn } from '../../../lib/cn';
import { Table } from '../../../components/ui/table';
import type {
  PublishedModelCard,
  PublishedModelKind,
  PublishedModelsQuery,
} from '../published-model-contract';
import { canTryModel, type CoreModelPricing } from '../public-model-pricing-contract';
import { publishedModelHref } from '../published/published-catalog-navigation';
import {
  CatalogDirectoryPriceView,
  CatalogDiscountBadge,
  OfficialTokenPriceView,
} from './catalog-directory-price-view';

function modalityGradient(kind: PublishedModelKind) {
  if (kind === 'image') return 'from-[#0B0E14] via-[#132A38] to-[#0E7490]';
  if (kind === 'video') return 'from-[#0F172A] via-[#0E7490] to-[#38BDF8]';
  if (kind === 'audio') return 'from-[#312E81] to-[#6366F1]';
  return 'from-[#1E1B18] via-[#4A2C18] to-[#D97706]';
}

function ModalityGlyph({ kind }: { kind: PublishedModelKind }) {
  if (kind === 'image') return <ImageIcon className="size-5 text-white" aria-hidden="true" />;
  if (kind === 'video') return <Film className="size-5 text-white" aria-hidden="true" />;
  if (kind === 'audio') return <AudioLines className="size-5 text-white" aria-hidden="true" />;
  return <Sparkles className="size-5 text-white" aria-hidden="true" />;
}

function ModelRowAvatar({ model, kind }: { model: PublishedModelCard; kind: PublishedModelKind }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const logoUrl = model.developerLogo?.url ?? null;
  if (logoUrl && failedUrl !== logoUrl) {
    return (
      <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-xl bg-surface-low p-2 shadow-xs ring-1 ring-black/5 dark:bg-surface-container dark:ring-white/10">
        <img
          src={logoUrl}
          alt=""
          width={28}
          height={28}
          loading="eager"
          decoding="async"
          onError={() => setFailedUrl(logoUrl)}
          className="size-full object-contain"
        />
      </span>
    );
  }
  return (
    <span
      className={cn(
        'grid size-11 shrink-0 place-items-center rounded-xl bg-gradient-to-br shadow-xs ring-1 ring-black/5 dark:[background:var(--dark-bento-glow)] dark:ring-white/10',
        modalityGradient(kind),
      )}
    >
      <ModalityGlyph kind={kind} />
    </span>
  );
}

function CopyModelIdChip({ modelId }: { modelId: string }) {
  const cms = useTranslations('cmsModel');
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  function handleCopy() {
    void navigator.clipboard?.writeText(modelId).catch(() => {});
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 1200);
  }

  const label = `${cms('copyId')}: ${modelId}`;

  return (
    <button
      type="button"
      onClick={handleCopy}
      title={copied ? cms('copied') : label}
      aria-label={label}
      className="font-mono-tabular inline-flex max-w-[210px] shrink-0 items-center gap-1 rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] text-[#475569] transition-colors hover:bg-[#E2E8F0] focus-visible:outline-2 focus-visible:outline-ring dark:bg-surface-container dark:text-muted-foreground dark:hover:bg-surface-high"
    >
      <span className="truncate">{modelId}</span>
      {copied ? (
        <Check className="size-3 shrink-0 text-[#047857] dark:text-[#34D399]" aria-hidden="true" />
      ) : (
        <Copy
          className="size-3 shrink-0 text-[#64748B] dark:text-muted-foreground"
          aria-hidden="true"
        />
      )}
    </button>
  );
}

function RowActionCell({
  supported,
  detailPath,
  label,
}: {
  supported: boolean;
  detailPath: string;
  label: string;
}) {
  const labels = useTranslations('homeDisplay');
  if (supported) {
    return (
      <a
        href={detailPath}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={label}
        className="inline-flex items-center justify-center rounded-full bg-white px-3 py-1.5 text-[12px] font-semibold whitespace-nowrap text-[#0B0E14] ring-1 ring-slate-200 transition-all group-hover/row:bg-[#0B0E14] group-hover/row:text-white group-hover/row:ring-[#0B0E14] hover:bg-[#0B0E14] hover:text-white hover:ring-[#0B0E14] focus-visible:outline-2 focus-visible:outline-ring dark:bg-surface-low dark:text-foreground dark:ring-white/15 dark:group-hover/row:bg-primary dark:group-hover/row:text-primary-foreground dark:group-hover/row:ring-primary"
      >
        {labels('tryModel')} →
      </a>
    );
  }
  return (
    <a
      href={detailPath}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      className="inline-flex size-8 items-center justify-center rounded-full bg-[#F8FAFC] text-[#64748B] ring-1 ring-slate-200/80 transition-colors hover:bg-[#F1F5F9] hover:text-[#0B0E14] focus-visible:outline-2 focus-visible:outline-ring dark:bg-surface-low dark:text-muted-foreground dark:ring-white/10 dark:hover:bg-surface-container dark:hover:text-foreground"
    >
      <ArrowUpRight aria-hidden="true" className="size-3.5" />
    </a>
  );
}

function DirectoryModelRow({
  model,
  price,
  unavailable,
  locale,
  query,
  hash,
}: {
  model: PublishedModelCard;
  price: CoreModelPricing | undefined;
  unavailable: boolean;
  locale: string;
  query: PublishedModelsQuery;
  hash: string;
}) {
  const t = useTranslations('catalog');
  const kind = model.modelKind;
  const category = model.category.name ?? t(`publishedCategories.${kind}`);
  const display = price?.pricingStatus === 'available' ? price.directoryPrice : null;
  const href = publishedModelHref(model, query, hash);
  const detailPath = localizedPath(locale, href);
  const supported = canTryModel({
    modelId: model.modelId,
    modelKind: model.modelKind,
    price,
    priceUnavailable: unavailable,
  });

  return (
    <tr className="group/row h-[84px] transition-colors hover:bg-[#F8FAFC] dark:hover:bg-surface-low/60">
      <th scope="row" className="min-w-0 py-3 ps-6 pe-3 text-start font-normal">
        <div className="flex min-w-0 items-center gap-3.5">
          <ModelRowAvatar model={model} kind={kind} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <a
                href={detailPath}
                target="_blank"
                rel="noopener noreferrer"
                className="truncate text-[14.5px] leading-snug font-bold text-[#0B0E14] transition-colors hover:text-[#0E7490] focus-visible:outline-2 focus-visible:outline-ring dark:text-foreground dark:hover:text-brand-sky"
              >
                {model.name}
              </a>
              <span className="font-mono-tabular shrink-0 rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[#475569] uppercase dark:bg-surface-container dark:text-muted-foreground">
                {category}
              </span>
            </div>
            <div className="mt-1 flex min-w-0 items-center gap-2">
              <CopyModelIdChip modelId={model.modelId} />
              <span className="truncate text-[12.5px] leading-snug text-[#64748B] dark:text-muted-foreground">
                {model.developer} · {model.summary}
              </span>
            </div>
          </div>
        </div>
      </th>
      <td className="px-3 py-3">
        <CatalogDirectoryPriceView
          value={display}
          variant="table"
          unconfirmed={unavailable || (kind === 'video' && price?.pricingStatus === 'unavailable')}
        />
      </td>
      <td className="px-3 py-3">
        {display?.discount ? (
          <CatalogDiscountBadge
            value={display}
            variant="table"
            showStandard={!price?.officialTokenPrice}
          />
        ) : (
          <span className="font-mono-tabular text-[13px] text-[#94A3B8]">—</span>
        )}
        {price?.officialTokenPrice && (
          <OfficialTokenPriceView price={price.officialTokenPrice} variant="table" />
        )}
      </td>
      <td className="px-3 py-3">
        <span
          className={cn(
            'inline-flex items-center gap-1.5 text-[12.5px] font-medium whitespace-nowrap',
            supported
              ? 'text-[#0B0E14] dark:text-foreground'
              : 'text-[#64748B] dark:text-muted-foreground',
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-2 shrink-0 rounded-full',
              supported ? 'bg-[#047857] dark:bg-[#34D399]' : 'bg-[#64748B]',
            )}
          />
          {t(supported ? 'directory.available' : 'directory.unavailable')}
        </span>
      </td>
      <td className="py-3 ps-3 pe-6 text-end">
        <RowActionCell
          supported={supported}
          detailPath={detailPath}
          label={t('viewDetails', { model: model.name })}
        />
      </td>
    </tr>
  );
}

export function CatalogDirectoryTable({
  models,
  prices,
  unavailableModelIds,
  locale,
  query,
  hash,
  loading,
  totalCount,
  footer,
}: {
  models: readonly PublishedModelCard[];
  prices: ReadonlyMap<string, CoreModelPricing>;
  unavailableModelIds: ReadonlySet<string>;
  locale: string;
  query: PublishedModelsQuery;
  hash: string;
  loading: boolean;
  totalCount?: number;
  footer?: ReactNode;
}) {
  const t = useTranslations('catalog');
  const shownTotal = typeof totalCount === 'number' && totalCount > 0 ? totalCount : models.length;

  return (
    <div
      aria-busy={loading}
      className="overflow-hidden rounded-[24px] bg-white shadow-[0_12px_40px_rgba(15,23,42,0.05)] ring-1 ring-slate-200/75 dark:bg-card dark:shadow-[0_16px_44px_rgba(0,0,0,0.44)] dark:ring-white/10"
    >
      <Table
        tabIndex={0}
        containerClassName="max-w-full"
        className="min-w-[960px] table-fixed text-xs text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&_th]:border-slate-100 [&_td]:border-slate-100 dark:[&_th]:border-divider dark:[&_td]:border-divider [&_thead_th]:bg-[#F8FAFC] dark:[&_thead_th]:bg-surface-low [&_thead_th]:font-sans [&_thead_th]:text-[11px] [&_thead_th]:font-semibold [&_thead_th]:tracking-[0.07em] [&_thead_th]:text-[#64748B] dark:[&_thead_th]:text-text-tertiary [&_thead_th]:uppercase [&_tbody_th]:bg-transparent [&_tbody_tr:last-child>*]:border-b-0 [&_tbody_tr]:hover:bg-[#F8FAFC] dark:[&_tbody_tr]:hover:bg-surface-low/60"
      >
        <caption className="sr-only">{t('models')}</caption>
        <colgroup>
          <col className="w-[44%]" />
          <col className="w-[22%]" />
          <col className="w-[17%]" />
          <col className="w-[10%]" />
          <col className="w-[7%]" />
        </colgroup>
        <thead>
          <tr className="h-12">
            <th scope="col" className="ps-6 pe-3 text-start">
              {t('models')}
            </th>
            <th scope="col" className="px-3 text-start">
              {t('directory.referencePrice')}
            </th>
            <th scope="col" className="px-3 text-start">
              {t('directory.discount')}
            </th>
            <th scope="col" className="px-3 text-start">
              {t('directory.status')}
            </th>
            <th scope="col" className="ps-3 pe-6 text-end">
              <span className="sr-only">{t('view')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {models.map((model) => (
            <DirectoryModelRow
              key={model.id}
              model={model}
              price={prices.get(model.modelId)}
              unavailable={unavailableModelIds.has(model.modelId)}
              locale={locale}
              query={query}
              hash={hash}
            />
          ))}
        </tbody>
      </Table>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-[#FAFBFC] px-6 py-4 dark:border-divider dark:bg-surface-low/60">
        <div className="font-mono-tabular text-[12.5px] text-[#64748B] dark:text-muted-foreground">
          Showing 1–{models.length} of {shownTotal} models
        </div>
        {footer}
      </div>
    </div>
  );
}

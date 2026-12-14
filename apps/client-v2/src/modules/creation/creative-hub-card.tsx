'use client';

import { AudioLines, Play } from 'lucide-react';
import { useRef, useState } from 'react';
import { CopyButton } from '../../components/ui/copy-button';
import { Dialog } from '../../components/ui/dialog';
import { cn } from '../../lib/cn';
import { formatQuoteUsd } from '../../lib/credits';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';
import type { HubWork } from './creative-hub-data';
import { useCreativeHubLabels } from './creative-hub-labels';

export function CreativeHubCard({ work }: { work: HubWork }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const t = useTranslations('playground');
  const label = work.resolution ? `${work.model} · ${work.resolution}` : work.model;
  return (
    <article className="mb-6 inline-block w-full break-inside-avoid overflow-hidden rounded-3xl bg-card align-top shadow-[0_8px_28px_rgba(15,23,42,0.05)] transition-[transform,box-shadow] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:shadow-[0_16px_40px_rgba(15,23,42,0.09)] motion-safe:hover:-translate-y-[3px]">
      <div className="group relative overflow-hidden bg-obsidian">
        <button
          type="button"
          ref={trigger}
          onClick={() => setOpen(true)}
          aria-label={work.title}
          aria-haspopup="dialog"
          className="block w-full text-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white"
        >
          <WorkThumbnail work={work} />
          <span className="absolute start-3.5 top-3.5 max-w-[calc(100%-1.75rem)] truncate rounded-full bg-obsidian/70 px-3 py-1 text-[11px] font-medium text-white backdrop-blur-md">
            {label}
          </span>
        </button>
        <div className="pointer-events-none invisible absolute inset-0 flex flex-col justify-end bg-linear-to-t from-obsidian/95 via-obsidian/55 to-transparent p-5 opacity-0 transition-opacity duration-200 group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100">
          <p className="mb-4 line-clamp-3 text-[13px] leading-relaxed wrap-anywhere text-white/95">
            {work.prompt || work.title}
          </p>
          <CardActions work={work} overlay />
        </div>
      </div>
      <div className="px-4 py-3.5">
        <p className="truncate text-xs text-muted-foreground">{work.prompt || work.title}</p>
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
          <WorkPrice work={work} />
          <CardActions work={work} />
        </div>
      </div>
      <Dialog
        title={work.title}
        description={label}
        open={open}
        onOpenChange={setOpen}
        closeLabel={t('close')}
        finalFocus={trigger}
      >
        {open && <Preview work={work} />}
      </Dialog>
    </article>
  );
}

function WorkThumbnail({ work }: { work: HubWork }) {
  const [failed, setFailed] = useState(false);
  const t = useTranslations('cmsModel');
  const url = work.kind === 'image' ? work.url : work.poster;
  return (
    <span
      className={cn(
        'relative block min-h-40 w-full',
        (!url || failed) && 'dark-bento-glow aspect-[16/10]',
      )}
    >
      {url && !failed && (
        <img
          src={url}
          alt={work.alt}
          width={work.width}
          height={work.height}
          loading="lazy"
          onError={() => setFailed(true)}
          className="block h-auto min-h-40 w-full object-contain"
        />
      )}
      {work.kind === 'audio' && !url && (
        <AudioLines aria-hidden className="absolute inset-0 m-auto size-32 text-white/20" />
      )}
      {work.kind !== 'image' && (
        <span className="absolute inset-0 m-auto grid size-12 place-items-center rounded-full bg-obsidian/55 text-white shadow-lg backdrop-blur-md">
          <Play className="ms-0.5 size-4 fill-current" aria-hidden />
        </span>
      )}
      {work.kind === 'image' && failed && (
        <span className="absolute inset-0 grid place-items-center text-sm text-white/80">
          {t('mediaUnavailable')}
        </span>
      )}
    </span>
  );
}

function CardActions({ work, overlay = false }: { work: HubWork; overlay?: boolean }) {
  const t = useCreativeHubLabels();
  const common = useTranslations('cmsModel');
  const query = new URLSearchParams({ model: work.slug, kind: work.kind, showcase: work.id });
  const focus =
    'pointer-events-auto max-w-full wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';
  return (
    <div
      className={cn(
        'ms-auto flex max-w-full flex-wrap items-center gap-1.5',
        overlay && 'ms-0 gap-2.5',
      )}
    >
      {work.prompt && (
        <CopyButton
          value={work.prompt}
          label={t('copy')}
          copiedLabel={common('copied')}
          failedLabel={common('copyFailed')}
          className={cn(
            focus,
            overlay
              ? 'bg-white px-4 py-2 text-xs font-semibold text-obsidian-ink hover:bg-white/90'
              : 'gap-1 bg-surface-low px-2.5 py-1 text-[11px] text-on-surface hover:bg-surface-container [&_svg]:size-[13px]',
          )}
        />
      )}
      <Link
        href={`/studio?${query}`}
        prefetch={false}
        className={cn(
          focus,
          'rounded-full font-semibold transition-opacity hover:opacity-90',
          overlay
            ? 'bg-brand-amber px-4 py-2 text-xs text-obsidian-ink'
            : 'bg-brand-teal px-2.5 py-1 text-[11px] text-white dark:text-primary-foreground',
        )}
      >
        {t(overlay && work.remix ? 'remix' : 'studio')}{' '}
        <span aria-hidden className="inline-block rtl:-scale-x-100">
          →
        </span>
      </Link>
    </div>
  );
}

function WorkPrice({ work }: { work: HubWork }) {
  const t = useCreativeHubLabels();
  const locale = useFormattingLocale();
  const { price } = work;
  const rate = price
    ? `${formatQuoteUsd(price.credits, locale)}${t(price.unit === 'image' ? 'imageUnit' : 'secondUnit')}`
    : '';
  const badge =
    price?.discount && price.discount > 0
      ? new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(
          -price.discount,
        )
      : work.badge;
  if (!rate && !badge) return null;
  return (
    <div className="font-mono-tabular flex min-w-0 flex-wrap items-center gap-2">
      {price && (
        <bdi className="text-xs font-bold wrap-anywhere">
          {price.minimum ? t('from', { rate }) : rate}
        </bdi>
      )}
      {badge && (
        <bdi className="max-w-full rounded-full bg-savings-surface px-2 py-0.5 text-[11px] font-semibold wrap-anywhere text-savings-foreground">
          {badge}
        </bdi>
      )}
    </div>
  );
}

function Preview({ work }: { work: HubWork }) {
  const [failed, setFailed] = useState(false);
  const t = useTranslations('cmsModel');
  const props = {
    src: work.url,
    onError: () => setFailed(true),
    className: 'mx-auto max-h-[50dvh] w-full rounded-2xl object-contain',
  };
  const { source } = work;
  return (
    <div className="grid gap-4 text-sm wrap-anywhere">
      {failed && <p role="status">{t('mediaUnavailable')}</p>}
      {!failed && work.kind === 'image' && <img {...props} alt={work.alt} />}
      {!failed && work.kind === 'video' && (
        <video
          {...props}
          aria-label={work.alt}
          controls
          playsInline
          poster={work.poster}
          preload="metadata"
        />
      )}
      {!failed && work.kind === 'audio' && (
        <audio {...props} aria-label={work.alt} controls preload="metadata" />
      )}
      {work.description && <p className="text-muted-foreground">{work.description}</p>}
      {work.prompt && <p className="max-h-60 overflow-auto whitespace-pre-wrap">{work.prompt}</p>}
      {source && (
        <p className="text-xs text-muted-foreground">
          {source.sourceUrl ? (
            <a
              href={source.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
            >
              {source.sourceLabel}
            </a>
          ) : (
            source.sourceLabel
          )}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <WorkPrice work={work} />
        <CardActions work={work} overlay />
      </div>
    </div>
  );
}

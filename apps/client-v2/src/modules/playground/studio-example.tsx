'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { CopyButton } from '../../components/ui/copy-button';
import { useTranslations } from '../../lib/i18n';
import type { MediaKind, PlaygroundExample } from './contract';
import { MediaAsset } from './media-asset';
import { CreationSettings } from './creation-task';
import { EmptyMediaCanvas } from './empty-media-canvas';
import { useStudioLabels } from './studio-labels';

export function StudioExample({
  examples,
  modelName,
  kind,
}: {
  examples: readonly PlaygroundExample[];
  modelName: string;
  kind: MediaKind;
}) {
  const t = useTranslations('playground');
  const labels = useStudioLabels();
  const search = useSearchParams();
  const [selected, select] = useState(search?.get('showcase'));
  const slides = examples.filter((example) => example.url);
  const current =
    slides.find((example) => example.showcase?.id === selected || example.key === selected) ??
    slides[0];
  if (!current?.url) return <EmptyMediaCanvas kind={kind} light />;
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary-container/50 px-3 py-1 text-xs font-semibold text-brand-secondary">
          <span className="size-1.5 rounded-full bg-current" />
          {t('examples')}
        </span>
        <span
          className="min-w-0 flex-1 truncate font-mono-tabular text-xs text-on-surface-variant"
          title={current.title}
        >
          {current.title}
        </span>
        {current.prompt && (
          <CopyButton
            value={current.prompt}
            label={labels('copy')}
            copiedLabel={t('copied')}
            failedLabel={t('copyFailed')}
            className="rounded-full bg-surface-low px-3 py-1.5 text-xs font-medium hover:bg-surface-container"
          />
        )}
      </div>
      <div className="relative min-w-0">
        <MediaAsset
          key={current.key}
          kind={kind}
          url={current.url}
          poster={current.poster}
          alt={current.alt ?? current.title}
          preview
          previewLabel={`${t('enlarge')} · ${current.title}`}
          className="aspect-video w-full overflow-hidden rounded-[18px] bg-obsidian [&_img]:object-cover"
        />
        {kind === 'image' && (
          <span className="pointer-events-none absolute start-3 bottom-3 max-w-[85%] truncate rounded-full bg-black/60 px-3 py-1.5 text-xs text-white backdrop-blur-md">
            {modelName}
          </span>
        )}
      </div>
      {kind === 'image' && slides.length > 1 && (
        <div className="grid auto-cols-[calc(25%-9px)] grid-flow-col gap-3 overflow-x-auto p-1 [scrollbar-width:thin]">
          {slides.map((slide, i) => (
            <button
              type="button"
              key={slide.key}
              aria-pressed={slide === current}
              aria-label={`${t('examples')} ${i + 1} · ${slide.title}`}
              onClick={() => select(slide.key)}
              className="relative aspect-[8/5] overflow-hidden rounded-xl bg-surface-low opacity-75 hover:opacity-100 focus-visible:outline-2 aria-pressed:opacity-100 aria-pressed:ring-2 aria-pressed:ring-brand-secondary aria-pressed:ring-offset-2"
            >
              <img src={slide.url} alt="" className="size-full object-cover" loading="lazy" />
              <span className="absolute start-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-black/55 font-mono-tabular text-[10px] text-white">
                {i + 1}
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="grid min-w-0 gap-2 border-t border-divider pt-3">
        <span className="truncate font-mono-tabular text-xs text-on-surface-variant">
          {modelName} · {current.title}
        </span>
        <CreationSettings fields={current.settings} />
      </div>
    </div>
  );
}

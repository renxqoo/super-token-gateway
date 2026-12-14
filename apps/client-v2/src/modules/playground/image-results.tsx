'use client';

import { Download } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from '../../lib/i18n';
import type { PlaygroundExample } from './contract';
import { ImageDownload } from './image-export';
import type { Generation } from './media-request';
import { EmptyMediaCanvas } from './empty-media-canvas';
import { MediaAsset } from './media-asset';
import { useWorkspaceLabels } from './workspace-labels';

interface Slide {
  id: string;
  url: string;
  title: string;
  alt: string;
  item?: Generation;
}

export function ImageResults({
  items,
  examples,
  selected,
  onSelect,
  renderActions,
}: {
  items: readonly Generation[];
  examples?: readonly PlaygroundExample[];
  selected?: string;
  onSelect: (value: string) => void;
  renderActions: (item: Generation) => React.ReactNode;
}) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  const slides: Slide[] =
    items.length > 0
      ? items.map((item) => ({
          id: item.id,
          title: item.prompt,
          alt: item.prompt,
          url: item.url,
          item,
        }))
      : (examples ?? []).flatMap(({ key, title, alt, url }) =>
          url ? [{ id: key, title, alt: alt ?? title, url }] : [],
        );
  const active = slides.find((slide) => slide.id === selected) ?? slides[0];
  const [dimensions, setDimensions] = useState<{ url: string; size: string }>();
  return (
    <div className="flex min-w-0 flex-1 flex-col justify-between gap-4 pt-6">
      {active ? (
        <div
          className="shrink-0"
          onLoadCapture={(event) => {
            const image = event.target;
            if (image instanceof HTMLImageElement && image.naturalWidth)
              setDimensions({
                url: active.url,
                size: `${image.naturalWidth}×${image.naturalHeight}`,
              });
          }}
        >
          <MediaAsset
            kind="image"
            preview
            previewId={active.item?.id}
            url={active.url}
            alt={active.alt}
            className={
              active.item
                ? 'aspect-video rounded-2xl bg-surface-low'
                : 'aspect-video rounded-2xl bg-surface-low [&_img]:object-cover'
            }
          />
        </div>
      ) : (
        <EmptyMediaCanvas kind="image" light />
      )}
      <div className="grid grid-cols-4 gap-3">
        {slides.map((slide, index) => (
          <div key={slide.id} className="group relative min-w-0">
            <button
              type="button"
              aria-label={`${slide.title} · ${index + 1}`}
              aria-pressed={active === slide}
              onClick={() => onSelect(slide.id)}
              className="block aspect-[8/5] w-full overflow-hidden rounded-xl bg-surface-low opacity-70 hover:opacity-100 focus-visible:outline-2 aria-pressed:opacity-100 aria-pressed:outline-2 aria-pressed:-outline-offset-2 aria-pressed:outline-primary"
            >
              <img className="size-full object-cover" src={slide.url} alt="" />
            </button>
            {slide.item && active !== slide && (
              <a
                href={slide.url}
                download={`oneaster-image-${index + 1}`}
                aria-label={t('download')}
                className="absolute end-1 bottom-1 grid size-7 place-items-center rounded-full bg-black/60 text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              >
                <Download className="size-3.5" aria-hidden />
              </a>
            )}
          </div>
        ))}
        {Array.from({ length: Math.max(0, 4 - slides.length) }, (_, index) => (
          <span aria-hidden key={index} className="aspect-[8/5] rounded-xl bg-surface-low" />
        ))}
      </div>
      <div className="flex min-h-[52px] flex-wrap items-center gap-2 rounded-2xl bg-surface-low px-4 py-3 text-xs">
        {active && dimensions?.url === active.url && (
          <bdi className="font-mono-tabular text-on-surface-variant">{dimensions.size}</bdi>
        )}
        {active?.item ? (
          renderActions(active.item)
        ) : (
          <>
            <span
              className="min-w-0 flex-1 truncate font-mono-tabular text-on-surface-variant"
              title={active?.title}
            >
              {active && t('examples')}
            </span>
            <ImageDownload />
            <button
              type="button"
              className="rounded-full bg-primary px-3.5 py-1.5 font-semibold text-primary-foreground disabled:cursor-not-allowed"
              disabled
            >
              {labels('reuse')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

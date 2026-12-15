'use client';

import { useState, type ComponentProps } from 'react';
import { useTranslations } from '../../lib/i18n';
import { MediaAsset } from './media-asset';
import { AssetActions } from './media-results';
import type { Generation } from './media-request';
import { AnimateImage } from './studio-animation';
import { StudioVideoFrame } from './studio-video-frame';
import type { AnimationTarget } from './contract';

type Props = Omit<ComponentProps<typeof AssetActions>, 'item' | 'compact'> & {
  items: readonly Generation[];
  animation?: AnimationTarget;
};

export function StudioOutputs({ items, animation, ...actions }: Props) {
  const t = useTranslations('playground');
  const [selected, setSelected] = useState<string>();
  const current = items.find((item) => item.id === selected) ?? items[0];
  const image = actions.kind === 'image';
  return (
    <div className="mt-4 grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs [&_a]:rounded-full [&_a]:bg-primary [&_a]:text-primary-foreground">
        {image && animation && (
          <AnimateImage key={`animate-${current.id}`} target={animation} item={current} />
        )}
        <AssetActions key={current.id} item={current} {...actions} />
        {actions.kind === 'video' && (
          <StudioVideoFrame key={`frame-${current.id}`} url={current.url} />
        )}
      </div>
      <MediaAsset
        key={current.id}
        kind={actions.kind}
        url={current.url}
        alt={current.prompt}
        preview
        previewId={current.id}
        className="aspect-video w-full overflow-hidden rounded-[18px] bg-obsidian"
      />
      {items.length > 1 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {items.map((item, i) => (
            <div key={item.id} className="min-w-0 rounded-xl bg-surface-low">
              <button
                type="button"
                className="relative block aspect-[8/5] w-full overflow-hidden rounded-xl opacity-75 hover:opacity-100 focus-visible:outline-2 aria-pressed:opacity-100 aria-pressed:ring-2 aria-pressed:ring-brand-secondary aria-pressed:ring-offset-2"
                aria-label={`${t('generations')} ${i + 1}`}
                aria-pressed={current === item}
                onClick={() => setSelected(item.id)}
              >
                {image ? (
                  <img src={item.url} alt="" className="size-full object-cover" />
                ) : (
                  <video
                    src={item.url}
                    muted
                    preload="metadata"
                    className="size-full object-cover"
                  />
                )}
                <span className="absolute start-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-black/60 font-mono-tabular text-[10px] text-white">
                  {i + 1}
                </span>
              </button>
              {item !== current && <AssetActions {...actions} compact item={item} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

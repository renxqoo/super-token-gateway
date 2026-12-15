'use client';

import { useEffect, useRef, useState } from 'react';
import type { PublishedModelCard } from '../published-model-contract';
import type { CatalogModelPreview } from './catalog-model-preview';
import type { CatalogDirectoryPrice } from '../model-catalog-contract';
import { CatalogDiscountBadge } from './catalog-directory-price-view';
import { ModelCoverLogo } from '../model-cover-logo';

export function CatalogProductCover({
  model,
  preview,
  priority,
  price,
}: {
  model: PublishedModelCard;
  preview: CatalogModelPreview | null;
  priority: boolean;
  price: CatalogDirectoryPrice;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const picture = preview?.mediaType === 'image' ? preview.url : preview?.posterUrl;
  const media =
    preview && failedUrl !== preview.url && (!!picture || preview.mediaType === 'video');
  const fallback = model.logo ?? model.developerLogo;
  return (
    <div className="relative min-h-28 w-28 shrink-0 self-stretch overflow-hidden bg-surface-subtle sm:w-32">
      {media ? (
        <CoverMedia
          preview={preview}
          picture={picture}
          priority={priority}
          onError={() => setFailedUrl(preview.url)}
        />
      ) : (
        <CoverFallback model={model} fallback={fallback} priority={priority} />
      )}
      {media && <CoverBranding model={model} />}
      {price?.discount !== null && price?.discount !== undefined && (
        <span className="absolute start-1.5 top-1.5">
          <CatalogDiscountBadge value={price} />
        </span>
      )}
    </div>
  );
}

function CoverBranding({ model }: { model: PublishedModelCard }) {
  const kind = model.modelKind;
  const logo = model.developerLogo ?? model.logo;
  if ((kind !== 'text' && kind !== 'embedding') || !logo) return null;
  return <ModelCoverLogo logo={logo} />;
}

function CoverMedia({
  preview,
  picture,
  priority,
  onError,
}: {
  preview: CatalogModelPreview;
  picture: string | undefined;
  priority: boolean;
  onError: () => void;
}) {
  if (preview.mediaType === 'video')
    return <VideoPreview key={preview.url} preview={preview} onError={onError} />;
  return (
    <img
      src={picture}
      alt={preview.alt}
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'auto'}
      decoding="async"
      onError={onError}
      className="size-full object-cover"
    />
  );
}

function CoverFallback({
  model,
  fallback,
  priority,
}: {
  model: PublishedModelCard;
  fallback: PublishedModelCard['logo'];
  priority: boolean;
}) {
  if (!fallback)
    return (
      <div className="grid size-full place-items-center bg-surface-subtle p-3 text-center text-xs font-semibold text-foreground">
        {model.name}
      </div>
    );
  return (
    <div className="grid size-full place-items-center bg-[#f4f5f6]">
      <img
        src={fallback.url}
        alt={fallback.alt}
        loading={priority ? 'eager' : 'lazy'}
        fetchPriority={priority ? 'high' : 'auto'}
        decoding="async"
        className="max-h-12 max-w-12 object-contain"
      />
    </div>
  );
}

function VideoPreview({ preview, onError }: { preview: CatalogModelPreview; onError: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    const link = video?.closest('a');
    if (!video || !link) return () => {};
    const current = video;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let hovering = false;
    let focused = false;
    let visible = true;
    let active = false;
    let disposed = false;
    function sync() {
      active =
        (hovering || focused) &&
        visible &&
        !motion.matches &&
        document.visibilityState !== 'hidden';
      if (active)
        void current
          .play()
          ?.then(() => {
            if (disposed || !active) current.pause();
            return null;
          })
          .catch(() => {});
      else current.pause();
    }
    const enter = () => {
      hovering = true;
      sync();
    };
    const leave = () => {
      hovering = false;
      sync();
    };
    const focus = () => {
      focused = true;
      sync();
    };
    const blur = () => {
      focused = false;
      sync();
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    observer.observe(video);
    link.addEventListener('pointerenter', enter);
    link.addEventListener('pointerleave', leave);
    link.addEventListener('focus', focus);
    link.addEventListener('blur', blur);
    motion.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      disposed = true;
      active = false;
      observer.disconnect();
      link.removeEventListener('pointerenter', enter);
      link.removeEventListener('pointerleave', leave);
      link.removeEventListener('focus', focus);
      link.removeEventListener('blur', blur);
      motion.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
      current.pause();
    };
  }, []);
  return (
    <video
      ref={ref}
      src={preview.url}
      poster={preview.posterUrl}
      muted
      loop
      playsInline
      preload="none"
      aria-label={preview.alt}
      onError={onError}
      className="size-full object-cover"
    />
  );
}

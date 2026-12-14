'use client';

import { Eye } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';
import { MediaLightbox } from './media-lightbox';
import { useMediaPreviewGallery } from './media-preview-gallery';
import { MediaLoading } from './media-loading';

interface MediaContentProps {
  kind: 'image' | 'video';
  src: string;
  alt: string;
  poster?: string;
  loadingLabel: string;
  errorLabel: string;
  className?: string;
}

interface MediaPreviewProps extends MediaContentProps {
  previewLabel: string;
  closeLabel: string;
  preview?: boolean;
  previewId?: string;
  locale?: string;
}

export function MediaPreview(props: MediaPreviewProps) {
  return <Preview key={`${props.kind}:${props.src}`} {...props} />;
}

function Preview({ preview = true, previewId, ...props }: MediaPreviewProps) {
  const gallery = useMediaPreviewGallery();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <MediaContent
        {...props}
        previewLabel={props.previewLabel}
        onPreview={
          preview
            ? (element) => {
                trigger.current = element;
                if (gallery && previewId) gallery(previewId, element);
                else setOpen(true);
              }
            : undefined
        }
      />
      {preview && (!gallery || !previewId) && (
        <MediaLightbox
          items={[
            {
              id: props.src,
              kind: props.kind,
              src: props.src,
              alt: props.alt,
              poster: props.poster,
            },
          ]}
          index={0}
          open={open}
          onOpenChange={setOpen}
          labels={{
            title: props.previewLabel,
            close: props.closeLabel,
            loading: props.loadingLabel,
            error: props.errorLabel,
          }}
          locale={props.locale}
          finalFocus={() => (trigger.current?.isConnected ? trigger.current : true)}
        />
      )}
    </>
  );
}

function MediaContent({
  kind,
  src,
  alt,
  poster,
  className,
  loadingLabel,
  errorLabel,
  previewLabel,
  onPreview,
}: MediaContentProps & {
  previewLabel?: string;
  onPreview?: (element: HTMLButtonElement) => void;
}) {
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    return () => element?.pause();
  }, []);
  return (
    <div
      className={cn(
        'group/media relative w-full overflow-hidden rounded-lg bg-black',
        kind === 'image' ? 'aspect-square' : 'aspect-video',
        className,
      )}
    >
      {phase === 'loading' && (
        <MediaLoading label={loadingLabel} className="absolute inset-0 h-full rounded-none" />
      )}
      {kind === 'image' ? (
        <img
          ref={(element) => {
            if (element?.complete && element.naturalWidth > 0) setPhase('ready');
          }}
          src={src}
          alt={alt}
          loading="lazy"
          className={cn(
            'block size-full object-contain',
            phase !== 'ready' && 'opacity-0',
            onPreview &&
              'motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-focus-within/media:scale-105 motion-safe:group-hover/media:scale-105',
          )}
          onLoad={() => setPhase('ready')}
          onError={() => setPhase('failed')}
        />
      ) : (
        <video
          ref={video}
          src={src}
          poster={poster}
          aria-label={alt}
          controls
          playsInline
          preload="metadata"
          className={cn('block size-full object-contain', phase === 'failed' && 'opacity-0')}
          onLoadedMetadata={() => setPhase('ready')}
          onError={() => setPhase('failed')}
        />
      )}
      {phase === 'failed' && (
        <p
          role="status"
          className="absolute inset-0 grid place-items-center p-3 text-center text-xs text-red-200"
        >
          {errorLabel}
        </p>
      )}
      {onPreview && phase === 'ready' && (
        <button
          type="button"
          aria-label={previewLabel}
          onClick={(event) => {
            video.current?.pause();
            onPreview(event.currentTarget);
          }}
          className={cn(
            'absolute z-10 grid place-items-center text-white opacity-100 transition-opacity focus-visible:opacity-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white group-focus-within/media:opacity-100 group-hover/media:opacity-100 [@media(hover:hover)]:opacity-0',
            kind === 'image'
              ? 'inset-0 cursor-zoom-in group-focus-within/media:bg-black/20 group-hover/media:bg-black/20'
              : 'top-1/2 left-1/2 size-11 -translate-1/2 rounded-full',
          )}
        >
          <span className="grid size-11 place-items-center rounded-full bg-black/65 backdrop-blur-sm">
            <Eye aria-hidden className="size-5" />
          </span>
        </button>
      )}
    </div>
  );
}

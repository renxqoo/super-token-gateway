'use client';

import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
} from 'react';
import { Dialog } from './dialog';
import { MediaLoading } from './media-loading';
import type { MediaPreviewItem, MediaPreviewLabels } from './media-preview-types';
import { useImageZoom } from './use-image-zoom';
import { cn } from '../../lib/cn';

interface Props {
  items: readonly MediaPreviewItem[];
  index: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onIndexChange?: (index: number) => void;
  labels: MediaPreviewLabels;
  locale?: string;
  finalFocus?: ComponentProps<typeof Dialog>['finalFocus'];
}
type Zoom = ReturnType<typeof useImageZoom>['controls'];
const action =
  'grid size-11 shrink-0 place-items-center rounded-full bg-black/60 text-white hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white disabled:pointer-events-none disabled:opacity-30';

export function MediaLightbox({
  items,
  index,
  open,
  onOpenChange,
  onIndexChange,
  labels,
  locale,
  finalFocus,
}: Props) {
  const item = items[index];
  const key = JSON.stringify([item?.id, item?.src]);
  const { imageRef, viewportRef, controls, dragHandlers, scale, style } = useImageZoom(
    key,
    open && item?.kind === 'image',
  );
  const [state, setState] = useState<{ key: string; phase: 'ready' | 'failed' }>();
  const ready = state?.key === key && state.phase === 'ready';
  const error =
    item?.error ?? (state?.key === key && state.phase === 'failed' ? labels.error : undefined);
  function navigate(next: number) {
    if (next < 0 || next >= items.length) return;
    controls.reset();
    onIndexChange?.(next);
  }
  return (
    <Dialog
      size="fullscreen"
      title={labels.title}
      closeLabel={labels.close}
      open={open && Boolean(item)}
      onOpenChange={(next) => {
        if (!next) controls.reset();
        onOpenChange(next);
      }}
      finalFocus={finalFocus}
      onKeyDown={(event) =>
        keyboard(event, {
          imageReady: item?.kind === 'image' && ready,
          index,
          navigate,
          zoom: controls,
        })
      }
    >
      {open && item && (
        <LightboxBody
          item={item}
          mediaKey={key}
          index={index}
          count={items.length}
          ready={ready}
          error={error}
          labels={labels}
          locale={locale}
          imageRef={imageRef}
          viewportRef={viewportRef}
          dragHandlers={dragHandlers}
          scale={scale}
          style={style}
          controls={controls}
          navigate={navigate}
          onReady={() => setState({ key, phase: 'ready' })}
          onError={() => setState({ key, phase: 'failed' })}
        />
      )}
    </Dialog>
  );
}

function LightboxVideo({
  item,
  onReady,
  onError,
}: {
  item: MediaPreviewItem;
  onReady: () => void;
  onError: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    return () => element?.pause();
  }, []);
  return (
    <video
      ref={video}
      src={item.src}
      poster={item.poster}
      aria-label={item.alt}
      controls
      playsInline
      preload="metadata"
      onLoadedMetadata={onReady}
      onError={onError}
      className="block max-h-full w-full object-contain"
    />
  );
}

function GalleryNavigation({
  index,
  count,
  navigate,
}: {
  index: number;
  count: number;
  navigate: (index: number) => void;
}) {
  return (
    <div
      dir="ltr"
      className="pointer-events-none absolute inset-x-2 top-1/2 z-20 flex -translate-y-1/2 justify-between sm:inset-x-4"
    >
      <button
        type="button"
        aria-label="←"
        aria-keyshortcuts="ArrowLeft"
        disabled={index === 0}
        onClick={() => navigate(index - 1)}
        className={cn(action, 'pointer-events-auto')}
      >
        <ChevronLeft aria-hidden className="size-6" />
      </button>
      <button
        type="button"
        aria-label="→"
        aria-keyshortcuts="ArrowRight"
        disabled={index === count - 1}
        onClick={() => navigate(index + 1)}
        className={cn(action, 'pointer-events-auto')}
      >
        <ChevronRight aria-hidden className="size-6" />
      </button>
    </div>
  );
}

function ZoomToolbar({
  controls,
  scale,
  ready,
  label,
  locale,
}: {
  controls: Zoom;
  scale: number;
  ready: boolean;
  label: string;
  locale?: string;
}) {
  const percentage = new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 0,
  }).format(scale);
  return (
    <div
      role="group"
      aria-label={label}
      dir="ltr"
      className="absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full bg-[#222]/90 p-1.5 backdrop-blur-sm"
    >
      <button
        type="button"
        aria-label="−"
        aria-keyshortcuts="-"
        onClick={controls.zoomOut}
        disabled={!ready || scale <= 0.3}
        className={action}
      >
        <Minus aria-hidden className="size-5" />
      </button>
      <button
        type="button"
        onClick={controls.reset}
        className="min-h-11 min-w-20 rounded-full px-3 text-sm text-white tabular-nums hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white"
      >
        {percentage}
      </button>
      <button
        type="button"
        aria-label="+"
        aria-keyshortcuts="+"
        onClick={controls.zoomIn}
        disabled={!ready || scale >= 4}
        className={action}
      >
        <Plus aria-hidden className="size-5" />
      </button>
    </div>
  );
}

function keyboard(
  event: KeyboardEvent,
  {
    imageReady,
    index,
    navigate,
    zoom,
  }: { imageReady: boolean; index: number; navigate: (index: number) => void; zoom: Zoom },
) {
  if (event.target instanceof HTMLVideoElement) return;
  if (event.key === 'ArrowLeft') navigate(index - 1);
  else if (event.key === 'ArrowRight') navigate(index + 1);
  else if (imageReady) return handleZoomKey(event, zoom);
  else return;
  event.preventDefault();
}
function handleZoomKey(event: KeyboardEvent, zoom: Zoom) {
  if (event.key === '+' || event.key === '=') zoom.zoomIn();
  else if (event.key === '-') zoom.zoomOut();
  else if (event.key === '0') zoom.reset();
  else return;
  event.preventDefault();
}

function LightboxBody({
  item,
  mediaKey,
  index,
  count,
  ready,
  error,
  labels,
  locale,
  imageRef,
  viewportRef,
  dragHandlers,
  scale,
  style,
  controls,
  navigate,
  onReady,
  onError,
}: Pick<
  ReturnType<typeof useImageZoom>,
  'imageRef' | 'viewportRef' | 'dragHandlers' | 'scale' | 'style' | 'controls'
> & {
  item: MediaPreviewItem;
  mediaKey: string;
  index: number;
  count: number;
  ready: boolean;
  error?: string;
  labels: MediaPreviewLabels;
  locale?: string;
  navigate: (index: number) => void;
  onReady: () => void;
  onError: () => void;
}) {
  const resetOnResize = useEffectEvent(controls.reset);
  useEffect(() => {
    let previous: string | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const size = `${entry.contentRect.width}:${entry.contentRect.height}`;
      if (previous !== undefined && previous !== size) resetOnResize();
      previous = size;
    });
    if (viewportRef.current) observer.observe(viewportRef.current);
    return () => observer.disconnect();
  }, [viewportRef]);
  return (
    <>
      <div
        aria-live="polite"
        dir="ltr"
        className="pointer-events-none absolute inset-x-16 top-4 z-20 text-center text-sm text-white/75"
      >
        {new Intl.NumberFormat(locale).format(index + 1)} /{' '}
        {new Intl.NumberFormat(locale).format(count)}
      </div>
      <div className="absolute inset-0 px-4 py-20 sm:px-16">
        <div
          ref={viewportRef}
          className={cn(
            'relative flex size-full items-center justify-center overflow-hidden',
            item.kind === 'image' && scale > 1 && 'touch-none cursor-grab active:cursor-grabbing',
          )}
          {...dragHandlers}
        >
          {!ready && !error && (
            <MediaLoading
              label={labels.loading}
              className="absolute inset-0 h-full aspect-auto rounded-none bg-transparent"
            />
          )}
          {item.src &&
            !item.error &&
            (item.kind === 'image' ? (
              <img
                key={mediaKey}
                ref={imageRef}
                src={item.src}
                alt={item.alt}
                draggable={false}
                onLoad={onReady}
                onError={onError}
                onDoubleClick={ready ? controls.toggle : undefined}
                className={cn('block size-full object-contain select-none', !ready && 'opacity-0')}
                style={style}
              />
            ) : (
              <LightboxVideo key={mediaKey} item={item} onReady={onReady} onError={onError} />
            ))}
          {error && (
            <p
              role="status"
              className="absolute inset-0 grid place-items-center p-4 text-center text-sm text-red-200"
            >
              {error}
            </p>
          )}
        </div>
      </div>
      {count > 1 && <GalleryNavigation index={index} count={count} navigate={navigate} />}
      {item.kind === 'image' && (
        <ZoomToolbar
          controls={controls}
          scale={scale}
          ready={ready}
          label={labels.title}
          locale={locale}
        />
      )}
    </>
  );
}

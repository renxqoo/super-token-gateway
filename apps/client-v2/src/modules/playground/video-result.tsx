'use client';

import { Play, Maximize2 } from 'lucide-react';
import { useState, useRef, useEffect } from 'react';
import { useTranslations } from '../../lib/i18n';
import { useWorkspaceLabels } from './workspace-labels';
import { useMediaPreviewGallery } from '../../components/ui/media-preview-gallery';
import type { Generation } from './media-request';
import { cn } from '../../lib/cn';

function videoTime(seconds: number) {
  if (!Number.isFinite(seconds)) return '--:--';
  return [Math.floor(seconds / 60), Math.floor(seconds % 60)]
    .map((value) => String(value).padStart(2, '0'))
    .join(':');
}

export function VideoResult({
  url,
  poster,
  title,
  item,
  onPrompt,
}: {
  url?: string;
  poster?: string;
  title: string;
  item?: Generation;
  onPrompt?: (prompt: string) => void;
}) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [clock, setClock] = useState({ time: 0, duration: 0, width: 0, height: 0 });
  const gallery = useMediaPreviewGallery();
  useEffect(() => {
    const el = video.current;
    return () => el?.pause();
  }, []);
  function read(el: HTMLVideoElement) {
    setClock({
      time: el.currentTime,
      duration: Number.isFinite(el.duration) ? el.duration : 0,
      width: el.videoWidth,
      height: el.videoHeight,
    });
  }
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-3">
      <div className="group relative my-auto flex aspect-video w-full shrink-0 flex-col items-center justify-center gap-3 overflow-hidden rounded-2xl bg-white/[0.05] text-center">
        {url && (
          <video
            ref={video}
            src={url}
            poster={poster}
            aria-label={title}
            controls={playing}
            playsInline
            preload="metadata"
            className="absolute inset-0 size-full bg-black object-contain"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onError={() => setFailed(true)}
            onLoadedMetadata={(event) => read(event.currentTarget)}
            onDurationChange={(event) => read(event.currentTarget)}
            onTimeUpdate={(event) => read(event.currentTarget)}
          />
        )}
        {failed && (
          <span className="relative text-sm text-red-200" role="alert">
            {t('playbackFailed')}
          </span>
        )}
        {!playing && !failed && (
          <button
            type="button"
            disabled={!url}
            aria-label={labels('play')}
            onClick={() => {
              void video.current?.play().catch((error: unknown) => {
                if (
                  video.current &&
                  !(error instanceof DOMException && error.name === 'AbortError')
                )
                  setFailed(true);
              });
            }}
            className="relative grid size-16 place-items-center rounded-full bg-white/20 text-white backdrop-blur-md hover:bg-white/30 focus-visible:outline-2"
          >
            <Play className="size-5" aria-hidden />
          </button>
        )}
        {item && gallery && (
          <button
            type="button"
            aria-label={t('enlarge')}
            onClick={(event) => {
              video.current?.pause();
              gallery(item.id, event.currentTarget);
            }}
            className="absolute end-3 top-3 rounded-full bg-black/50 p-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          >
            <Maximize2 aria-hidden className="size-4" />
          </button>
        )}
        {!url && <p className="relative text-sm font-semibold">{t('videoEmpty')}</p>}
      </div>
      <div className="space-y-2 rounded-xl bg-white/[0.06] p-3">
        <div className="flex justify-between gap-3 font-mono-tabular text-[11px] text-white/60">
          <bdi>
            {videoTime(clock.time)} / {videoTime(clock.duration)}
          </bdi>
          <span className="truncate text-[#c9e6ff] dark:text-on-surface">
            {url && !item && t('examples')}
          </span>
        </div>
        <VideoProgress
          time={clock.time}
          duration={clock.duration}
          seek={(value) => {
            if (video.current) {
              video.current.currentTime = value;
              read(video.current);
            }
          }}
        />
      </div>
      <VideoActions {...{ clock, title, url, item, onPrompt }} />
    </div>
  );
}

function VideoProgress({
  time,
  duration,
  seek,
}: {
  time: number;
  duration: number;
  seek: (value: number) => void;
}) {
  const labels = useWorkspaceLabels();
  const ratio = duration > 0 ? time / duration : 0;
  return (
    <>
      <div className="relative h-1.5 rounded-full bg-white/10 focus-within:outline-2">
        <div
          className="h-full rounded-full bg-gradient-to-r from-[#c9e6ff] to-tertiary-container dark:from-foreground"
          style={{ width: `${ratio * 100}%` }}
        />
        <input
          type="range"
          min={0}
          max={duration}
          step={0.01}
          value={Math.min(time, duration)}
          aria-label={labels('position')}
          disabled={!duration}
          onChange={(e) => seek(e.currentTarget.valueAsNumber)}
          className="absolute inset-x-0 top-1/2 h-5 w-full -translate-y-1/2 cursor-pointer opacity-0"
        />
      </div>
      <div aria-hidden className="flex h-5 items-end gap-1">
        {[8, 16, 12, 20, 10, 16, 12, 20, 8, 14, 16, 8, 12, 16, 8].map((height, index) => (
          <span
            key={index}
            style={{ height }}
            className={cn(
              'w-1 rounded-full bg-white/20',
              index < 11 && 'bg-[#c9e6ff]/80 dark:bg-white/75',
              [3, 4, 7, 10].includes(index) && 'bg-tertiary-container dark:bg-foreground',
            )}
          />
        ))}
      </div>
    </>
  );
}

function VideoActions({
  clock,
  title,
  url,
  item,
  onPrompt,
}: Parameters<typeof VideoResult>[0] & { clock: { height: number; width: number } }) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  return (
    <div className="flex items-center justify-end gap-2 text-xs font-semibold max-sm:flex-wrap [&>button]:shrink-0 [&>a]:shrink-0">
      <span className="me-auto min-w-0 max-w-[55%] truncate max-sm:max-w-full rounded-full bg-white/[0.08] px-3 py-1 font-mono-tabular text-[11px] font-normal text-white/60">
        {item && onPrompt ? (
          <button
            type="button"
            className="max-w-40 truncate hover:underline"
            aria-label={`${t('usePrompt')}: ${item.prompt}`}
            onClick={() => onPrompt(item.prompt)}
          >
            {item.prompt}
          </button>
        ) : (
          title
        )}
        {clock.height > 0 && (
          <bdi>
            {' '}
            · {clock.width}×{clock.height}
          </bdi>
        )}
      </span>
      {item ? (
        <a
          href={url}
          aria-label={t('download')}
          download="oneaster-video.mp4"
          className="rounded-full bg-white px-4 py-2 text-obsidian"
        >
          {t('download')} MP4
        </a>
      ) : (
        <button
          type="button"
          disabled
          className="rounded-full bg-white px-4 py-2 text-obsidian disabled:cursor-not-allowed"
        >
          {t('download')} MP4
        </button>
      )}
      <button
        type="button"
        disabled
        title={labels('unsupported')}
        className="rounded-full bg-white/10 px-4 py-2 disabled:cursor-not-allowed"
      >
        {labels('extend')}
      </button>
    </div>
  );
}

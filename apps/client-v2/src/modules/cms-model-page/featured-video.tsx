'use client';

import { Maximize, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState, useSyncExternalStore, type Ref } from 'react';
import { Slider } from '../../components/ui/slider';

function subscribeToHydration() {
  return () => {};
}

export function FeaturedVideo({
  url,
  poster,
  label,
  onError,
}: {
  url: string;
  poster?: string;
  label: string;
  onError: () => void;
}) {
  const t = useTranslations('homeUi.showcase');
  const video = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const barPlay = useRef<HTMLButtonElement>(null);
  const ready = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const [muted, setMuted] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);

  function togglePlayback() {
    const media = video.current;
    if (!media) return;
    if (!media.paused) {
      media.pause();
      return;
    }
    setFailed(false);
    void media.play().catch((error: unknown) => {
      if (
        video.current === media &&
        !(error instanceof DOMException && error.name === 'AbortError')
      )
        setFailed(true);
    });
  }

  function toggleFullscreen() {
    const element = stage.current;
    if (!element) return;
    if (!document.fullscreenEnabled) {
      const media: (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null =
        video.current;
      if (media?.readyState) media.webkitEnterFullscreen?.();
      return;
    }
    const request =
      document.fullscreenElement === element
        ? document.exitFullscreen?.()
        : element.requestFullscreen?.();
    void request?.catch(() => {});
  }

  const playLabel = t(playing ? 'pauseVideo' : 'playVideo');
  return (
    <div
      ref={stage}
      className="group relative grid aspect-video place-items-center overflow-hidden rounded-[10px] bg-card fullscreen:rounded-none fullscreen:bg-black"
    >
      <video
        ref={video}
        src={url}
        poster={poster}
        controls={!ready}
        playsInline
        preload="none"
        aria-label={label}
        className="absolute inset-0 size-full object-cover group-fullscreen:object-contain"
        onPlay={() => {
          if (document.activeElement === trigger.current)
            barPlay.current?.focus({ preventScroll: true });
          setPlaying(true);
          setStarted(true);
          setFailed(false);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onDurationChange={({ currentTarget }) =>
          setDuration(Number.isFinite(currentTarget.duration) ? currentTarget.duration : 0)
        }
        onTimeUpdate={({ currentTarget }) => setTime(currentTarget.currentTime)}
        onVolumeChange={({ currentTarget }) => setMuted(currentTarget.muted)}
        onError={onError}
      />
      {ready && (
        <>
          {!started && (
            <CenterVideoPlay buttonRef={trigger} label={t('playVideo')} onPlay={togglePlayback} />
          )}
          <div className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/85 to-transparent px-3 pt-2 pb-1 text-white">
            <Slider
              aria-label={t('playbackPosition')}
              aria-valuetext={playbackTime(time)}
              min={0}
              max={duration}
              value={Math.min(time, duration)}
              disabled={duration <= 0}
              onChange={({ currentTarget }) => {
                if (video.current) video.current.currentTime = currentTarget.valueAsNumber;
              }}
              className="h-3 w-full [--primary:white] [--border:#ffffff73]"
            />
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  ref={barPlay}
                  type="button"
                  aria-label={playLabel}
                  onClick={togglePlayback}
                  className="grid size-9 place-items-center rounded-lg focus-visible:outline-2"
                >
                  {playing ? (
                    <Pause aria-hidden="true" className="size-4" />
                  ) : (
                    <Play aria-hidden="true" className="size-4" />
                  )}
                </button>
                <span dir="ltr" className="font-code text-xs tabular-nums">
                  {playbackTime(time)}
                </span>
              </div>
              <VideoActions
                muted={muted}
                toggleMute={() => {
                  if (video.current) video.current.muted = !video.current.muted;
                }}
                toggleFullscreen={toggleFullscreen}
              />
            </div>
          </div>
        </>
      )}
      {failed && <VideoPreviewError label={t('mediaUnavailable')} />}
    </div>
  );
}

function CenterVideoPlay({
  buttonRef,
  label,
  onPlay,
}: {
  buttonRef: Ref<HTMLButtonElement>;
  label: string;
  onPlay: () => void;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      onClick={onPlay}
      className="relative z-10 grid size-11 -translate-y-4 place-items-center rounded-full bg-white text-black shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <Play aria-hidden="true" className="ms-0.5 size-[18px] fill-current" />
    </button>
  );
}

function VideoPreviewError({ label }: { label: string }) {
  return (
    <p
      role="status"
      className="absolute start-3 top-3 max-w-[90%] rounded-lg bg-black/75 px-3 py-2 text-sm text-white"
    >
      {label}
    </p>
  );
}

function VideoActions({
  muted,
  toggleMute,
  toggleFullscreen,
}: {
  muted: boolean;
  toggleMute: () => void;
  toggleFullscreen: () => void;
}) {
  const t = useTranslations('homeUi.showcase');
  const Volume = muted ? VolumeX : Volume2;
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        aria-label={t('volume')}
        aria-pressed={muted}
        onClick={toggleMute}
        className="grid size-9 place-items-center rounded-lg focus-visible:outline-2"
      >
        <Volume aria-hidden="true" className="size-4" />
      </button>
      <button
        type="button"
        aria-label={t('fullScreen')}
        onClick={toggleFullscreen}
        className="grid size-9 place-items-center rounded-lg focus-visible:outline-2"
      >
        <Maximize aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}

function playbackTime(value: number) {
  const seconds = Math.floor(value);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

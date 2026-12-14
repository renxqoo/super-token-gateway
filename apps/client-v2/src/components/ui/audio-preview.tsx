'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { Slider } from './slider';
import { cn } from '../../lib/cn';

const subscribe = () => () => {};
const BAR_HEIGHTS = [
  16, 26, 38, 42, 30, 48, 72, 92, 68, 56, 44, 34, 24, 32, 54, 42, 64, 84, 52, 32, 40, 60, 88, 96,
  62, 48, 40, 58, 36, 28, 42, 56, 40, 28, 22, 16,
];

function hasDuration(studio: boolean, duration: number) {
  return studio && duration > 0;
}
function playbackTime(value: number) {
  const seconds = Math.max(0, Math.floor(value));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export type AudioPlayback = Pick<
  ReturnType<typeof usePlayback>,
  'duration' | 'position' | 'playing' | 'seek' | 'setLoop' | 'setVolume' | 'togglePlayback'
>;

interface AudioPreviewProps {
  renderControls?: (player: AudioPlayback) => React.ReactNode;
  url: string;
  children?: React.ReactNode;
  rate?: number;
  onRate?: (rate: number) => void;
  onPlayer?: (element: HTMLAudioElement | null) => void;
  onPlaying?: (playing: boolean) => void;
  title: string;
  labels: {
    audio: string;
    play: string;
    pause: string;
    position: string;
    volume: string;
    failed: string;
    speed?: string;
  };
}

function usePlayback({
  labels,
  rate,
  onPlayer,
  onPlaying,
}: Pick<AudioPreviewProps, 'labels' | 'rate' | 'onPlayer' | 'onPlaying'>) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [muted, setMuted] = useState(false);

  const studio = Boolean(labels.speed);
  useEffect(() => {
    const element = audioRef.current;
    if (element && Number.isFinite(element.duration)) setDuration(element.duration);
    if (element?.error) setFailed(true);
    onPlayer?.(element);
    return () => {
      element?.pause();
      onPlayer?.(null);
      onPlaying?.(false);
    };
  }, [onPlayer, onPlaying]);
  useEffect(() => {
    if (audioRef.current && rate !== undefined) audioRef.current.playbackRate = rate;
  }, [rate]);

  const progressRatio = duration > 0 ? Math.min(1, position / duration) : 0;
  const elapsed = playbackTime(position);

  function togglePlayback() {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      setFailed(false);
      void el.play().catch((error: unknown) => {
        if (
          audioRef.current !== el ||
          (error instanceof DOMException && error.name === 'AbortError')
        )
          return;
        setPlaying(false);
        setFailed(true);
      });
    } else {
      el.pause();
    }
  }

  return {
    studio,
    audioRef,
    failed,
    setFailed,
    playing,
    setPlaying,
    duration,
    setDuration,
    position,
    setPosition,
    muted,
    setMuted,
    progressRatio,
    elapsed,
    togglePlayback,
    seek: (time: number) => {
      if (audioRef.current) audioRef.current.currentTime = time;
      setPosition(time);
    },
    setLoop: (enabled: boolean) => {
      if (audioRef.current) audioRef.current.loop = enabled;
    },
    setVolume: (level: number) => {
      if (audioRef.current) audioRef.current.volume = level;
    },
  };
}

function previewStyle(studio: boolean, custom: boolean) {
  return cn(
    'rounded-xl p-3.5 text-white',
    studio ? 'group/audio relative rounded-2xl bg-white/[0.06] sm:p-5' : 'bg-obsidian',
    custom && 'rounded-[20px] bg-[#0B0E14] dark:bg-surface-dim p-4 sm:p-6',
  );
}
export function AudioPreview({
  url,
  title,
  labels,
  renderControls,
  children,
  rate,
  onRate,
  onPlayer,
  onPlaying,
}: AudioPreviewProps) {
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const player = usePlayback({ labels, rate, onPlayer, onPlaying });
  const {
    studio,
    audioRef,
    failed,
    setFailed,
    playing,
    setPlaying,
    duration,
    setDuration,
    position,
    setPosition,
    muted,
    setMuted,
    progressRatio,
    elapsed,
    togglePlayback,
  } = player;
  function changePlayback(active: boolean) {
    setPlaying(active);
    onPlaying?.(active);
  }
  return (
    <div
      role="group"
      aria-label={labels.audio}
      className={previewStyle(studio, Boolean(renderControls))}
    >
      <audio
        ref={audioRef}
        src={url}
        preload={studio ? 'metadata' : 'none'}
        controls={!ready}
        aria-label={title}
        className={ready ? 'hidden' : 'block w-full'}
        onPlay={() => changePlayback(true)}
        onPause={() => changePlayback(false)}
        onEnded={() => changePlayback(false)}
        onError={() => {
          setPlaying(false);
          setFailed(true);
        }}
        onDurationChange={({ currentTarget }) =>
          setDuration(Number.isFinite(currentTarget.duration) ? currentTarget.duration : 0)
        }
        onTimeUpdate={({ currentTarget }) => setPosition(currentTarget.currentTime)}
        onVolumeChange={({ currentTarget }) => setMuted(currentTarget.muted)}
      />

      {ready && (
        <>
          {renderControls ? (
            renderControls(player)
          ) : (
            <>
              {!studio && <AudioBars studio={false} progressRatio={progressRatio} />}
              <div
                className={cn(
                  'flex min-w-0 items-center',
                  studio ? 'flex-wrap gap-3 sm:gap-4' : 'mt-3 flex-wrap gap-2.5',
                )}
              >
                <button
                  type="button"
                  aria-label={playing ? labels.pause : labels.play}
                  onClick={togglePlayback}
                  className={cn(
                    'grid size-9 shrink-0 place-items-center rounded-full bg-white text-obsidian transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-sky',
                    studio && 'size-12',
                  )}
                >
                  {playing ? (
                    <Pause className="size-4" aria-hidden="true" />
                  ) : (
                    <Play className="ms-0.5 size-4 fill-current" aria-hidden="true" />
                  )}
                </button>

                {studio && <AudioBars studio progressRatio={progressRatio} />}
                <span
                  dir="ltr"
                  className="ms-auto font-mono-tabular shrink-0 text-[11px] text-white/75"
                >
                  {elapsed}
                  {hasDuration(studio, duration) && <> / {playbackTime(duration)}</>}
                </span>

                <PlaybackControls
                  {...{
                    studio,
                    muted,
                    labels,
                    elapsed,
                    position,
                    duration,
                    audioRef,
                    setPosition,
                    rate,
                    onRate,
                  }}
                />
              </div>
              {children}
            </>
          )}
          {failed && (
            <p role="status" className="mt-2 text-xs text-white/75">
              {labels.failed}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function PlaybackControls({
  studio,
  muted,
  labels,
  elapsed,
  position,
  duration,
  audioRef,
  setPosition,
  rate,
  onRate,
}: Pick<AudioPreviewProps, 'labels' | 'rate' | 'onRate'> & {
  studio: boolean;
  muted: boolean;
  elapsed: string;
  position: number;
  duration: number;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  setPosition: (value: number) => void;
}) {
  return (
    <div
      className={
        studio
          ? 'absolute inset-x-2 bottom-0 z-10 flex items-center gap-2 rounded-xl bg-obsidian px-3 py-1.5 opacity-0 transition-opacity group-hover/audio:opacity-100 group-focus-within/audio:opacity-100 focus-within:opacity-100 pointer-coarse:static pointer-coarse:mt-2 pointer-coarse:basis-full pointer-coarse:opacity-100'
          : 'contents'
      }
    >
      <Slider
        aria-label={labels.position}
        aria-valuetext={elapsed}
        min={0}
        max={duration}
        value={Math.min(position, duration)}
        step={studio ? 0.1 : 1}
        disabled={duration <= 0}
        onChange={(event) => {
          const next = event.currentTarget.valueAsNumber;
          if (audioRef.current) audioRef.current.currentTime = next;
          setPosition(next);
        }}
        className="min-w-14 flex-1"
      />

      {labels.speed && (
        <PlaybackSpeed
          label={labels.speed}
          rate={rate}
          onChange={(next) => {
            if (audioRef.current) audioRef.current.playbackRate = next;
            onRate?.(next);
          }}
        />
      )}
      <button
        type="button"
        aria-label={labels.volume}
        aria-pressed={muted}
        onClick={() => {
          if (audioRef.current) audioRef.current.muted = !audioRef.current.muted;
        }}
        className="grid size-8 shrink-0 place-items-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white"
      >
        {muted ? (
          <VolumeX className="size-4" aria-hidden="true" />
        ) : (
          <Volume2 className="size-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}
function AudioBars({ studio, progressRatio }: { studio: boolean; progressRatio: number }) {
  const bars = studio
    ? [36, 64, 86, 50, 79, 100, 72, 57, 86, 43, 65, 36, 54, 72, 36, 79, 58, 86, 43, 65]
    : BAR_HEIGHTS;
  return (
    <div
      aria-hidden="true"
      className={cn(
        'flex h-12 gap-[3px] px-1',
        studio ? 'h-14 min-w-10 max-w-[200px] flex-1 items-center gap-1 px-0' : 'items-end',
      )}
    >
      {bars.map((height, idx) => {
        const active = idx / bars.length < progressRatio;
        return (
          <span
            key={idx}
            style={{ height: `${height}%` }}
            className={cn(
              'flex-1 rounded-full transition-colors duration-150',
              active ? 'bg-brand-sky' : 'bg-white/25',
              studio && idx < 10 && 'bg-[#c9e6ff] dark:bg-white/75',
              studio && (idx === 5 || idx === 6) && 'bg-tertiary-container dark:bg-foreground',
              studio && active && 'bg-white',
            )}
          />
        );
      })}
    </div>
  );
}

function PlaybackSpeed({
  label,
  onChange,
  rate,
}: {
  label: string;
  rate?: number;
  onChange: (rate: number) => void;
}) {
  return (
    <select
      dir="ltr"
      aria-label={label}
      value={rate}
      defaultValue={rate === undefined ? 1 : undefined}
      className="h-8 rounded-full bg-white/10 px-2 text-xs text-white scheme-dark focus-visible:outline-2"
      onChange={(event) => {
        onChange(Number(event.target.value));
      }}
    >
      {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((item) => (
        <option key={item} value={item}>
          {item}×
        </option>
      ))}
    </select>
  );
}

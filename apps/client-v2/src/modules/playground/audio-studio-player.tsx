'use client';
import { useContext, useState } from 'react';
import { Pause, Play, Repeat, RotateCcw, RotateCw, Volume2 } from 'lucide-react';
import { AudioPreview, type AudioPlayback } from '../../components/ui/audio-preview';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { useAudioStudioLabels } from './audio-studio-labels';
import { PlaybackContext } from './speech-panel';
import { useWorkspaceLabels } from './workspace-labels';

export function AudioStudioPlayer({ url, title }: { url: string; title: string }) {
  const playback = useContext(PlaybackContext);
  const labels = useWorkspaceLabels();
  const t = useTranslations('playground');
  return (
    <AudioPreview
      url={url}
      title={title}
      rate={playback?.rate}
      labels={{
        audio: labels('preview'),
        play: labels('play'),
        pause: labels('pause'),
        volume: labels('volume'),
        position: labels('position'),
        failed: t('playbackFailed'),
        speed: labels('speed'),
      }}
      renderControls={(player) => <TransportControls player={player} title={title} />}
    />
  );
}

function preciseTime(value: number) {
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${Math.floor(value * 10) % 10}`;
}

const fullBars = [
  16, 26, 38, 42, 30, 48, 72, 92, 68, 56, 44, 34, 24, 32, 54, 42, 64, 84, 52, 32, 40, 60, 88, 96,
  62, 48, 40, 58, 36, 28, 42, 56, 40, 28, 22, 16, 28, 46, 56, 78, 54, 42, 32, 64, 56, 48, 66, 52,
  44, 28, 34, 54, 64, 48, 34, 36, 26, 36, 32, 40, 30, 38, 28, 24, 38, 28, 26, 30, 22, 24, 18, 10,
];
function TransportControls({ player, title }: { player: AudioPlayback; title: string }) {
  const { duration, position, playing, togglePlayback } = player;
  const labels = useWorkspaceLabels();
  const copy = useAudioStudioLabels();
  const transport = useContext(PlaybackContext);
  function seek(next: number) {
    const time = Math.max(0, Math.min(duration, next));
    player.seek(time);
  }
  const [volume, setVolume] = useState(1);
  const [loop, setLoop] = useState(false);
  const progress = duration > 0 ? Math.min(position / duration, 1) : 0;
  const button =
    'grid size-8 shrink-0 place-items-center rounded-full text-slate-400 dark:text-on-surface-variant hover:bg-white/10 hover:text-white dark:hover:text-foreground focus-visible:outline-2 focus-visible:outline-brand-sky disabled:opacity-40';
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-brand-teal/25 px-3 py-1 text-xs font-medium text-sky-400 dark:text-foreground">
          <span className="size-1.5 shrink-0 rounded-full bg-sky-400 dark:bg-foreground" />
          <span className="truncate">{title}</span>
        </span>
        <span
          dir="ltr"
          className="font-mono-tabular text-[12.5px] text-slate-400 dark:text-on-surface-variant"
        >
          <span className="font-medium text-white">{preciseTime(position)}</span> /{' '}
          {preciseTime(duration)}
        </span>
      </div>
      <Waveform {...{ progress, seek, position, duration }} />
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 sm:gap-3">
          <button
            type="button"
            className="grid size-10 shrink-0 place-items-center rounded-full bg-white text-obsidian shadow-md transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-brand-sky"
            onClick={togglePlayback}
            aria-label={playing ? labels('pause') : labels('play')}
          >
            {playing ? (
              <Pause aria-hidden className="size-5 fill-current" />
            ) : (
              <Play aria-hidden className="size-5 fill-current" />
            )}
          </button>
          <button
            type="button"
            aria-label={copy('rewind')}
            title={copy('rewind')}
            className={button}
            disabled={!duration}
            onClick={() => seek(position - 5)}
          >
            <RotateCcw aria-hidden className="size-4" />
          </button>
          <button
            type="button"
            aria-label={copy('forward')}
            title={copy('forward')}
            className={button}
            disabled={!duration}
            onClick={() => seek(position + 5)}
          >
            <RotateCw aria-hidden className="size-4" />
          </button>
          <select
            dir="ltr"
            aria-label={labels('speed')}
            value={transport?.rate ?? 1}
            onChange={(event) => transport?.setRate(Number(event.target.value))}
            className="rounded-full bg-white/10 px-2 py-1 font-mono-tabular text-xs scheme-dark focus-visible:outline-2"
          >
            {Array.from({ length: 16 }, (_, i) => (5 + i) / 10).map((value) => (
              <option key={value} value={value}>
                {value.toFixed(1)}×
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-2">
          <Volume2 className="size-4 text-slate-400 dark:text-on-surface-variant" aria-hidden />
          <input
            type="range"
            className="h-5 w-20 cursor-pointer accent-sky-400 dark:accent-primary focus-visible:outline-2"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            aria-label={labels('volume')}
            onChange={(event) => {
              const next = event.currentTarget.valueAsNumber;
              player.setVolume(next);
              setVolume(next);
            }}
          />
          <button
            type="button"
            className={cn(button, 'aria-pressed:text-sky-400 dark:aria-pressed:text-foreground')}
            aria-pressed={loop}
            aria-label={copy('repeat')}
            title={copy('repeat')}
            onClick={() => {
              player.setLoop(!loop);
              setLoop(!loop);
            }}
          >
            <Repeat aria-hidden className="size-4" />
          </button>
        </div>
      </div>
    </>
  );
}

function Waveform({
  progress,
  seek,
  position,
  duration,
}: {
  progress: number;
  seek: (time: number) => void;
  position: number;
  duration: number;
}) {
  const labels = useWorkspaceLabels();
  return (
    <div className="relative flex h-24 items-center justify-between gap-0.5 rounded-md focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-brand-sky sm:gap-[3px]">
      {fullBars.map((height, index) => (
        <span
          aria-hidden
          key={index}
          className={cn(
            'flex-1 rounded-full',
            index / fullBars.length < progress
              ? 'bg-linear-to-b from-sky-400 to-cyan-700 dark:from-foreground dark:to-muted-foreground'
              : 'bg-slate-700 dark:bg-surface-highest',
          )}
          style={{ height: `${height}%` }}
        />
      ))}
      <div
        aria-hidden
        className="absolute inset-y-0 w-0.5 bg-white shadow-[0_0_10px_#fffc]"
        style={{ insetInlineStart: `${progress * 100}%` }}
      >
        <span className="absolute -top-1 -start-1 size-2.5 rounded-full bg-white" />
      </div>
      <input
        type="range"
        min={0}
        max={duration}
        step={0.1}
        disabled={duration <= 0}
        value={Math.min(position, duration)}
        onChange={(event) => seek(event.currentTarget.valueAsNumber)}
        aria-label={labels('position')}
        aria-valuetext={preciseTime(position)}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </div>
  );
}

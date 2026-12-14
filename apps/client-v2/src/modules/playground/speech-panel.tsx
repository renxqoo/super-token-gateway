'use client';

import { AudioLines, Pause, Play } from 'lucide-react';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import { useWorkspaceLabels } from './workspace-labels';
import { useMediaDraftEdit } from './media-draft';
import { cn } from '../../lib/cn';
import type { AudioCapabilities } from './contract';
import type { AudioDraft } from './audio-draft';

export const PlaybackContext = createContext<{
  rate: number;
  setRate: (rate: number) => void;
  player: HTMLAudioElement | null;
  setPlayer: (player: HTMLAudioElement | null) => void;
  playing: boolean;
  setPlaying: (playing: boolean) => void;
} | null>(null);

export function PlaybackProvider({ children }: { children: ReactNode }) {
  const [rate, setRate] = useState(1);
  const [player, setPlayer] = useState<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  return (
    <PlaybackContext value={{ rate, setRate, player, setPlayer, playing, setPlaying }}>
      {children}
    </PlaybackContext>
  );
}

interface SpeechProps {
  capabilities: AudioCapabilities;
  voices: readonly { value: string; label: string }[];
  draft: AudioDraft;
  update: (values: Partial<AudioDraft>) => void;
  local?: boolean;
}

function VoiceCard({ capabilities, voices, draft, update }: SpeechProps) {
  const playback = useContext(PlaybackContext);
  const labels = useWorkspaceLabels();
  const t = useTranslations('playground');
  const edit = useMediaDraftEdit();
  const choices = (capabilities.voices ?? []).filter(Boolean).map((value) => ({
    value,
    label: voices.find((option) => option.value === value)?.label ?? value,
  }));
  function select(voice: string) {
    edit?.();
    update({ voice });
  }
  const player = playback?.player;
  return (
    <div className="grid min-h-[104px] content-center gap-3 rounded-2xl bg-surface-low p-4 text-xs text-on-surface-variant">
      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={!player}
          aria-label={`${t('voice')} · ${labels(playback?.playing ? 'pause' : 'play')}`}
          onClick={() => {
            if (!player) return;
            if (player.paused) void player.play().catch(() => playback?.setPlaying(false));
            else player.pause();
          }}
          className="grid size-9 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground focus-visible:outline-2"
        >
          <VoiceIcon playing={playback?.playing} available={Boolean(player)} />
        </button>
        <label className="grid min-w-0 flex-1">
          <span className="order-last truncate">{t('voice')}</span>
          {choices.length > 0 ? (
            <select
              className="min-w-0 bg-transparent text-sm font-semibold text-foreground"
              value={draft.voice}
              onChange={(event) => select(event.target.value)}
            >
              <option value="">{t('auto')}</option>
              {choices.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="min-w-0 rounded text-sm font-semibold text-foreground focus-visible:outline-2"
              value={draft.voice}
              onChange={(event) => select(event.target.value)}
              placeholder={t('voicePlaceholder')}
              maxLength={capabilities.fieldLimits?.voice}
            />
          )}
        </label>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {[{ value: '', label: t('auto') }, ...choices.slice(0, 4)].map(({ value, label }) => (
          <button
            type="button"
            key={value}
            aria-pressed={draft.voice === value}
            onClick={() => select(value)}
            className="max-w-full truncate rounded-full bg-surface-container px-3 py-1 font-medium focus-visible:outline-2 aria-pressed:bg-card aria-pressed:font-semibold aria-pressed:text-foreground aria-pressed:shadow-sm"
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
function VoiceIcon({ playing, available }: { playing?: boolean; available: boolean }) {
  if (!available) return <AudioLines aria-hidden className="size-4" />;
  return playing ? (
    <Pause className="size-3" aria-hidden />
  ) : (
    <Play className="size-3" aria-hidden />
  );
}

function ListeningSettings() {
  const labels = useWorkspaceLabels();
  const t = useTranslations('playground');
  const locale = useFormattingLocale();
  const playback = useContext(PlaybackContext);
  return (
    <div className="grid grid-cols-2 gap-3 text-xs font-semibold text-on-surface-variant">
      <label className="grid min-w-0 gap-1.5">
        {labels('language')}
        <select
          disabled
          title={labels('unsupported')}
          className="h-9 min-w-0 rounded-xl bg-surface-low px-3 font-medium text-foreground"
        >
          <option>{t('auto')}</option>
        </select>
      </label>
      <label className="grid content-start gap-2">
        <span className="flex flex-wrap items-center justify-between gap-1">
          {labels('rate')}
          <bdi className="font-mono-tabular text-foreground">
            {new Intl.NumberFormat(locale, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 2,
            }).format(playback?.rate ?? 1)}
            x
          </bdi>
        </span>
        <input
          type="range"
          aria-label={labels('speed')}
          title={labels('speed')}
          className="h-1.5 w-full cursor-pointer appearance-none self-center rounded-full bg-surface-high accent-primary [&::-webkit-slider-thumb]:size-[18px] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary [&::-webkit-slider-thumb]:shadow-md"
          min={0.5}
          max={2}
          step={0.25}
          value={playback?.rate ?? 1}
          onChange={(event) => playback?.setRate(event.target.valueAsNumber)}
        />
      </label>
    </div>
  );
}

function Emotions({ draft, update, capabilities, local }: SpeechProps) {
  const labels = useWorkspaceLabels();
  const t = useTranslations('playground');
  const edit = useMediaDraftEdit();
  const max = capabilities.fieldLimits?.instructions;
  const disabled = !local && max === undefined;
  function change(instructions: string) {
    edit?.();
    update({ instructions });
  }
  return (
    <div className="grid gap-2 pb-1 text-xs text-on-surface-variant">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">{labels('emotion')}</span>
        {!disabled && (
          <input
            type="text"
            aria-label={t('style')}
            placeholder={t('style')}
            title={t('stylePlaceholder')}
            maxLength={max}
            value={draft.instructions}
            onChange={(event) => change(event.target.value)}
            className="min-w-0 flex-1 rounded text-end placeholder:text-on-surface-variant focus-visible:outline-2"
          />
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {(['neutral', 'expressive', 'calm', 'energetic'] as const).map((key) => {
          const value = labels(key);
          return (
            <button
              type="button"
              key={key}
              disabled={disabled || value.length > (max ?? Infinity)}
              aria-pressed={draft.instructions === value}
              onClick={() => change(value)}
              className="rounded-full bg-surface-low px-3 py-1.5 font-medium focus-visible:outline-2 aria-pressed:bg-primary aria-pressed:font-semibold aria-pressed:text-primary-foreground disabled:cursor-not-allowed"
            >
              {value}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Encodings() {
  const labels = useWorkspaceLabels();
  return (
    <div
      className="flex flex-wrap items-start justify-between gap-2 text-xs font-semibold text-on-surface-variant"
      title={labels('unsupported')}
    >
      <div className="grid gap-2">
        {labels('format')}
        <div className="flex flex-wrap gap-1.5">
          {['MP3', 'WAV', 'PCM', 'OGG'].map((format) => (
            <button
              type="button"
              key={format}
              disabled
              className="rounded-full bg-surface-low px-3 py-1 font-mono-tabular font-medium disabled:cursor-not-allowed"
            >
              {format}
            </button>
          ))}
        </div>
      </div>
      <div className="grid justify-items-end gap-2">
        {labels('stream')}
        <button
          type="button"
          role="switch"
          disabled
          aria-checked="false"
          aria-label={labels('stream')}
          className={cn('rounded-full bg-surface-low px-3 py-1 disabled:cursor-not-allowed')}
        >
          ●  {labels('off')}
        </button>
      </div>
    </div>
  );
}

export function SpeechPanel(props: SpeechProps) {
  return (
    <>
      <VoiceCard {...props} />
      <ListeningSettings />
      <Emotions {...props} />
      <Encodings />
    </>
  );
}

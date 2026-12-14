'use client';

import { useContext, useState, type ComponentProps } from 'react';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import { Slider } from '../../components/ui/slider';
import { useAudioStudioLabels } from './audio-studio-labels';
import { useMediaDraftEdit } from './media-draft';
import { PlaybackContext } from './speech-panel';
import { useWorkspaceLabels } from './workspace-labels';
import { control, useFieldFeedback } from './fields';
import type { AudioControls } from './audio-controls';

type SpeechProps = Pick<
  ComponentProps<typeof AudioControls>,
  'capabilities' | 'local' | 'draft' | 'update' | 'voices'
>;

export function AudioStudioSpeech(props: SpeechProps) {
  const labels = useWorkspaceLabels();
  const { capabilities, local } = props;
  return (
    <>
      <StudioVoices {...props} />
      <PlaybackRate />
      {(local === true || capabilities.fieldLimits?.instructions !== undefined) && (
        <Tone {...props} />
      )}
      {!local && capabilities.speechProtocol !== 'task' && (
        <div className="grid gap-1.5 text-[12.5px] font-semibold">
          {labels('format')}
          <span className="justify-self-start rounded-full bg-primary px-4 py-1.5 text-[11.5px] text-primary-foreground">
            MP3
          </span>
        </div>
      )}
    </>
  );
}

function StudioVoices({ capabilities, voices, draft, update }: SpeechProps) {
  const t = useTranslations('playground');
  const copy = useAudioStudioLabels();
  const edit = useMediaDraftEdit();
  const feedback = useFieldFeedback(t('voice'));
  const [expanded, setExpanded] = useState(false);
  const allowed = capabilities.voices?.length
    ? capabilities.voices
    : voices.map((option) => option.value);
  const options = Array.from(new Set(['', ...allowed]));
  const max = capabilities.fieldLimits?.voice;
  function change(voice: string) {
    edit?.();
    update({ voice });
  }
  if (allowed.length === 0)
    return (
      <label className="grid gap-2 text-[12.5px] font-semibold">
        {t('voice')}
        <input
          {...feedback}
          value={draft.voice}
          onChange={(event) => change(event.target.value)}
          className={control}
          placeholder={t('voicePlaceholder')}
          maxLength={max}
        />
      </label>
    );
  const first = options.slice(0, 4);
  if (!first.includes(draft.voice) && options.includes(draft.voice)) first[3] = draft.voice;
  const visible = expanded ? options : first;
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-semibold">{copy('preset')}</span>
        {options.length > 4 && (
          <button
            type="button"
            className="text-xs font-medium text-brand-teal hover:underline focus-visible:outline-2"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? t('close') : t('historyLoadMore')}
          </button>
        )}
      </div>
      <div
        role="group"
        aria-label={t('voice')}
        {...feedback}
        className="grid max-h-64 grid-cols-2 gap-2.5 overflow-auto p-0.5"
      >
        {visible.map((value) => {
          const label =
            voices.find((option) => option.value === value)?.label ?? (value || t('auto'));
          return (
            <button
              type="button"
              key={value}
              aria-pressed={draft.voice === value}
              disabled={value.length > (max ?? Infinity)}
              className="grid min-h-14 min-w-0 content-center gap-0.5 rounded-2xl bg-surface-subtle p-2.5 text-start hover:bg-surface-low focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-teal-50 aria-pressed:shadow-[inset_0_0_0_1.5px_var(--brand-teal)] disabled:opacity-50 dark:aria-pressed:bg-brand-teal/20"
              onClick={() => change(value)}
            >
              <span className="flex min-w-0 items-center justify-between gap-1 text-[12.5px] font-semibold">
                <span className="truncate" title={label}>
                  {label}
                </span>
                {draft.voice === value && (
                  <span className="size-2 shrink-0 rounded-full bg-brand-teal" />
                )}
              </span>
              {value && label !== value && (
                <span
                  className="truncate font-mono-tabular text-[11px] text-on-surface-variant"
                  title={value}
                >
                  {value}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PlaybackRate() {
  const context = useContext(PlaybackContext);
  const labels = useWorkspaceLabels();
  const locale = useFormattingLocale();
  const formatter = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const rate = context?.rate ?? 1;
  return (
    <div className="grid gap-1">
      <div className="flex flex-wrap justify-between gap-2 text-[12.5px] font-semibold">
        <span>{labels('speed')}</span>
        <bdi className="font-mono-tabular text-xs text-brand-teal">{formatter.format(rate)}×</bdi>
      </div>
      <Slider
        aria-label={labels('speed')}
        min={5}
        max={20}
        step={1}
        aria-valuetext={`${formatter.format(rate)}×`}
        value={rate * 10}
        onChange={(event) => context?.setRate(event.currentTarget.valueAsNumber / 10)}
        className="h-5 [&::-moz-range-thumb]:rounded-[50%] [&::-webkit-slider-thumb]:rounded-[50%]"
      />
      <div className="flex justify-between font-mono-tabular text-[10.5px] text-muted-foreground">
        {[0.5, 1, 1.5, 2].map((value) => (
          <bdi key={value}>{formatter.format(value)}×</bdi>
        ))}
      </div>
    </div>
  );
}

function Tone({ capabilities, draft, update }: SpeechProps) {
  const labels = useWorkspaceLabels();
  const t = useTranslations('playground');
  const edit = useMediaDraftEdit();
  const copy = useAudioStudioLabels();
  const feedback = useFieldFeedback(t('style'));
  const max = capabilities.fieldLimits?.instructions;
  function change(instructions: string) {
    edit?.();
    update({ instructions });
  }
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-2 text-[12.5px] font-semibold">
        <span>{copy('tone')}</span>
        <input
          {...feedback}
          type="text"
          value={draft.instructions}
          maxLength={max}
          onChange={(event) => change(event.target.value)}
          aria-label={t('style')}
          placeholder={t('style')}
          title={t('stylePlaceholder')}
          className="min-w-0 flex-1 rounded text-end text-xs font-normal text-on-surface-variant focus-visible:outline-2"
        />
      </div>
      <div className="flex flex-wrap gap-1.5">
        {[labels('neutral'), copy('warm'), labels('calm'), copy('excited')].map((value) => (
          <button
            type="button"
            key={value}
            disabled={value.length > (max ?? Infinity)}
            onClick={() => change(value)}
            aria-pressed={draft.instructions === value}
            className="min-w-0 flex-1 rounded-full bg-surface-low px-2 py-1.5 text-[11.5px] font-medium wrap-anywhere text-on-surface-variant hover:bg-surface-container focus-visible:outline-2 aria-pressed:bg-primary aria-pressed:font-semibold aria-pressed:text-primary-foreground disabled:opacity-50"
          >
            {value}
          </button>
        ))}
      </div>
    </div>
  );
}

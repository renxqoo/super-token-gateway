'use client';

import { cn } from '../../lib/cn';
import { Switch } from '../../components/ui/switch';
import { Slider } from '../../components/ui/slider';
import { useWorkspaceLabels } from './workspace-labels';
import { useId, useState } from 'react';
import type { PlaygroundValue } from '../model-content';
import {
  defaultMaxOutputTokens,
  operations,
  maxText,
  type PlaygroundExample,
  type PlaygroundModel,
} from './contract';
import { publishedDefaults, settingName, settingValues } from './settings-values';
import { useTranslations } from '../../lib/i18n';
import { Choice, control, Settings, useFieldFeedback } from './fields';
import type { chatSettings } from './publication';

export type ChatSettings = ReturnType<typeof chatSettings>;
export interface ChatDraft {
  maxOutputTokens: string;
  temperature: string;
  reasoningEffort: string;
  systemPrompt: string;
}

const sliderShape =
  '[&::-webkit-slider-thumb]:rounded-[50%] [&::-moz-range-thumb]:rounded-[50%] [&::-webkit-slider-runnable-track]:rounded-action [&::-moz-range-track]:rounded-action [&::-moz-range-progress]:rounded-action';

export function ChatSettingsPanel({
  settings,
  draft,
  onChange,
  disabled,
  reference,
  supportsTools,
}: {
  settings: ChatSettings;
  draft: ChatDraft;
  onChange: (changes: Partial<ChatDraft>) => void;
  disabled: boolean;
  reference: boolean;
  supportsTools?: boolean;
}) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  const systemFeedback = useFieldFeedback(t('systemPrompt'));
  const tokensFeedback = useFieldFeedback(t('maxOutputTokens'));
  const temperatureFeedback = useFieldFeedback(t('temperature'));
  const temperatureHintId = useId();
  const temperatureAllowed = allowsTemperature(draft.reasoningEffort);
  return (
    <Settings title={reference ? t('referenceSettings') : undefined}>
      {settings.reasoningEfforts.length > 0 && (
        <ReasoningChoice
          choices={settings.reasoningEfforts}
          value={draft.reasoningEffort}
          disabled={disabled}
          onChange={(value) =>
            onChange({ reasoningEffort: value, ...(value ? { temperature: '' } : {}) })
          }
        />
      )}
      {settings.temperature && (
        <div className="col-span-2 grid min-w-0 gap-2">
          <label className="flex min-w-0 items-center justify-between gap-2 text-xs font-semibold text-on-surface-variant">
            {t('temperature')}
            <input
              {...temperatureFeedback}
              aria-describedby={
                temperatureAllowed ? temperatureFeedback['aria-describedby'] : temperatureHintId
              }
              type="number"
              placeholder={t('auto')}
              className="w-16 rounded-full bg-surface-low px-2 py-0.5 text-center font-mono-tabular text-xs font-bold text-foreground focus-visible:outline-ring disabled:opacity-50 [&::-webkit-inner-spin-button]:appearance-none"
              value={draft.temperature}
              min={settings.temperature.min}
              max={settings.temperature.max}
              step="any"
              disabled={disabled || !temperatureAllowed}
              onChange={(event) => onChange({ temperature: event.target.value })}
            />
          </label>
          <Slider
            aria-label={t('temperatureSlider')}
            aria-valuetext={draft.temperature || t('auto')}
            className={cn(
              sliderShape,
              '-my-1 [--brand-secondary:var(--surface-container)] [&::-webkit-slider-thumb]:border-0 [&::-webkit-slider-thumb]:size-[18px] [&::-webkit-slider-thumb]:-mt-1.5',
            )}
            min={settings.temperature.min}
            max={settings.temperature.max}
            step={0.01}
            value={Number(draft.temperature || settings.temperature.min)}
            disabled={disabled || !temperatureAllowed}
            onChange={(event) => onChange({ temperature: event.target.value })}
          />
          {!temperatureAllowed && (
            <p id={temperatureHintId} className="text-xs text-muted-foreground">
              {t('temperatureReasoningHint', { effort: t('auto') })}
            </p>
          )}
        </div>
      )}
      <div className="col-span-2 grid grid-cols-2 items-start gap-4">
        <div className="grid min-w-0 gap-2">
          <label className="grid gap-2 text-xs font-semibold text-on-surface-variant">
            {labels('maxTokens')}
            <input
              {...tokensFeedback}
              type="number"
              aria-label={t('maxOutputTokens')}
              className="h-8 w-full min-w-0 rounded-xl bg-surface-low px-3.5 font-mono-tabular text-xs font-semibold text-foreground focus-visible:outline-ring"
              value={draft.maxOutputTokens}
              min={1}
              max={settings.maxOutputTokens}
              placeholder={String(settings.maxOutputTokens)}
              disabled={disabled}
              onChange={(e) => onChange({ maxOutputTokens: e.target.value })}
            />
          </label>
          <Slider
            aria-label={t('maxOutputTokens')}
            min={1}
            max={settings.maxOutputTokens}
            step={1}
            className={cn(
              sliderShape,
              '-my-2 h-5 [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-thumb]:-mt-1.5 [&::-webkit-slider-thumb]:size-4 [--brand-secondary:var(--surface-container)]',
            )}
            disabled={disabled}
            value={Number(
              draft.maxOutputTokens || Math.min(defaultMaxOutputTokens, settings.maxOutputTokens),
            )}
            onChange={(e) => onChange({ maxOutputTokens: e.target.value })}
          />
        </div>
        <div className="grid min-w-0 gap-2 text-xs text-on-surface-variant">
          <span className="font-semibold">{labels('tools')}</span>
          <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1">
            <Switch
              aria-label={labels('tools')}
              disabled
              checked={false}
              className="h-7 w-12 p-1 disabled:opacity-100"
            />
            <span className="text-[11px] leading-4">
              {supportsTools ? labels('toolsOff') : labels('unsupported')}
            </span>
          </div>
        </div>
      </div>
      <details
        open={Boolean(draft.systemPrompt || systemFeedback['aria-invalid'])}
        className="col-span-2 min-w-0 rounded-2xl bg-surface-low px-4 py-2.5 text-xs font-medium text-on-surface-variant"
      >
        <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
          <span>{t('systemPrompt')}</span> ({labels('optional')})
        </summary>
        <textarea
          {...systemFeedback}
          aria-label={t('systemPrompt')}
          rows={3}
          className={`${control} mt-2`}
          value={draft.systemPrompt}
          maxLength={maxText}
          disabled={disabled}
          onChange={(event) => onChange({ systemPrompt: event.target.value })}
        />
      </details>
    </Settings>
  );
}

function ReasoningChoice({
  choices,
  value,
  disabled,
  onChange,
}: {
  choices: ChatSettings['reasoningEfforts'];
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  const labels = useWorkspaceLabels();
  const t = useTranslations('playground');
  const standard =
    choices.length === 3 &&
    choices.every((option, i) => option.value === ['low', 'medium', 'high'][i]);
  const feedback = useFieldFeedback(t('reasoningEffort'));
  if (!standard)
    return (
      <div className="col-span-2">
        <Choice
          variant="pills"
          label={t('reasoningEffort')}
          disabled={disabled}
          value={value}
          onChange={onChange}
          options={[{ value: '', label: t('auto') }, ...choices]}
        />
      </div>
    );
  return (
    <div
      className="col-span-2 grid gap-2 text-xs font-semibold text-on-surface-variant"
      role="group"
      aria-label={t('reasoningEffort')}
      {...feedback}
    >
      <div className="flex items-center justify-between gap-2">
        <span>{labels('reasoning')}</span>
        <button
          type="button"
          title={labels('modelDefault')}
          aria-pressed={!value}
          onClick={() => onChange('')}
          disabled={disabled}
          className="rounded-full px-2 text-[11px] font-medium text-on-surface-variant hover:underline focus-visible:outline-2 aria-pressed:text-foreground"
        >
          {t('auto')}
        </button>
      </div>
      <div className="grid grid-cols-3 gap-2 rounded-full bg-surface-low p-1">
        {(['low', 'medium', 'high'] as const).map((level, index) => (
          <button
            type="button"
            key={level}
            aria-pressed={level === value}
            disabled={disabled}
            onClick={() => onChange(value === level ? '' : level)}
            className="min-w-0 rounded-full px-1 py-1.5 font-medium wrap-anywhere hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-primary aria-pressed:font-semibold aria-pressed:text-primary-foreground aria-pressed:shadow-sm"
          >
            {choices[index].label === level ? labels(level) : choices[index].label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function resolveChatDraft(draft: ChatDraft, settings: ChatSettings) {
  const maxOutputTokens =
    draft.maxOutputTokens === ''
      ? Math.min(defaultMaxOutputTokens, settings.maxOutputTokens)
      : Number(draft.maxOutputTokens);
  const temperature = draft.temperature === '' ? undefined : Number(draft.temperature);
  const reasoningEffort = draft.reasoningEffort || undefined;
  if (maxOutputTokens !== undefined && !validTokenLimit(maxOutputTokens, settings.maxOutputTokens))
    return null;
  if (
    temperature !== undefined &&
    (!settings.temperature ||
      !Number.isFinite(temperature) ||
      temperature < settings.temperature.min ||
      temperature > settings.temperature.max)
  )
    return null;
  if (
    reasoningEffort &&
    (temperature !== undefined ||
      !settings.reasoningEfforts.some(({ value }) => value === reasoningEffort))
  )
    return null;
  if (draft.systemPrompt.length > maxText) return null;
  return { maxOutputTokens, temperature, reasoningEffort };
}

function validTokenLimit(value: number, maximum: number) {
  return Number.isInteger(value) && value >= 1 && value <= maximum;
}

export function defaultChatDraft(settings: ChatSettings): ChatDraft {
  return {
    maxOutputTokens: String(Math.min(defaultMaxOutputTokens, settings.maxOutputTokens)),
    temperature: '',
    reasoningEffort: '',
    systemPrompt: '',
  };
}

function mergeChatPreset(
  current: ChatDraft,
  values: Record<string, PlaygroundValue>,
  settings?: ChatSettings,
) {
  let draft = { ...current };
  let skipped = false;
  for (const [source, value] of Object.entries(values)) {
    const name = source === 'system_prompt' ? 'systemPrompt' : source;
    if (!['systemPrompt', 'maxOutputTokens', 'temperature', 'reasoningEffort'].includes(name)) {
      skipped = true;
      continue;
    }
    const draftValue = typeof value === 'number' || typeof value === 'string' ? String(value) : '';
    const candidate = { ...draft, [name]: draftValue };
    if (draftValue && (!settings || resolveChatDraft(candidate, settings))) draft = candidate;
    else skipped = true;
  }
  return { draft, skipped };
}

function reconcileChatDraft(draft: ChatDraft, settings: ChatSettings) {
  const { systemPrompt, ...values } = draft;
  return { ...mergeChatPreset(defaultChatDraft(settings), values, settings).draft, systemPrompt };
}

export function useChatFormSettings(
  model: PlaygroundModel,
  settings: ChatSettings,
  { setDraft, restored }: { setDraft: (value: string) => void; restored?: ChatDraft },
) {
  function initialSettings() {
    return mergeChatPreset(
      defaultChatDraft(settings),
      publishedDefaults(model.referenceFields),
      settings,
    ).draft;
  }
  const [settingsDraft, setSettingsDraft] = useState(() =>
    restored ? reconcileChatDraft(restored, settings) : initialSettings(),
  );
  const [previousAvailability, setPreviousAvailability] = useState(model.availability);
  if (previousAvailability !== model.availability) {
    setPreviousAvailability(model.availability);
    if (model.availability === undefined)
      setSettingsDraft(reconcileChatDraft(settingsDraft, settings));
  }
  const [selectedPreset, setSelectedPreset] = useState<PlaygroundExample>();
  const [presetSkipped, setPresetSkipped] = useState(false);
  function changeSettings(changes: Partial<ChatDraft>) {
    setSettingsDraft((previous) => ({ ...previous, ...changes }));
  }
  function referenceChange(name: string, value: PlaygroundValue | undefined) {
    const field = settingName(name);
    if (!['maxOutputTokens', 'temperature', 'reasoningEffort'].includes(field)) return;
    if (value === undefined || typeof value === 'string' || typeof value === 'number')
      changeSettings({ [field]: value === undefined ? '' : String(value) });
  }
  function applyExample(example: PlaygroundExample) {
    setSelectedPreset(example);
    if (example.prompt && example.prompt.length <= maxText) setDraft(example.prompt);
    const { draft, skipped } = mergeChatPreset(
      settingsDraft,
      settingValues(example.settings),
      model.availability ? undefined : settings,
    );
    setSettingsDraft(draft);
    setPresetSkipped(skipped || example.prompt.length > maxText);
  }
  function reset() {
    setDraft('');
    setSelectedPreset(undefined);
    setPresetSkipped(false);
    setSettingsDraft(initialSettings());
  }
  return {
    reset,
    applyExample,
    selectedPreset,
    referenceChange,
    settingsDraft,
    changeSettings,
    presetSkipped,
  };
}

function allowsTemperature(effort: string) {
  return !effort;
}

export function chatInput(
  { model, prompt }: { model: string; prompt: string },
  draft: ChatDraft,
  settings: ChatSettings,
) {
  const { systemPrompt, ...fields } = draft;
  return {
    model,
    operation: operations.chat,
    prompt,
    settings: {
      ...(resolveChatDraft(draft, settings) ?? fields),
      systemPrompt: systemPrompt || undefined,
    },
  };
}

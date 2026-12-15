'use client';
import { type ComponentProps, useId } from 'react';
import { Slider } from '../../components/ui/slider';
import { Switch } from '../../components/ui/switch';
import { useTranslations } from '../../lib/i18n';
import { maxText } from './contract';
import type { ChatSettingsPanel } from './chat-settings';
import { useFieldFeedback } from './fields';
import { useWorkspaceLabels } from './workspace-labels';

type Settings = ComponentProps<typeof ChatSettingsPanel>;
export const studioToggle =
  'h-[22px] data-checked:bg-brand-teal [&_[data-slot=switch-thumb]]:size-4 [&_[data-checked]]:translate-x-[18px] rtl:[&_[data-checked]]:-translate-x-[18px]';

export function StudioChatSettings({ settings, draft, disabled, reference, onChange }: Settings) {
  const t = useTranslations('playground');
  const feedback = useFieldFeedback(t('systemPrompt'));
  const limited = Boolean(draft.reasoningEffort);
  return (
    <div className="grid min-w-0 gap-4 text-xs font-medium text-on-surface-variant">
      {reference && <p>{t('referenceSettings')}</p>}
      <label className="mb-1 grid gap-2 font-semibold text-foreground">
        {t('systemPrompt')}
        <textarea
          {...feedback}
          value={draft.systemPrompt}
          rows={3}
          maxLength={maxText}
          disabled={disabled}
          className="w-full min-w-0 resize-y rounded-2xl bg-surface-low p-3.5 text-[13px] leading-relaxed font-normal text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          onChange={(event) => onChange({ systemPrompt: event.target.value })}
        />
      </label>
      {settings.temperature && (
        <StudioRange
          {...settings.temperature}
          label={t('temperature')}
          sliderLabel={t('temperatureSlider')}
          value={draft.temperature}
          step={0.01}
          disabled={disabled || limited}
          hint={limited ? t('temperatureReasoningHint', { effort: t('auto') }) : undefined}
          onChange={(temperature) => onChange({ temperature })}
        />
      )}
      <StudioRange
        min={1}
        max={settings.maxOutputTokens}
        label={t('maxOutputTokens')}
        value={draft.maxOutputTokens}
        step={1}
        disabled={disabled}
        onChange={(maxOutputTokens) => onChange({ maxOutputTokens })}
      />
      {settings.reasoningEfforts.length > 0 && (
        <ReasoningControl {...{ settings, draft, disabled, onChange }} />
      )}
    </div>
  );
}

function StudioRange({
  label,
  sliderLabel,
  value,
  min,
  max,
  step,
  disabled,
  hint,
  onChange,
}: {
  label: string;
  sliderLabel?: string;
  value: string;
  min: number;
  max: number;
  step: number;
  disabled: boolean;
  hint?: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations('playground');
  const feedback = useFieldFeedback(label);
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1.5">
      <label className="flex min-w-0 items-center justify-between gap-2">
        {label}
        <input
          {...feedback}
          type="number"
          aria-describedby={hint ? id : feedback['aria-describedby']}
          value={value}
          placeholder={t('auto')}
          min={min}
          max={max}
          step={step === 1 ? 1 : 'any'}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className="w-24 min-w-0 rounded bg-transparent text-end font-mono-tabular font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-inner-spin-button]:appearance-none"
        />
      </label>
      <Slider
        className="h-6 [&::-moz-range-thumb]:rounded-[50%] [&::-webkit-slider-thumb]:rounded-[50%] [--brand-secondary:var(--surface-container)] [&::-webkit-slider-thumb]:-mt-[5px] [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:bg-brand-teal [&::-moz-range-thumb]:bg-brand-teal"
        aria-label={sliderLabel ?? label}
        aria-valuetext={value || t('auto')}
        value={value ? Number(value) : min}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint && <p id={id}>{hint}</p>}
    </div>
  );
}

function ReasoningControl({ settings, draft, disabled, onChange }: Omit<Settings, 'reference'>) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  const feedback = useFieldFeedback(t('reasoningEffort'));
  const options = settings.reasoningEfforts;
  const enabled = Boolean(draft.reasoningEffort);
  const fallback = options.find((item) => item.value === 'medium') ?? options[0];
  function select(reasoningEffort: string) {
    onChange({ reasoningEffort, ...(reasoningEffort ? { temperature: '' } : {}) });
  }
  return (
    <div className="flex min-w-0 items-center justify-between gap-2">
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-foreground">
        {t('reasoningEffort')}
        <select
          {...feedback}
          className="max-w-full rounded-full bg-surface-low px-2 py-1 text-[11px] text-on-surface-variant focus-visible:outline-2 focus-visible:outline-ring"
          value={draft.reasoningEffort}
          disabled={disabled}
          onChange={(event) => select(event.target.value)}
        >
          <option value="">{t('auto')}</option>
          {options.map(({ value, label }) => (
            <option value={value} key={value}>
              {label === value && (value === 'low' || value === 'medium' || value === 'high')
                ? labels(value)
                : label}
            </option>
          ))}
        </select>
      </label>
      <Switch
        checked={enabled}
        disabled={disabled}
        className={studioToggle}
        aria-label={t('reasoningEffort')}
        onCheckedChange={(checked) => select(checked ? fallback.value : '')}
      />
    </div>
  );
}

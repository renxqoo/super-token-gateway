'use client';

import { ChoicePills } from './choice-pills';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Radio } from '@base-ui/react/radio';
import { ChevronDown, History, Maximize2 } from 'lucide-react';
import { createContext, useContext, useId, useState, type RefObject, type ReactNode } from 'react';
import type { MediaKind } from './contract';
import { CreationStyle, MediaDialog } from './creation-style';
import { useMediaDraftEdit } from './media-draft';
import { cn } from '../../lib/cn';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import { Select } from '../../components/ui/select';

export const control =
  'w-full min-w-0 rounded-xl border border-transparent bg-surface-low px-3.5 py-2.5 text-sm text-foreground placeholder:text-text-tertiary transition-all focus-visible:border-brand-sky/40 focus-visible:bg-surface-lowest focus-visible:ring-2 focus-visible:ring-brand-sky/20 focus-visible:outline-none disabled:opacity-50';
export const labelStyle = 'text-xs font-semibold text-foreground';
export const iconButton =
  'inline-grid min-h-8 min-w-8 shrink-0 place-items-center rounded-full text-on-surface-variant hover:bg-surface-low hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40';

export const FieldFeedback = createContext<{ label: string; id: string } | null>(null);

export function useFieldFeedback(label: string) {
  const feedback = useContext(FieldFeedback);
  return feedback?.label === label
    ? { 'aria-invalid': true as const, 'aria-describedby': feedback.id }
    : {};
}

export function Choice({
  label,
  value,
  onChange,
  options,
  disabled,
  variant = 'select',
  displayLabel,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label?: string }[];
  disabled?: boolean;
  displayLabel?: string;
  variant?:
    | 'audio'
    | 'task'
    | 'ratios'
    | 'video'
    | 'camera'
    | 'select'
    | 'segments'
    | 'dropdown'
    | 'pills'
    | 'modes';
}) {
  const feedback = useFieldFeedback(label);
  const editDraft = useMediaDraftEdit();
  function select(next: string) {
    editDraft?.();
    onChange(next);
  }
  if (
    ['modes', 'pills', 'ratios', 'video', 'audio'].includes(variant) &&
    options.some((option) => option.value === value)
  ) {
    return <ChoicePills {...{ feedback, label, value, onChange, options, disabled, variant }} />;
  }
  if (variant === 'dropdown') {
    const shortcuts = ['1:1', '16:9', '9:16', '4:3']
      .filter((ratio) => ratio !== value && options.some((option) => option.value === ratio))
      .slice(0, 3);
    return (
      <div className="grid min-w-0 gap-2 text-xs font-semibold text-foreground">
        <span>{label}</span>
        <div className="flex flex-wrap gap-2">
          <Select
            {...feedback}
            label={label}
            value={value || null}
            disabled={disabled}
            onValueChange={select}
            options={options.map((option) => ({ ...option, label: option.label ?? option.value }))}
            className="min-h-8 min-w-13 flex-1 justify-center gap-1 rounded-[9999px] bg-primary px-1 py-1 text-xs text-primary-foreground hover:bg-primary-hover focus-visible:bg-primary focus-visible:outline-2 focus-visible:outline-ring [&_svg]:size-3 [&_svg]:text-current"
          />
          {shortcuts.map((ratio) => (
            <button
              key={ratio}
              type="button"
              disabled={disabled}
              onClick={() => select(ratio)}
              className="min-h-8 min-w-11 flex-1 rounded-full bg-surface-low px-1 text-xs font-medium text-on-surface-variant hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-ring"
            >
              {ratio}
            </button>
          ))}
        </div>
      </div>
    );
  }
  if (variant === 'segments')
    return (
      <fieldset className="grid min-w-0 gap-2">
        <legend className="sr-only">{label}</legend>
        <RadioGroup
          value={value}
          disabled={disabled}
          aria-label={label}
          onValueChange={select}
          className="grid min-w-0 grid-cols-2 gap-1.5 rounded-xl bg-surface-low p-1"
        >
          {options.map((option) => (
            <Radio.Root
              key={option.value}
              value={option.value}
              {...feedback}
              className="inline-flex min-h-8 min-w-0 cursor-pointer items-center justify-center rounded-lg px-3 py-1.5 text-center text-xs font-medium text-on-surface-variant transition-all hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-checked:bg-card data-checked:font-semibold data-checked:text-foreground data-checked:shadow-xs data-disabled:opacity-45"
            >
              {option.label ?? option.value}
            </Radio.Root>
          ))}
        </RadioGroup>
      </fieldset>
    );
  return (
    <label className="grid min-w-0 gap-1.5 text-xs font-semibold text-on-surface-variant">
      {displayLabel ?? label}
      <span className="relative block">
        <select
          aria-label={label}
          {...feedback}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          className={cn(
            control,
            'h-10 appearance-none pe-9 text-xs font-medium',
            variant === 'task' && 'h-11 rounded-2xl ps-4 text-sm disabled:opacity-100',
            variant === 'camera' && 'h-7 py-1',
          )}
        >
          {!value && !options.some((option) => !option.value) && (
            <option value="" disabled>
              {label}
            </option>
          )}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label ?? option.value}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden
          className="pointer-events-none absolute end-3 top-1/2 size-3.5 -translate-y-1/2 text-on-surface-variant"
        />
      </span>
    </label>
  );
}

const promptHeight = { audio: 'h-28', video: 'min-h-[88px] p-3.5', image: 'min-h-[92px]' };
export function PromptField({
  label,
  placeholder,
  value,
  onChange,
  maxLength,
  recent,
  compact,
  required,
  inputRef,
  kind,
  displayLabel,
}: {
  kind?: MediaKind;
  displayLabel?: string;
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  recent?: string;
  compact?: boolean;
  required?: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const t = useTranslations('playground');
  const creation = useContext(CreationStyle);
  const creationMessages = useTranslations();
  const formatting = new Intl.NumberFormat(useFormattingLocale());
  const id = useId();
  const [open, setOpen] = useState(false);
  const feedback = useFieldFeedback(label);
  const props = {
    ...feedback,
    value,
    placeholder,
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => onChange(event.target.value),
  };
  return (
    <div
      className={cn(
        'grid gap-2',
        kind && 'group/prompt gap-1.5 pb-1.5',
        kind === 'video' && 'pt-1.5 pb-3',
      )}
    >
      <div
        className={cn(
          'flex min-h-5 items-center gap-1',
          kind &&
            'h-4 min-h-4 [&_button]:opacity-0 group-hover/prompt:[&_button]:opacity-100 focus-within:[&_button]:opacity-100',
        )}
      >
        <label htmlFor={id} className={cn(labelStyle, kind && 'text-on-surface-variant')}>
          {displayLabel ?? label}
          {!kind && required && (
            <span aria-hidden className="ms-1 text-destructive">
              *
            </span>
          )}
        </label>
        {recent && (
          <button
            type="button"
            title={t('recentPrompt')}
            aria-label={t('recentPrompt')}
            className={iconButton}
            onClick={() => onChange(recent)}
          >
            <History className="size-3.5" />
          </button>
        )}
        <button
          type="button"
          title={t('expand')}
          aria-label={t('expand')}
          className={cn(iconButton, 'ms-auto min-h-6')}
          onClick={() => setOpen(true)}
        >
          <Maximize2 className="size-3.5" />
        </button>
      </div>
      <div className="overflow-hidden rounded-2xl bg-surface-low focus-within:bg-surface-lowest focus-within:ring-2 focus-within:ring-brand-sky/25">
        <textarea
          id={id}
          aria-label={label}
          ref={inputRef}
          {...props}
          required={required}
          className={cn(
            'block w-full resize-y border-0 bg-transparent px-4 py-3 text-sm leading-relaxed text-foreground placeholder:text-text-tertiary focus:outline-none',
            compact ? 'min-h-16' : 'min-h-[92px]',
            creation && 'min-h-28 p-3.5 text-[13.5px]',
            kind && 'resize-none p-4 leading-5',
            kind && promptHeight[kind],
          )}
        />
        {creation && (
          <div className="mx-3.5 flex items-center justify-between gap-3 border-t border-divider py-2 font-mono-tabular text-[11px] text-text-tertiary">
            <span>
              {formatting.format(Array.from(value).length)}
              {maxLength !== undefined && ` / ${formatting.format(maxLength)}`}
            </span>
            <button
              type="button"
              onClick={() => onChange('')}
              className="rounded px-1.5 py-0.5 font-sans font-medium text-on-surface-variant hover:text-foreground"
            >
              {creationMessages('creation.clear')}
            </button>
          </div>
        )}
      </div>
      <MediaDialog title={label} closeLabel={t('close')} open={open} onOpenChange={setOpen}>
        <textarea
          {...props}
          aria-label={label}
          className="min-h-48 w-full resize-y rounded-xl bg-surface-low p-4 text-sm text-foreground focus-visible:outline-ring"
        />
      </MediaDialog>
    </div>
  );
}

export { ReferenceField } from './reference-field';

export function Settings({
  children,
  title,
  rowGap,
}: {
  children: ReactNode;
  title?: string;
  rowGap?: 'video';
}) {
  const t = useTranslations('playground');
  const creation = useContext(CreationStyle);
  return (
    <fieldset
      className={cn(
        'grid min-w-0 grid-cols-2 gap-3',
        !creation && 'gap-x-4 gap-y-5',
        rowGap === 'video' && 'gap-y-6',
      )}
    >
      <legend className={cn(labelStyle, 'mb-3', (creation || !title) && 'sr-only')}>
        {title ?? t('settings')}
      </legend>
      {children}
    </fieldset>
  );
}

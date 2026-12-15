'use client';
import { useRef } from 'react';
import { cn } from '../../lib/cn';
import type { Choice, useFieldFeedback } from './fields';
import { useMediaDraftEdit } from './media-draft';
function preferredVideoOptions(options: Parameters<typeof Choice>[0]['options']) {
  const values = options.map((item) => item.value);
  if (values.includes('16:9')) return ['16:9', '9:16', '1:1'];
  if (values.includes('8') && values.includes('5')) return ['5', '8', '10'];
  return [];
}
function visibleChoices(
  options: Parameters<typeof Choice>[0]['options'],
  value: string,
  image: boolean,
) {
  const limit = image ? 4 : 3;
  if (options.length <= limit) return options;
  const preferred = image ? ['1:1', '16:9', '9:16', '4:3'] : preferredVideoOptions(options);
  const ordered = Array.from(new Set([...preferred, ...options.map((option) => option.value)]));
  const visible = ordered
    .filter((key) => options.some((option) => option.value === key))
    .slice(0, limit);
  if (!visible.includes(value)) visible[limit - 1] = value;
  return visible
    .map((key) => options.find((option) => option.value === key))
    .filter((option) => option !== undefined);
}

function isImage(variant?: string) {
  return variant === 'pills' || variant === 'ratios';
}
function hideLabel(variant?: string) {
  return variant === 'modes' || variant === 'audio';
}
function isVideo(variant?: string) {
  return variant === 'video' || variant === 'modes';
}
export function ChoicePills({
  label,
  value,
  onChange,
  options,
  disabled,
  variant,
  feedback,
}: Parameters<typeof Choice>[0] & { feedback: ReturnType<typeof useFieldFeedback> }) {
  const editDraft = useMediaDraftEdit();
  const select = useRef<HTMLSelectElement>(null);
  const visible = visibleChoices(options, value, variant === 'ratios');
  const selected = visible.findIndex((option) => option.value === value);
  const positions = ['order-1', 'order-2', 'order-3', 'order-4'];
  const pill = cn(
    'min-h-8 min-w-0 flex-1 cursor-pointer rounded-full px-2 py-1.5 text-center text-xs font-medium focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
    isVideo(variant) && 'min-h-7 rounded-xl',
    variant === 'audio' && 'min-h-7',
  );
  return (
    <div className="grid min-w-0 gap-1.5">
      <span
        className={hideLabel(variant) ? 'sr-only' : 'text-xs font-semibold text-on-surface-variant'}
      >
        {label}
      </span>
      <div
        className={cn(
          'flex min-w-0 flex-wrap items-stretch gap-1.5',
          variant === 'modes' && 'rounded-2xl bg-surface-low p-1',
          variant === 'ratios' && 'gap-2',
          visible.length === 3 && 'grid grid-cols-3',
          variant === 'ratios' && visible.length === 4 && 'grid grid-cols-4',
          options.length === 1 && 'w-fit',
        )}
      >
        <div
          className={cn(
            pill,
            positions[selected],
            'relative grid place-items-center bg-primary p-0 font-semibold text-primary-foreground focus-within:outline-2 focus-within:outline-ring',
            options.length === 1 && 'flex-none',
          )}
        >
          {variant === 'modes' && (
            <span aria-hidden="true" className="block w-full min-w-0 px-2 py-1.5 wrap-anywhere">
              {visible[selected].label ?? value}
            </span>
          )}
          <select
            ref={select}
            {...feedback}
            aria-label={label}
            value={value}
            disabled={disabled}
            className={cn(
              'h-full w-full min-w-0 cursor-pointer rounded-[inherit] bg-primary px-2 py-1.5 text-primary-foreground [text-align-last:center] focus-visible:outline-none disabled:cursor-not-allowed',
              variant === 'modes' && 'absolute inset-0 opacity-0',
              'appearance-none',
              options.length === 1 && 'px-4',
            )}
            onChange={(event) => onChange(event.target.value)}
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label ?? option.value}
              </option>
            ))}
          </select>
        </div>
        {visible.map(
          (option, index) =>
            index !== selected && (
              <button
                type="button"
                key={option.value}
                disabled={disabled}
                className={cn(
                  pill,
                  positions[index],
                  'bg-surface-low wrap-anywhere text-on-surface-variant hover:bg-surface-container hover:text-foreground',
                  isImage(variant) && 'bg-surface-container',
                )}
                onClick={() => {
                  editDraft?.();
                  select.current?.focus();
                  onChange(option.value);
                }}
              >
                {option.label ?? option.value}
              </button>
            ),
        )}
      </div>
    </div>
  );
}

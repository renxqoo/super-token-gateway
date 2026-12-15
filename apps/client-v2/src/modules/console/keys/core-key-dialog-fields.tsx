'use client';

import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { cn } from '../../../lib/cn';
import { useTranslations } from '../../../lib/i18n';
import { utf8ByteLength } from './key-form-helpers';

export function KeyNameInput({
  value,
  pending,
  errorMessage,
  maxLength = 50,
  onChange,
}: {
  value: string;
  pending: boolean;
  errorMessage: string | null;
  maxLength?: number | null;
  onChange: (value: string) => void;
}) {
  const t = useTranslations('console.keyPage');
  const length = utf8ByteLength(value.trim());
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label className="text-[13px] font-semibold text-foreground" htmlFor="core-key-name">
          {t('nameLabel')}
        </label>
        {maxLength !== null && length > 35 && (
          <span
            className={cn(
              'font-mono-tabular text-xs',
              length > maxLength ? 'font-medium text-rose-700' : 'text-on-surface-variant',
            )}
          >
            {length} / {maxLength}
          </span>
        )}
      </div>
      <Input
        id="core-key-name"
        className="h-11 w-full rounded-xl border border-transparent bg-surface-low px-3.5 text-[14px] font-medium text-foreground shadow-none transition-all focus-visible:border-brand-secondary/40 focus-visible:ring-2 focus-visible:ring-brand-secondary/15"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={pending}
        autoComplete="off"
        placeholder={t('namePlaceholder')}
        aria-invalid={errorMessage !== null}
        aria-describedby={errorMessage ? 'core-key-name-error' : undefined}
      />
      {errorMessage && (
        <p id="core-key-name-error" role="alert" className="text-xs font-medium text-rose-700">
          {errorMessage}
        </p>
      )}
    </div>
  );
}

export function ModelScopeHeader({
  modelMode,
  selectedCount,
  disabled,
  onModeChange,
}: {
  modelMode: 'all' | 'specific';
  selectedCount: number;
  disabled: boolean;
  onModeChange: (mode: 'all' | 'specific') => void;
}) {
  const t = useTranslations('console.keyPage');
  const creation = useTranslations('keyCreation');
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-[13px] font-semibold text-foreground">{creation('modelsLabel')}</span>
      <div className="inline-flex rounded-full bg-surface-container p-0.5" role="group">
        <button
          type="button"
          disabled={disabled}
          aria-pressed={modelMode === 'all'}
          onClick={() => onModeChange('all')}
          className={cn(
            'rounded-full px-3 py-1 text-xs transition-all',
            modelMode === 'all'
              ? 'bg-card font-semibold text-foreground shadow-xs'
              : 'font-medium text-on-surface-variant hover:text-foreground',
          )}
        >
          {t('modelModeAll')}
        </button>
        <button
          type="button"
          id="core-key-models"
          disabled={disabled}
          aria-pressed={modelMode === 'specific'}
          onClick={() => onModeChange('specific')}
          className={cn(
            'rounded-full px-3 py-1 text-xs transition-all',
            modelMode === 'specific'
              ? 'bg-card font-semibold text-foreground shadow-xs'
              : 'font-medium text-on-surface-variant hover:text-foreground',
          )}
        >
          {t('modelModeSpecific')}
          {selectedCount > 0 && <span className="ms-1 tabular-nums">({selectedCount})</span>}
        </button>
      </div>
    </div>
  );
}

export function KeyDialogFooter({
  summary,
  isEdit,
  pending,
  onCancel,
}: {
  summary?: string;
  isEdit: boolean;
  pending: boolean;
  onCancel: () => void;
}) {
  const t = useTranslations('console.keyPage');
  let submitLabel = t(pending ? 'creating' : 'create');
  if (isEdit) submitLabel = t(pending ? 'saving' : 'saveChanges');
  return (
    <div className="mt-1 flex items-center justify-between gap-3 border-t border-outline-variant/20 pt-5">
      {summary && (
        <span className="hidden truncate text-xs text-on-surface-variant tabular-nums sm:inline">
          {summary}
        </span>
      )}
      <div className="ms-auto flex items-center gap-3">
        <Button
          type="button"
          variant="ghost"
          onClick={onCancel}
          className="h-10 rounded-full px-4 text-[13.5px] font-medium text-on-surface-variant hover:bg-surface-low hover:text-foreground"
        >
          {t('cancel')}
        </Button>
        <Button
          type="submit"
          disabled={pending}
          className="h-10 rounded-full bg-inverse-surface px-5 text-[13.5px] font-semibold text-surface-lowest hover:opacity-90"
        >
          <span>{submitLabel}</span>
          <span aria-hidden="true">→</span>
        </Button>
      </div>
    </div>
  );
}

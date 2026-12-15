'use client';

import { RotateCcw } from 'lucide-react';
import { useId } from 'react';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { useTranslations } from '../../../lib/i18n';

export function CoreUsageFilters({
  model,
  modelOptions,
  pending,
  hasActiveFilters,
  onModel,
  onApply,
  onReset,
}: {
  model: string;
  modelOptions: readonly string[];
  pending: boolean;
  hasActiveFilters: boolean;
  onModel: (value: string) => void;
  onApply: () => void;
  onReset: () => void;
}) {
  const t = useTranslations('analytics.core');
  const modelListId = useId();
  return (
    <form
      className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) onApply();
      }}
    >
      <Input
        list={modelListId}
        aria-label={t('model')}
        value={model}
        onChange={(event) => onModel(event.target.value)}
        maxLength={200}
        placeholder={t('modelPlaceholder')}
        className="h-9 min-w-24 flex-1 sm:min-w-36 rounded-lg border-border bg-canvas px-3 text-[13px] placeholder:text-on-surface-variant sm:max-w-72"
      />
      <datalist id={modelListId}>
        {modelOptions.map((option) => (
          <option key={option} value={option} />
        ))}
      </datalist>
      <Button
        type="submit"
        size="sm"
        disabled={pending}
        className="min-h-9 rounded-lg px-3 text-[13px]"
      >
        {t('apply')}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        disabled={pending || !hasActiveFilters}
        aria-label={t('resetFilters')}
        title={t('resetFilters')}
        onClick={onReset}
        className="size-9 min-h-9 rounded-lg"
      >
        <RotateCcw aria-hidden="true" />
      </Button>
    </form>
  );
}

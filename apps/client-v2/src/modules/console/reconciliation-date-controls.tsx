'use client';

import { useState, type ReactNode } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import {
  computePresetRange,
  formatDateInputValue,
  resolveCustomDateRange,
  type DateRangeSelection,
  type ReconciliationDatePreset,
} from './date-range';

const PRESETS: readonly { value: ReconciliationDatePreset; key: string }[] = [
  { value: 'today', key: 'presetToday' },
  { value: 'yesterday', key: 'presetYesterday' },
  { value: '7d', key: 'preset7d' },
  { value: '30d', key: 'preset30d' },
  { value: 'this_month', key: 'presetThisMonth' },
  { value: 'last_month', key: 'presetLastMonth' },
  { value: 'custom', key: 'presetCustom' },
];

export function ReconciliationDateControls({
  preset,
  range,
  disabled = false,
  trailing,
  onPresetChange,
  onRangeChange,
}: {
  preset: ReconciliationDatePreset;
  range: DateRangeSelection;
  disabled?: boolean;
  trailing?: ReactNode;
  onPresetChange: (preset: ReconciliationDatePreset, nextRange: DateRangeSelection) => void;
  onRangeChange: (nextRange: DateRangeSelection) => void;
}) {
  const t = useTranslations('analytics.core');
  const first = formatDateInputValue(range.from, 'local');
  const last = formatDateInputValue(new Date(Date.parse(range.to) - 1).toISOString(), 'local');
  const [draft, setDraft] = useState<{ start: string; end: string } | null>(null);
  const startDate = draft?.start ?? first;
  const endDate = draft?.end ?? last;
  const [invalidCustom, setInvalidCustom] = useState(false);

  function selectPreset(next: ReconciliationDatePreset) {
    setDraft(null);
    setInvalidCustom(false);
    onPresetChange(next, next === 'custom' ? range : computePresetRange(next, 'local'));
  }

  function applyCustomRange() {
    const resolved = draft ? resolveCustomDateRange(startDate, endDate, 'local') : range;
    setInvalidCustom(!resolved);
    if (!resolved) return;
    setDraft(null);
    onRangeChange(resolved);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label={t('presetCustom')}
          className="flex min-w-0 flex-wrap items-center gap-1"
        >
          {PRESETS.map((item) => {
            const active = preset === item.value;
            return (
              <button
                key={item.value}
                type="button"
                aria-pressed={active}
                disabled={disabled}
                onClick={() => selectPreset(item.value)}
                className={cn(
                  'min-h-9 rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50',
                  'px-2.5 text-[13px]',
                  active
                    ? 'bg-inverse-surface font-semibold text-surface-lowest'
                    : 'font-medium text-on-surface-variant hover:bg-surface-low hover:text-foreground',
                )}
              >
                {t(item.key)}
              </button>
            );
          })}
        </div>
        {trailing}
      </div>

      {preset === 'custom' && (
        <div className="flex flex-wrap items-end gap-3 rounded-2xl bg-surface-low p-3.5">
          <label className="grid gap-1 text-xs">
            <span className="font-medium text-on-surface-variant">{t('customStart')}</span>
            <Input
              type="date"
              value={startDate}
              disabled={disabled}
              onChange={(event) => {
                setDraft({ start: event.target.value, end: endDate });
                setInvalidCustom(false);
              }}
              className="h-9 rounded-xl border-0 bg-card px-3 text-xs"
            />
          </label>
          <label className="grid gap-1 text-xs">
            <span className="font-medium text-on-surface-variant">{t('customEnd')}</span>
            <Input
              type="date"
              value={endDate}
              disabled={disabled}
              onChange={(event) => {
                setDraft({ start: startDate, end: event.target.value });
                setInvalidCustom(false);
              }}
              className="h-9 rounded-xl border-0 bg-card px-3 text-xs"
            />
          </label>
          <Button
            disabled={disabled}
            aria-label={`${t('apply')} · ${t('presetCustom')}`}
            onClick={applyCustomRange}
            className="h-9 min-h-9 rounded-lg bg-inverse-surface px-4 text-xs font-semibold text-surface-lowest hover:opacity-90"
          >
            {t('apply')} · {t('presetCustom')}
          </Button>
          <span
            role={invalidCustom ? 'alert' : undefined}
            className={
              invalidCustom ? 'text-xs text-destructive' : 'text-xs text-on-surface-variant'
            }
          >
            {t('maxRangeHint')}
          </span>
        </div>
      )}
    </div>
  );
}

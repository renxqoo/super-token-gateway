'use client';

import { cn } from '../../../lib/cn';
import { useTranslations } from '../../../lib/i18n';
import { useConsolePageMessages } from '../index';

export function DateRangeSelect({
  days,
  onChange,
}: {
  days: 7 | 30;
  onChange: (days: 7 | 30) => void;
}) {
  const t = useTranslations('analytics');
  const copy = useConsolePageMessages().overview;
  const options: { value: 7 | 30; label: string }[] = [
    { value: 7, label: copy.range7d },
    { value: 30, label: copy.range30d },
  ];
  return (
    <div
      role="group"
      aria-label={t('filters.date')}
      className="inline-flex items-center rounded-xl border border-border bg-card p-0.5 shadow-xs"
    >
      {options.map((option) => {
        const active = days === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'min-h-8 rounded-[9px] px-3 text-[13px] font-semibold transition-colors',
              active
                ? 'bg-brand-secondary/10 text-brand-secondary'
                : 'text-on-surface-variant hover:text-foreground',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

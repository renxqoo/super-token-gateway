'use client';

import { useTranslations } from '../../lib/i18n';
import { normalizeDurations } from './duration-values';
import { Choice } from './fields';

export function DurationSelect({
  label,
  pills = false,
  value,
  durations,
  onChange,
}: {
  label?: string;
  pills?: boolean;
  value: number | undefined;
  durations: readonly number[];
  onChange: (value: number | undefined) => void;
}) {
  const t = useTranslations('playground');
  const options = normalizeDurations(durations);
  return (
    <Choice
      variant={pills && value !== undefined ? 'video' : 'select'}
      label={label ?? t('duration')}
      value={value !== undefined && options.includes(value) ? String(value) : ''}
      disabled={options.length === 0}
      onChange={(next) => onChange(next === '' ? undefined : Number(next))}
      options={[
        ...(!pills || value === undefined ? [{ value: '', label: t('selectDuration') }] : []),
        ...options.map((seconds) => ({
          value: String(seconds),
          label: t('seconds', { count: seconds }),
        })),
      ]}
    />
  );
}

'use client';

import { useTranslations } from '../../lib/i18n';

export type PriceUnit = 'credits' | 'USD';

export function PriceUnitToggle({
  value,
  onChange,
}: {
  value: PriceUnit;
  onChange: (unit: PriceUnit) => void;
}) {
  const t = useTranslations('modelUX');
  const model = useTranslations('cmsModel');
  return (
    <div
      role="group"
      aria-label={t('currency')}
      className="inline-flex rounded-full bg-surface-container p-1 text-xs font-semibold"
    >
      {(['credits', 'USD'] as const).map((unit) => (
        <button
          key={unit}
          type="button"
          aria-pressed={unit === value}
          onClick={() => onChange(unit)}
          className="min-h-8 rounded-full px-3 text-on-surface-variant transition-colors hover:bg-surface-high focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-card aria-pressed:text-brand-secondary aria-pressed:shadow-sm"
        >
          {unit === 'credits' ? model('unitCredit') : unit}
        </button>
      ))}
    </div>
  );
}

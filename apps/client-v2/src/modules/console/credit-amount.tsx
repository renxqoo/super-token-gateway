'use client';

import { useLocale, useTranslations } from '../../lib/i18n';
import { formatMicroCredits } from '../../lib/credits';

export function CreditAmount({
  micro,
  fractionDigits = 4,
}: {
  micro: string;
  fractionDigits?: 2 | 4;
}) {
  const locale = useLocale();
  const t = useTranslations('console.resource');
  return (
    <span className="tabular-nums">
      <bdi>{formatMicroCredits(micro, locale, { fractionDigits })}</bdi>{' '}
      <span className="text-xs font-normal">{t('credits')}</span>
    </span>
  );
}

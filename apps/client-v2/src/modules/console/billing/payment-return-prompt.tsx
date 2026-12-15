'use client';

import { useMemo } from 'react';
import { ButtonLink } from '../../../components/ui/button-link';
import { useTranslations } from '../../../lib/i18n';
import { ConsoleNotice } from '../index';

export function PaymentReturnPrompt({ onDismiss }: { onDismiss?: () => void }) {
  const t = useTranslations('payments');
  const hint = t('returnHint');
  const check = t('checkPayment');
  const description = useMemo(
    () => (
      <>
        <span className="block">{hint}</span>
        <ButtonLink
          href="/console/billing?tab=orders"
          prefetch={false}
          className="mt-2 min-h-8 px-3 py-1 text-xs"
        >
          {check}
        </ButtonLink>
      </>
    ),
    [hint, check],
  );
  return (
    <ConsoleNotice
      title={t('returnQuestion')}
      description={description}
      type="info"
      timeout={0}
      onDismiss={onDismiss}
      action={{ label: t('unpaid') }}
    />
  );
}

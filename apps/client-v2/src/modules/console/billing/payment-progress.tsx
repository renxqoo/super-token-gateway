import { useTranslations } from '../../../lib/i18n';
import type { PaymentOrder } from './payment-contract';
import { cn } from '../../../lib/cn';
import { ConsoleNotice } from '../index';

export function PaymentProgress({ order, className }: { order: PaymentOrder; className?: string }) {
  const t = useTranslations('payments');
  if (order.state === 'unknown') return <ConsoleNotice title={t('unknownNotice')} type="warning" />;
  if (order.state === 'creating')
    return (
      <p role="status" className={cn('text-sm leading-6', className)}>
        {t('states.creating')}
      </p>
    );
  const progress = order.latestPaymentStatus;
  if (order.state === 'paid' || progress === null || progress === 'waiting') return null;
  return (
    <p role="status" className={cn('text-sm leading-6', className)}>
      {t(`statuses.${progress}`)}
    </p>
  );
}

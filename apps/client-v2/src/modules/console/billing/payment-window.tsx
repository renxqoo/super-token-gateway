'use client';

import { useTranslations } from '../../../lib/i18n';
import type { PaymentOrder } from './payment-contract';
import { usePaymentWindow } from './use-payment-window';
import { ConsoleNotice } from '../index';

export function PaymentWindow({ order, onExpire }: { order: PaymentOrder; onExpire?: () => void }) {
  const t = useTranslations('payments');
  const seconds = usePaymentWindow(
    order.state === 'paid' || order.archived ? null : order.expiresAt,
    onExpire,
  );
  if (order.state === 'paid' || order.archived || !order.expiresAt) return null;
  if (order.paymentWindowExpired || seconds === 0)
    return <ConsoleNotice title={t('windowExpired')} type="warning" />;
  if (seconds === null) return null;
  return (
    <p className="text-sm tabular-nums text-muted-foreground">
      {t('timeRemaining', {
        time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
      })}
    </p>
  );
}

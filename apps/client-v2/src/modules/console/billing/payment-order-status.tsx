import { cn } from '../../../lib/cn';
import { useTranslations } from '../../../lib/i18n';
import type { OrderState } from './payment-contract';

const STATE_TONES: Record<OrderState, string> = {
  paid: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  open: 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  creating: 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  credit_pending: 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  unknown: 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  expired: 'bg-surface-container text-on-surface-variant',
  failed: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
};

export function PaymentOrderStatus({ state }: { state: OrderState }) {
  const t = useTranslations('payments');
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
        STATE_TONES[state],
      )}
    >
      {t(`states.${state === 'credit_pending' ? 'unknown' : state}`)}
    </span>
  );
}

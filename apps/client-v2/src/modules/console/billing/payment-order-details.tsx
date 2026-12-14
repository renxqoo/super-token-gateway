import { LocalTime } from '../../../components/ui/local-time';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { buttonVariants } from '../../../components/ui/button-variants';
import type { PaymentOption, PaymentOrder } from './payment-contract';
import { formatPaymentAmount, paymentNetworkLabel, trustedCheckoutUrl } from './payment-values';
import { PaymentOrderStatus } from './payment-order-status';
import { ConsoleNotice } from '../index';

const date = (value: string | null) => (value ? <LocalTime timestamp={value} /> : '-');

export function PaymentOrderDetails({
  order,
  options = [],
  expired = false,
}: {
  order: PaymentOrder;
  options?: PaymentOption[];
  expired?: boolean;
}) {
  const t = useTranslations('payments');
  const locale = useLocale();
  const checkout = expired ? null : trustedCheckoutUrl(order);

  const fields = [
    { name: 'id', value: <bdi>{order.id}</bdi> },
    {
      name: 'network',
      value: <bdi>{paymentNetworkLabel(order.payCurrency, options) ?? '-'}</bdi>,
    },
    { name: 'invoice', value: <bdi>{order.invoiceId ?? '-'}</bdi> },
    { name: 'quote', value: <bdi>{formatPaymentAmount(order.amountUsdCents, locale, 'usd')}</bdi> },
    {
      name: 'credits',
      value: <bdi>{formatPaymentAmount(order.creditMicro, locale, 'credits')}</bdi>,
    },
    { name: 'state', value: <PaymentOrderStatus state={order.state} /> },
    { name: 'progress', value: t(`statuses.${order.latestPaymentStatus ?? 'waiting'}`) },
    { name: 'created', value: date(order.createdAt) },
    { name: 'updated', value: date(order.updatedAt) },
    { name: 'paidAt', value: date(order.paidAt) },
  ];
  return (
    <div className="space-y-6">
      <p role="status">
        <PaymentOrderStatus state={order.state} />
      </p>
      {order.state === 'unknown' && <ConsoleNotice title={t('unknownNotice')} type="warning" />}
      <dl className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
        {fields.map((field) => (
          <div key={field.name} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{t(field.name)}</dt>
            <dd className="mt-1 text-sm leading-6 wrap-anywhere">{field.value}</dd>
          </div>
        ))}
      </dl>
      {checkout && (
        <a href={checkout} target="_blank" rel="noopener noreferrer" className={buttonVariants()}>
          {t('pay')}
        </a>
      )}
    </div>
  );
}

'use client';

import { Button } from '../../../components/ui/button';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { PaymentError } from './payment-error';
import type { useTopupForm } from './use-topup-form';
import { formatPaymentAmount, paymentNetworkLabel } from './payment-values';
import { ConsoleNotice } from '../index';

export function RecoveryActions({
  form,
  creating,
  disabled,
  onResume,
}: {
  form: ReturnType<typeof useTopupForm>;
  creating: boolean;
  disabled: boolean;
  onResume: () => void;
}) {
  const t = useTranslations('payments');
  if (form.legacyIntent)
    return (
      <Button variant="outline" disabled={creating} onClick={form.discardLegacy}>
        {t('newTopup')}
      </Button>
    );
  const { intent } = form;
  if (!intent || intent.orderId || form.pending) return null;
  return (
    <Button disabled={disabled} onClick={onResume}>
      {t('resumePayment')}
    </Button>
  );
}

export function TopupFeedback({
  form,
  blocked,
}: {
  form: ReturnType<typeof useTopupForm>;
  blocked: boolean;
}) {
  const t = useTranslations('payments');
  const locale = useLocale();
  const unresolved = !!form.intent && !form.intent.orderId && !form.pending;
  return (
    <>
      {form.legacyIntent && <ConsoleNotice title={t('legacyIntent')} type="warning" />}
      {unresolved && form.intent && (
        <div className="space-y-3 rounded-xl bg-secondary/50 p-4">
          <ConsoleNotice title={t('unknownNotice')} type="warning" />
          <p className="text-sm tabular-nums">
            <bdi>
              {formatPaymentAmount(form.intent.amountUsdCents, locale, 'usd')} ·{' '}
              {paymentNetworkLabel(
                form.intent.payCurrency,
                form.capabilities.ok ? form.capabilities.data.paymentOptions : [],
              )}
            </bdi>
          </p>
        </div>
      )}
      {!form.saved && <ConsoleNotice title={t('storageUnavailable')} />}
      {form.error && <PaymentError error={form.error} />}
      {blocked && <ConsoleNotice title={t(form.order ? 'checkoutLost' : 'popupBlocked')} />}
    </>
  );
}

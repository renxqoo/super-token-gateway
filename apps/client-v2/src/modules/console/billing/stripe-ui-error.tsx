import type { AuthError } from '../../auth';
import { useTranslations } from '../../../lib/i18n';
import { PaymentError, isPaymentIdentityError } from './payment-error';
import { ConsoleNotice } from '../index';

export function StripeQueryError({ error }: { error: AuthError }) {
  const t = useTranslations('payments');
  return isPaymentIdentityError(error) ? (
    <PaymentError error={error} />
  ) : (
    <ConsoleNotice title={t('unknownNotice')} event={error} />
  );
}

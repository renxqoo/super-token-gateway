import { useLocale, useTranslations } from '../../../lib/i18n';
import { formatPaymentAmount } from './payment-values';
import type { TopupAmountError } from './topup-amount-validation';

export function TopupAmountErrorText({ error }: { error: TopupAmountError }) {
  const t = useTranslations('payments');
  const locale = useLocale();
  if (error.kind === 'minimum')
    return t('amountMinimum', { min: formatPaymentAmount(error.cents, locale, 'usd') });
  if (error.kind === 'maximum')
    return t('amountMaximum', { max: formatPaymentAmount(error.cents, locale, 'usd') });
  if (error.kind === 'precision') return t('invalidAmount');
  if (error.kind === 'provider') {
    const message = error.message?.trim();
    return message?.length ? message : t('invalidInput');
  }
  return t('invalidInput');
}

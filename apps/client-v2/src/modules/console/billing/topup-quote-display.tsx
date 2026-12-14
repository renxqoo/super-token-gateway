import { isPaymentAmountRejection } from '../../../lib/payment-preview-limits';
import type { AuthError, AuthResult } from '../../auth';
import { useLocale, useTranslations } from '../../../lib/i18n';
import type { NowPreview, StripePreview } from './topup-preview-contract';
import { formatPaymentAmount } from './payment-values';

export function QuoteFeedback({
  result,
  paused,
}: {
  result: AuthResult<NowPreview | StripePreview> | null;
  paused: boolean;
}) {
  const auth = useTranslations('auth');
  if (result?.ok === false) return <PreviewFailure error={result.error} />;
  if (!result && paused) return <p role="status">{auth('errors.network')}</p>;
  return null;
}

export function PreviewFailure({
  error,
  preferLocalizedMessage = false,
}: {
  error: AuthError;
  preferLocalizedMessage?: boolean;
}) {
  const t = useTranslations('payments');
  const auth = useTranslations('auth');
  if (error.kind === 'aborted') return null;
  const stepRejected = error.upstreamCode === 'topup_amount_step_invalid';
  const message = ['business', 'rate-limited'].includes(error.kind)
    ? error.message?.trim().slice(0, 1024)
    : null;
  const key = previewErrorKey(error);
  const fallback = key ? t(key) : auth(`errors.${error.kind}`);
  const upstreamMessage = message?.length ? message : null;
  const useLocalizedMessage = preferLocalizedMessage || stepRejected;
  const title = key && useLocalizedMessage ? fallback : (upstreamMessage ?? fallback);
  return (
    <div role="status" className="text-destructive">
      <p>{title}</p>
      {!stepRejected &&
        error.previewAmountLimits &&
        isPaymentAmountRejection(error.upstreamCode) && (
          <PreviewRange limits={error.previewAmountLimits} />
        )}
    </div>
  );
}

function PreviewRange({ limits }: { limits: NonNullable<AuthError['previewAmountLimits']> }) {
  const t = useTranslations('payments');
  const locale = useLocale();
  const min = limits.minimum && formatPaymentAmount(limits.minimum, locale, 'usd');
  const max = limits.maximum && formatPaymentAmount(limits.maximum, locale, 'usd');
  return (
    <div className="text-sm text-muted-foreground">
      {min && max && <p>{t('range', { min, max })}</p>}
      {min && !max && <p>{t('amountMinimum', { min })}</p>}
      {max && !min && <p>{t('amountMaximum', { max })}</p>}
    </div>
  );
}

function previewErrorKey(error: AuthError) {
  if (isPaymentAmountRejection(error.upstreamCode)) return 'invalidInput';
  switch (error.upstreamCode) {
    case 'origin_denied':
      return 'originDenied';
    case 'preview_changed':
      return 'previewUnavailable';
    default:
      return error.kind === 'forbidden' ? 'forbidden' : null;
  }
}

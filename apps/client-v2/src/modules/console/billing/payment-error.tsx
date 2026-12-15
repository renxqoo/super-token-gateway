import { useTranslations } from '../../../lib/i18n';
import type { AuthError } from '../../auth';
import { ConsoleNotice } from '../index';

export function isPaymentIdentityError(error: AuthError | null) {
  return (
    !!error &&
    (error.kind === 'unauthenticated' ||
      error.kind === 'session-changed' ||
      (error.kind === 'forbidden' && error.upstreamCode !== 'origin_denied'))
  );
}

export function PaymentError({
  error,
  onRetry,
  event = error,
}: {
  error: AuthError;
  onRetry?: () => void;
  event?: unknown;
}) {
  const t = useTranslations('payments');
  const auth = useTranslations('auth');
  const key = paymentErrorKey(error);
  const message = ['business', 'rate-limited'].includes(error.kind)
    ? error.message?.trim().slice(0, 1024)
    : undefined;
  const customMessage = message?.length ? message : undefined;
  const title = key ? t(key) : (customMessage ?? auth(`errors.${error.kind}`));
  return <ConsoleNotice title={title} event={event} onRetry={onRetry} />;
}

const providerErrorKeys: Record<string, string> = {
  invalid_checkout_request: 'capabilityUnavailable',
  preview_changed: 'previewChanged',
  nowpayments_pending_order_limit: 'pendingLimit',
  invalid_pay_currency: 'invalidCurrency',
  origin_denied: 'originDenied',
};
const orderErrorKeys: Record<string, string> = {
  idempotency_conflict: 'conflict',
  nowpayments_disabled: 'disabled',
  invalid_amount: 'invalidInput',
};

function paymentErrorKey(error: AuthError) {
  const code = error.upstreamCode ?? '';
  const providerKey = Object.hasOwn(providerErrorKeys, code) ? providerErrorKeys[code] : null;
  if (providerKey) return providerKey;
  if (error.httpStatus === 404) return 'notFound';
  const orderKey = Object.hasOwn(orderErrorKeys, code) ? orderErrorKeys[code] : null;
  if (orderKey) return orderKey;
  if (error.kind === 'forbidden') return 'forbidden';
  if (['network', 'timeout', 'invalid-response'].includes(error.kind)) return 'unavailable';
  return null;
}

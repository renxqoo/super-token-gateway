import { useMemo } from 'react';
import { useTranslations } from '../../../lib/i18n';
import type { AuthError, AuthResult } from '../../auth';
import { ConsoleNotice } from '../index';
import { PaymentError, isPaymentIdentityError } from './payment-error';
import type { useTopupForm } from './use-topup-form';
import type { useStripeTopup } from './use-stripe-topup';

type Source = 'stripe-capability' | 'now-capability';
interface Group {
  key: string;
  error: AuthError;
  sources: Source[];
}
interface Props {
  now: ReturnType<typeof useTopupForm>;
  stripe: ReturnType<typeof useStripeTopup>;
}
export function TopupReadErrors({ now, stripe }: Props) {
  const stripeCapability = capabilityFailure(stripe);
  const nowCapability = capabilityFailure(now);
  const groups = useMemo(
    () =>
      groupFailures([
        ['stripe-capability', stripeCapability],
        ['now-capability', nowCapability],
      ]),
    [stripeCapability, nowCapability],
  );
  function retry(sources: Source[]) {
    if (sources.includes('stripe-capability')) stripe.refreshCapabilities();
    if (sources.includes('now-capability')) now.refreshCapabilities();
  }
  return groups.map((group) => (
    <ReadFailure key={group.key} group={group} onRetry={() => retry(group.sources)} />
  ));
}
function ReadFailure({ group, onRetry }: { group: Group; onRetry: () => void }) {
  const t = useTranslations('payments');
  if (!isPaymentIdentityError(group.error) && group.error.upstreamCode !== 'origin_denied')
    return <ConsoleNotice title={t('capabilityUnavailable')} event={group} onRetry={onRetry} />;
  return <PaymentError error={group.error} event={group} onRetry={onRetry} />;
}
function groupFailures(failures: [Source, AuthError | null][]) {
  const groups = new Map<string, Group>();
  for (const [source, error] of failures) {
    if (!error || error.kind === 'aborted') continue;
    const key = JSON.stringify([
      error.kind,
      error.httpStatus,
      error.upstreamCode,
      ['business', 'rate-limited'].includes(error.kind) ? (error.message?.trim() ?? null) : null,
      error.field,
      error.retryAfterSeconds,
    ]);
    const group = groups.get(key);
    if (group) group.sources.push(source);
    else groups.set(key, { key, error, sources: [source] });
  }
  return [...groups.values()];
}
function failure(result: AuthResult<unknown> | null) {
  return result?.ok === false ? result.error : null;
}
function capabilityFailure(form: {
  capabilities: AuthResult<unknown>;
  capabilityError: AuthError | null;
}) {
  return form.capabilityError ?? failure(form.capabilities);
}

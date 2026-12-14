'use client';

import type { AuthError } from '../../auth';
import { ConsoleNotice, ConsoleResourceError } from '../index';
import { useConsoleErrorRecovery } from '../account';
import { useTranslations } from '../../../lib/i18n';

const codeKeys: Record<string, string> = {
  support_draft_storage_unavailable: 'errors.storage',
  support_sensitive_content: 'errors.credentials',
  support_reference_required: 'errors.reference',
  support_reference_not_found: 'errors.reference',
  support_attachment_unavailable: 'errors.attachment',
  support_idempotency_conflict: 'errors.idempotency',
  support_version_conflict: 'errors.version',
  support_invalid_transition: 'errors.version',
  support_ticket_closed: 'errors.closed',
  support_invalid_image: 'errors.image',
  support_disabled: 'disabled',
};
export function supportErrorKey(error: AuthError) {
  const code = error.upstreamCode ?? '';
  const mapped = Object.hasOwn(codeKeys, code) ? codeKeys[code] : null;
  if (mapped) return mapped;
  if (error.httpStatus === 413 || error.httpStatus === 415) return 'errors.image';
  if (error.httpStatus === 404) return 'errors.notFound';
  if (error.kind === 'rate-limited' || error.httpStatus === 429) return 'errors.limit';
  if (error.kind === 'forbidden') return 'errors.forbidden';
  if (error.kind === 'validation' || error.httpStatus === 400) return 'errors.validation';
  if (['network', 'timeout', 'invalid-response', 'aborted'].includes(error.kind))
    return 'errors.unavailable';
  return null;
}
export function SupportError({ error, recover = true }: { error: AuthError; recover?: boolean }) {
  const t = useTranslations('support');
  useConsoleErrorRecovery(recover ? error : null);
  const key = supportErrorKey(error);
  return key ? (
    <ConsoleNotice title={t(key)} event={error} />
  ) : (
    <ConsoleResourceError error={error} />
  );
}

export function SupportFieldError({ error, id }: { error: AuthError; id: string }) {
  const t = useTranslations('support');
  return (
    <p id={id} role="alert" className="text-sm leading-6 text-destructive">
      {t(supportErrorKey(error) ?? 'errors.validation')}
    </p>
  );
}

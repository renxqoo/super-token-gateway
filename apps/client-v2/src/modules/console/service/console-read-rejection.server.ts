import 'server-only';
import type { AuthResult } from '../../auth';

export function selectConsoleReadRejection(
  primary: readonly AuthResult<unknown>[],
  partial: readonly AuthResult<unknown>[] = [],
): Extract<AuthResult<unknown>, { ok: false }> | undefined {
  const results = [...primary, ...partial];
  const identity = results.find(
    (result) =>
      !result.ok &&
      (result.error.kind === 'unauthenticated' || result.error.kind === 'session-changed'),
  );
  if (identity && !identity.ok) return identity;
  const resource = results.find(
    (result) =>
      !result.ok &&
      result.error.upstreamCode !== 'origin_denied' &&
      (result.error.kind === 'forbidden' ||
        (primary.includes(result) && result.error.httpStatus === 404)),
  );
  return resource && !resource.ok ? resource : undefined;
}

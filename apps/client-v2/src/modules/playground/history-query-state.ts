import { QueryReadError, sameQueryOwner, type useAccountQueryScope } from '../../lib/query';
import { HistoryReadError } from './history-client';
import type { HistoryScope } from './history-contract';

export type HistoryAccountScope = ReturnType<typeof useAccountQueryScope>;
export type HistoryValue<T> = { data: T } | { denied: true };

export function historyQueryKey(scope: HistoryScope) {
  return [
    'account',
    scope.identity.issuer,
    scope.identity.id,
    'playground',
    scope.locale,
    scope.modelSlug,
    scope.expectedModelId,
    scope.kind,
  ] as const;
}

export function authorizedHistory(scope: HistoryAccountScope, target: HistoryScope | null) {
  return Boolean(
    scope.enabled && scope.owner && target && sameQueryOwner(scope.owner, target.identity),
  );
}

export function historyDenied(error: unknown) {
  return (
    error instanceof QueryReadError &&
    ['unauthenticated', 'session-changed', 'forbidden'].includes(error.kind)
  );
}

export function historyAutomatic(data: { denied: true } | { data: unknown } | undefined) {
  return !data || !('denied' in data);
}

export async function readHistoryQuery<T>(
  scope: HistoryAccountScope,
  read: () => Promise<T>,
  reject: () => void,
) {
  const current = scope.capture();
  if (!current()) throw new QueryReadError({ kind: 'aborted' });
  try {
    const data = await read();
    if (!current()) throw new QueryReadError({ kind: 'aborted' });
    return { data } as HistoryValue<T>;
  } catch (error) {
    if (current() && historyDenied(error)) {
      reject();
      if (
        error instanceof QueryReadError &&
        ['unauthenticated', 'session-changed'].includes(error.kind)
      ) {
        scope.rejectIdentity();
        void scope.recoverIdentity?.().catch(() => {});
      }
    }
    throw error;
  }
}

export function historyError(error: unknown) {
  if (error instanceof HistoryReadError) return error;
  if (error instanceof QueryReadError && error.kind === 'aborted') return null;
  return error
    ? new HistoryReadError(error instanceof QueryReadError && error.kind === 'timeout' ? 504 : 503)
    : null;
}

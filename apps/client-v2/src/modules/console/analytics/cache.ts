import { accountQueryKey, type QueryOwner, type useAccountQueryScope } from '../../../lib/query';

export function analyticsQueryKey(owner: QueryOwner) {
  return ['account', owner.issuer ?? null, owner.id, 'analytics'] as const;
}

export async function invalidateAnalytics(scope: ReturnType<typeof useAccountQueryScope>) {
  const current = scope.capture();
  if (!scope.enabled || !scope.owner || !current()) return;
  const filter = { queryKey: accountQueryKey(scope.epoch, analyticsQueryKey(scope.owner)) };
  await scope.client.cancelQueries(filter);
  if (current()) await scope.client.invalidateQueries(filter);
}

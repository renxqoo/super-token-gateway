import { accountQueryKey, type QueryOwner, type useAccountQueryScope } from '../../../lib/query';

export function walletQueryKey(owner: QueryOwner) {
  return ['account', owner.issuer ?? null, owner.id, 'billing', 'wallet'] as const;
}

export async function invalidateWallet(scope: ReturnType<typeof useAccountQueryScope>) {
  const current = scope.capture();
  if (!scope.enabled || !scope.owner || !current()) return;
  const filter = {
    queryKey: accountQueryKey(scope.epoch, walletQueryKey(scope.owner)),
    exact: true,
  };
  await scope.client.cancelQueries(filter);
  if (current()) await scope.client.invalidateQueries(filter);
}

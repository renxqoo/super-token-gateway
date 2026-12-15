'use client';

import { useEffect } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { accountQueryKey, useAccountQueryScope } from '../../../lib/query';
import type { SupportMode } from './support-contract';
import { supportQueryKey, useSupportBootstrap, type SupportBootstrapInitial } from './query';

const seedEligibility = new WeakMap<
  QueryClient,
  { epoch: number; userBlocked: boolean; adminBlocked: boolean }
>();
type Scope = ReturnType<typeof useAccountQueryScope>;

function acceptsInitial(scope: Scope, mode: SupportMode) {
  const eligibility = seedEligibility.get(scope.client);
  return (
    eligibility?.epoch !== scope.epoch ||
    !(mode === 'admin' ? eligibility.adminBlocked : eligibility.userBlocked)
  );
}
function blockInitial(scope: Scope, disabled: boolean) {
  const previous = seedEligibility.get(scope.client);
  const current =
    previous?.epoch === scope.epoch
      ? previous
      : { epoch: scope.epoch, userBlocked: false, adminBlocked: false };
  seedEligibility.set(scope.client, {
    epoch: scope.epoch,
    userBlocked: current.userBlocked || disabled,
    adminBlocked: true,
  });
}
export function useSupportAccess(initial: SupportBootstrapInitial, mode: SupportMode = 'user') {
  const scope = useAccountQueryScope();
  const bootstrap = useSupportBootstrap(initial);
  const capabilities = bootstrap.data?.capabilities;
  const canManage = bootstrap.data?.canManage;
  const rejected =
    (bootstrap.error?.kind === 'forbidden' && bootstrap.error.upstreamCode !== 'origin_denied') ||
    bootstrap.error?.httpStatus === 404;
  const disabled = capabilities?.enabled === false || rejected;
  useEffect(() => {
    if (!scope.owner || !scope.capture()() || (!disabled && canManage !== false)) return;
    blockInitial(scope, disabled);
    const root = accountQueryKey(scope.epoch, supportQueryKey(scope.owner));
    const filters = {
      predicate: (query: { queryKey: readonly unknown[] }) => {
        const key = query.queryKey;
        if (!root.every((part, index) => key[index] === part) || key[root.length] === 'bootstrap')
          return false;
        return (
          disabled ||
          ((key[root.length] === 'tickets' || key[root.length] === 'conversation') &&
            key[root.length + 1] === 'admin')
        );
      },
    };
    void scope.client.cancelQueries(filters);
    scope.client.removeQueries(filters);
  }, [scope, disabled, canManage]);
  return {
    ...bootstrap,
    acceptsInitial: acceptsInitial(scope, mode),
    available: Boolean(capabilities?.enabled && (mode === 'user' || canManage)),
  };
}

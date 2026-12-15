'use client';

import { useCallback, useLayoutEffect, useRef } from 'react';
import { accountQueryKey, sameQueryOwner, useAccountQueryScope } from '../../lib/query';
import { invalidateWallet } from '../console/billing/cache';
import { invalidateAnalytics } from '../console/analytics/cache';
import type { MediaKind, PlaygroundIdentity, PlaygroundModel } from './contract';

export function useGenerationConfirmation(model: PlaygroundModel, kind?: MediaKind) {
  const scope = useAccountQueryScope();
  const current = scope.capture();
  return (identity: PlaygroundIdentity) => {
    if (!current() || !scope.owner || !sameQueryOwner(identity, scope.owner)) return false;
    const filter = {
      queryKey: accountQueryKey(scope.epoch, [
        'account',
        identity.issuer,
        identity.id,
        'playground',
      ]),
      predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
        queryKey[8] === model.id && queryKey[9] === kind,
    };
    void scope.client.cancelQueries(filter).then(async () => {
      if (current()) await scope.client.invalidateQueries(filter);
      return null;
    });
    void invalidateWallet(scope);
    void invalidateAnalytics(scope);
    return true;
  };
}

export function useGenerationConfirmationCapture(model: PlaygroundModel, kind?: MediaKind) {
  const confirmation = useGenerationConfirmation(model, kind);
  const latest = useRef(confirmation);
  useLayoutEffect(() => {
    latest.current = confirmation;
  }, [confirmation]);
  return useCallback(() => latest.current, []);
}

'use client';

import {
  queryGcTime,
  readQueryResult,
  QueryReadError,
  useAccountQueryScope,
  type QueryOwner,
} from '../../../lib/query';
import { isDecimalInteger } from '../../../lib/credits';
import { isAccountId, isRecord } from '../../../lib/validation';
import { useConsoleQuery, type ConsoleQueryInitial } from '../account/query';
import type { WalletBalance } from './wallet-contract';
import { walletQueryKey } from './cache';

export type WalletInitial = ConsoleQueryInitial<WalletBalance>;
export type { WalletBalance } from './wallet-contract';

export function parseWalletBalance(value: unknown, owner: QueryOwner): WalletBalance {
  if (
    !isRecord(value) ||
    !isAccountId(value.userId) ||
    value.userId !== owner.id ||
    !isDecimalInteger(value.balanceMicro, true)
  )
    throw new Error('Invalid wallet');
  return { userId: value.userId, balanceMicro: value.balanceMicro };
}

export function useWalletQuery(initial?: WalletInitial, refreshOnFocus = false) {
  const scope = useAccountQueryScope();
  const owner = scope.owner ?? initial?.owner;
  return useConsoleQuery({
    queryKey: owner ? walletQueryKey(owner) : ['account-unconfirmed', 'billing', 'wallet'],
    queryFn: ({ signal }) => {
      if (!owner) throw new QueryReadError({ kind: 'aborted' });
      return readQueryResult('/api/console/billing/wallet', {
        signal,
        parse: (data) => parseWalletBalance(data, owner),
        init: {
          headers: {
            'X-OneAster-Owner': owner.id,
            ...(owner.issuer === undefined ? {} : { 'X-OneAster-Issuer': owner.issuer }),
          },
        },
      });
    },
    initial,
    staleTime: 15000,
    gcTime: queryGcTime(300000),
    refetchOnWindowFocus: refreshOnFocus ? 'always' : true,
    refetchOnReconnect: true,
  });
}

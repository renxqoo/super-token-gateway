'use client';

import {
  queryGcTime,
  readQueryResult,
  QueryReadError,
  useAccountQueryScope,
} from '../../../lib/query';
import { useConsoleQuery, type ConsoleQueryInitial } from '../account/query';
import type { WalletLedgerInput, WalletLedgerPage } from './wallet-contract';
import { parseLedgerPage } from './ledger-query-contract';

export type LedgerInitial = ConsoleQueryInitial<WalletLedgerPage>;

export function useLedgerQuery(input: WalletLedgerInput, initial?: LedgerInitial) {
  const scope = useAccountQueryScope();
  const owner = scope.owner ?? initial?.owner;
  const first = initial?.result.ok ? initial.result.data : { page: 1, size: 20 };
  return useConsoleQuery({
    queryKey: [
      ...(owner
        ? ['account', owner.issuer ?? null, owner.id, 'billing', 'ledger']
        : ['account-unconfirmed', 'billing', 'ledger']),
      input,
    ],
    queryFn: ({ signal }) => {
      if (!owner) throw new QueryReadError({ kind: 'aborted' });
      return readQueryResult(
        `/api/console/billing/ledger?${new URLSearchParams({ page: String(input.page), size: String(input.size) })}`,
        {
          signal,
          parse: (data) => parseLedgerPage(data, input),
          init: {
            headers: {
              'X-OneAster-Owner': owner.id,
              ...(owner.issuer === undefined ? {} : { 'X-OneAster-Issuer': owner.issuer }),
            },
          },
        },
      );
    },
    initial: input.page === first.page && input.size === first.size ? initial : undefined,
    staleTime: 30000,
    gcTime: queryGcTime(300000),
  });
}

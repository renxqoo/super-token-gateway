import { useLayoutEffect, useState, type ReactNode } from 'react';
import { vi } from 'vitest';
import { AccountQueryProvider, QueryFocusBridge } from '../../../../lib/query';
import type { AuthResult } from '../../../auth';
import type { WalletLedgerInput, WalletLedgerPage } from '../wallet-contract';

const owner = { id: '42', issuer: 'https://core.example' };

export function ledgerSnapshot(result: AuthResult<WalletLedgerPage>) {
  return { owner, result, dataUpdatedAt: Date.now() };
}

export function LedgerQueryTestProvider({
  read,
  children,
}: {
  read: (input: WalletLedgerInput) => Promise<AuthResult<WalletLedgerPage>>;
  children: ReactNode;
}) {
  const [source] = useState(() => ({
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  }));
  useLayoutEffect(() => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const path = new URL(
        url instanceof Request ? url.url : url.toString(),
        'https://oneaster.test',
      );
      if (path.pathname !== '/api/console/billing/ledger') throw new Error('Unexpected ledger URL');
      return Response.json(
        await read({
          page: Number(path.searchParams.get('page')),
          size: Number(path.searchParams.get('size')),
        }),
      );
    });
    return () => fetcher.mockRestore();
  }, [read]);
  return (
    <AccountQueryProvider source={source}>
      <QueryFocusBridge />
      {children}
    </AccountQueryProvider>
  );
}

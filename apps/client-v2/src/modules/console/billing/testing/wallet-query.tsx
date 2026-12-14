import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { vi } from 'vitest';
import { AccountQueryProvider, QueryFocusBridge, type QueryOwner } from '../../../../lib/query';
import type { AuthResult } from '../../../auth';
import type { WalletBalance, WalletInitial } from '../query';

const walletTestOwner = { id: '9007199254740993', issuer: 'https://core.example' };
const snapshots = new WeakMap<object, WalletInitial>();
export type WalletTestRead = () => Promise<AuthResult<WalletBalance>>;

export function walletSnapshot(
  result: AuthResult<WalletBalance>,
  owner: QueryOwner = {
    ...walletTestOwner,
    id: result.ok ? result.data.userId : walletTestOwner.id,
  },
): WalletInitial {
  const previous = snapshots.get(result);
  if (previous) return previous;
  const snapshot = { owner, result, dataUpdatedAt: Date.now() };
  snapshots.set(result, snapshot);
  return snapshot;
}

export function WalletQueryTestProvider({
  read,
  owner = walletTestOwner,
  children,
}: {
  read?: WalletTestRead;
  owner?: QueryOwner;
  children: ReactNode;
}) {
  const operation = useRef(read);
  useLayoutEffect(() => {
    operation.current = read;
  }, [read]);
  const [source] = useState(() => ({
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  }));
  useLayoutEffect(() => {
    const prior = vi.isMockFunction(globalThis.fetch)
      ? (vi.mocked(globalThis.fetch).getMockImplementation() ?? globalThis.fetch)
      : globalThis.fetch;
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if ((url instanceof Request ? url.url : url.toString()) !== '/api/console/billing/wallet')
        return prior(url, init);
      expectWalletOwner(init?.headers, owner);
      const result = await operation.current?.();
      return Response.json(result ?? { ok: false, error: { kind: 'invalid-response' } });
    });
    return () => fetcher.mockRestore();
  }, [owner]);
  return (
    <AccountQueryProvider source={source}>
      <QueryFocusBridge />
      {children}
    </AccountQueryProvider>
  );
}

function expectWalletOwner(value: HeadersInit | undefined, owner: QueryOwner) {
  const headers = new Headers(value);
  if (
    headers.get('X-OneAster-Owner') !== owner.id ||
    headers.get('X-OneAster-Issuer') !== owner.issuer
  )
    throw new Error('Unexpected wallet owner');
}

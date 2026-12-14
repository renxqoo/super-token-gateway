import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import { AccountQueryProvider, QueryFocusBridge } from '../../../../lib/query';
import { useLedgerQuery } from '../ledger-query';

const owner = { id: '42', issuer: 'https://core.example' };
const source = {
  getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
  subscribe: () => () => {},
};
function Provider({ children }: { children: ReactNode }) {
  return (
    <AccountQueryProvider source={source}>
      <QueryFocusBridge />
      {children}
    </AccountQueryProvider>
  );
}
afterEach(() => vi.unstubAllGlobals());

test('the unavailable ledger hydrates forbidden without requests and never starts automatic polling', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ ok: false, error: { kind: 'forbidden' } }, { status: 403 }));
  vi.stubGlobal('fetch', fetcher);
  const initial = {
    owner,
    result: { ok: false as const, error: { kind: 'forbidden' as const } },
    dataUpdatedAt: Date.now(),
  };
  const view = renderHook(() => useLedgerQuery({ page: 1, size: 20 }, initial), {
    wrapper: Provider,
  });
  expect(view.result.current.error?.kind).toBe('forbidden');
  expect(view.result.current.data).toBeUndefined();
  expect(fetcher).not.toHaveBeenCalled();
  act(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
  });
  expect(fetcher).not.toHaveBeenCalled();
  act(() => void view.result.current.refresh());
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  await waitFor(() => expect(view.result.current.isFetching).toBe(false));
  expect(view.result.current.error?.kind).toBe('forbidden');
  expect(view.result.current.data).toBeUndefined();
});

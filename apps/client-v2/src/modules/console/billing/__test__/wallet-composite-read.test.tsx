import { act, renderHook, waitFor } from '@testing-library/react';
import { useLayoutEffect, type ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { AccountQueryProvider, accountQueryKey, useAccountQueryScope } from '../../../../lib/query';
import type { AuthError } from '../../../auth';
import { ConsoleRecoveryProvider } from '../../account';
import {
  consoleReadFailure,
  createConsoleRequest,
  type ConsoleRequest,
} from '../../service/server';
import { createBillingService } from '../server';
import { useWalletQuery } from '../query';

const owner = { id: '42', issuer: 'https://core.example' };
const previous = { userId: '42', balanceMicro: '10000' };
interface Failure {
  status: number;
  code?: string;
}
type Failures = Partial<Record<'account' | 'wallet', Failure>>;

function fixture(failures: Failures) {
  const upstream = vi.fn<typeof fetch>((input) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const branch = url.pathname.endsWith('/account') ? 'account' : 'wallet';
    const failure = failures[branch];
    const response = failure
      ? Response.json(
          { error: { code: failure.code ?? `${branch}_failure`, message: 'Read failed' } },
          { status: failure.status },
        )
      : Response.json({
          data:
            branch === 'account'
              ? { id: '42' }
              : {
                  balance_credits: '2.5000',
                  currency: 'CREDITS',
                  credits_per_usd: 100,
                  quota_per_usd: 1000000,
                },
        });
    return Promise.resolve(response);
  });
  const request = createConsoleRequest(
    { accessToken: 'fixture-token', upstreamUrl: owner.issuer, timeoutMs: 1000 },
    upstream,
  );
  const fetcher = vi.fn<typeof fetch>(async () => {
    const result = await createBillingService(request).wallet();
    return result.ok ? Response.json(result) : consoleReadFailure(result.error);
  });
  vi.stubGlobal('fetch', fetcher);
  let current: ReturnType<typeof useAccountQueryScope> | undefined;
  const recovery = Promise.withResolvers<void>();
  const recover = vi.fn(() => recovery.promise);
  const source = {
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  };
  function Capture() {
    const scope = useAccountQueryScope();
    useLayoutEffect(() => {
      current = scope;
    }, [scope]);
    return null;
  }
  function Provider({ children }: { children: ReactNode }) {
    return (
      <AccountQueryProvider source={source}>
        <Capture />
        <ConsoleRecoveryProvider recover={recover}>{children}</ConsoleRecoveryProvider>
      </AccountQueryProvider>
    );
  }
  const initial = {
    owner,
    result: { ok: true as const, data: previous },
    dataUpdatedAt: Date.now(),
  };
  const view = renderHook(() => useWalletQuery(initial), { wrapper: Provider });
  const scope = () => {
    if (!current) throw new Error('Missing scope');
    return current;
  };
  const otherKey = accountQueryKey(scope().epoch, ['unrelated-private-resource']);
  scope().client.setQueryData(otherKey, { authorized: true });
  return { view, scope, fetcher, upstream, recover, otherKey };
}

afterEach(() => vi.unstubAllGlobals());

test.each([
  { account: 503, wallet: 403, status: 403 },
  { account: 503, wallet: 404, status: 404 },
  { account: 403, wallet: 503, status: 403 },
  { account: 404, wallet: 503, status: 404 },
])(
  'wallet account$account plus wallet$wallet cannot expose old balance after resource $status',
  async ({ account, wallet, status }) => {
    const failures: Failures = { account: { status: account }, wallet: { status: wallet } };
    const f = fixture(failures);
    expect(f.view.result.current.data).toEqual(previous);
    await act(() => f.view.result.current.refresh());
    await waitFor(() => expect(f.view.result.current.error?.httpStatus).toBe(status));
    expect(f.view.result.current.data).toBeUndefined();
    expect(f.scope().enabled).toBe(true);
    expect(f.scope().epoch).toBe(0);
    expect(f.scope().client.getQueryData(f.otherKey)).toEqual({ authorized: true });
    expect(f.recover).not.toHaveBeenCalled();
    await act(() => f.scope().client.invalidateQueries());
    expect(f.fetcher).toHaveBeenCalledOnce();
    expect(f.upstream).toHaveBeenCalledTimes(2);
    delete failures.account;
    delete failures.wallet;
    await act(() => f.view.result.current.refresh());
    await waitFor(() => expect(f.view.result.current.data?.balanceMicro).toBe('25000'));
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(f.scope().client.getQueryData(f.otherKey)).toEqual({ authorized: true });
  },
);

test.each([
  { account: 503, wallet: 401 },
  { account: 403, wallet: 401 },
  { account: 404, wallet: 401 },
  { account: 401, wallet: 403 },
  { account: 401, wallet: 404 },
])(
  'wallet account$account plus wallet$wallet must recover identity instead of only rejecting the resource',
  async ({ account, wallet }) => {
    const f = fixture({ account: { status: account }, wallet: { status: wallet } });
    await act(() => f.view.result.current.refresh());
    await waitFor(() => expect(f.recover).toHaveBeenCalledOnce());
    expect(f.recover).toHaveBeenCalledWith(expect.objectContaining({ kind: 'unauthenticated' }));
    expect(f.view.result.current.data).toBeUndefined();
    expect(f.scope().enabled).toBe(false);
    expect(f.scope().client.getQueryData(f.otherKey)).toBeUndefined();
    await act(() => f.scope().client.invalidateQueries());
    expect(f.fetcher).toHaveBeenCalledOnce();
    expect(f.upstream).toHaveBeenCalledTimes(2);
  },
);

test.each([
  { account: { status: 503 }, wallet: { status: 403, code: 'origin_denied' }, selected: 503 },
  { account: { status: 403, code: 'origin_denied' }, wallet: { status: 503 }, selected: 403 },
  { account: { status: 429 }, wallet: { status: 503 }, selected: 429 },
])(
  'wallet ordinary failures preserve the authorized DTO and original account-first feedback: $selected',
  async ({ account, wallet, selected }) => {
    const f = fixture({ account, wallet });
    await act(() => f.view.result.current.refresh());
    await waitFor(() => expect(f.view.result.current.error?.httpStatus).toBe(selected));
    expect(f.view.result.current.data).toEqual(previous);
    expect(f.scope().enabled).toBe(true);
    expect(f.scope().epoch).toBe(0);
    expect(f.scope().client.getQueryData(f.otherKey)).toEqual({ authorized: true });
    expect(f.recover).not.toHaveBeenCalled();
  },
);

test.each([
  [{ kind: 'forbidden' }, { kind: 'session-changed' }],
  [{ kind: 'business', httpStatus: 404 }, { kind: 'session-changed' }],
  [{ kind: 'session-changed' }, { kind: 'forbidden' }],
] satisfies [AuthError, AuthError][])(
  'wallet session change takes precedence over simultaneous resource refusal: %j / %j',
  async (account, wallet) => {
    const request = vi.fn<ConsoleRequest>(({ path }) =>
      Promise.resolve({ ok: false, error: path.endsWith('/account') ? account : wallet }),
    );
    expect(await createBillingService(request).wallet()).toEqual({
      ok: false,
      error: { kind: 'session-changed' },
    });
  },
);

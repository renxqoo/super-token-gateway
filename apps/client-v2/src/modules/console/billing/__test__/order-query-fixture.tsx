import { useEffect, useState, type ReactNode } from 'react';
import { act } from '@testing-library/react';
import { beforeEach, afterEach, vi } from 'vitest';
import {
  AccountQueryProvider,
  QueryFocusBridge,
  type AccountQueryIdentity,
  useAccountQueryScope,
} from '../../../../lib/query';
import { usePaymentOrderQuery, useTopupOrdersQuery } from '../order-query';
import { order } from './payment-fixtures';
import { stripeOrder, stripePage } from './stripe-ui-fixtures';

export const owner = { id: order.userId, issuer: 'https://core.example' };
const payment = { owner, result: { ok: true as const, data: order }, dataUpdatedAt: 1 };
export const history = {
  owner,
  result: {
    ok: true as const,
    data: { ...stripePage, total: 1, items: [{ ...stripeOrder, userId: owner.id }] },
  },
  dataUpdatedAt: 1,
};
let hidden = false;
export const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1000000);
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
    hidden ? 'hidden' : 'visible',
  );
  fetcher.mockReset().mockImplementation((url) =>
    Promise.resolve(
      Response.json({
        ok: true,
        data: requestUrl(url).includes('nowpayments') ? order : history.result.data,
      }),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
export function fixture() {
  let identity: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 };
  const listeners = new Set<() => void>();
  const source = {
    getIdentity: () => identity,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
  let scope: ReturnType<typeof useAccountQueryScope> | undefined;
  function Inspect() {
    const current = useAccountQueryScope();
    useEffect(() => {
      scope = current;
    }, [current]);
    return null;
  }
  function Provider({ children }: { children: ReactNode }) {
    return (
      <AccountQueryProvider source={source}>
        <QueryFocusBridge />
        <Inspect />
        {children}
      </AccountQueryProvider>
    );
  }
  return {
    Provider,
    scope: () => {
      if (!scope) throw new Error('Missing scope');
      return scope;
    },
    change: (next: AccountQueryIdentity) => {
      identity = next;
      for (const notify of listeners) notify();
    },
  };
}
export function HistoryProbe({
  name = 'one',
  initialPage = 1,
}: {
  name?: string;
  initialPage?: number;
}) {
  const [page, setPage] = useState(initialPage);
  const query = useTopupOrdersQuery({ page, size: 20 }, history);
  return (
    <>
      <button onClick={() => void query.refresh()}>{name}</button>
      <button onClick={() => setPage(2)}>page-{name}</button>
      <output data-testid={name}>
        {query.data ? `${query.data.page}:${query.data.items[0]?.id}` : 'empty'}:{query.error?.kind}
      </output>
    </>
  );
}
export function PaymentProbe({ name = 'one' }: { name?: string }) {
  const query = usePaymentOrderQuery(order.id, payment);
  return (
    <>
      <button onClick={() => void query.refresh()}>{name}</button>
      <output data-testid={name}>
        {query.data?.state ?? 'empty'}:{query.error?.kind}
      </output>
    </>
  );
}
export async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await vi.advanceTimersByTimeAsync(0);
  });
}

export { order };

export function setHidden(value: boolean) {
  hidden = value;
}

export function requestUrl(url: RequestInfo | URL) {
  return url instanceof Request ? url.url : url.toString();
}

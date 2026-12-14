import { useLayoutEffect, type ReactNode } from 'react';
import { vi } from 'vitest';
import {
  AccountQueryProvider,
  PublicQueryProvider,
  QueryFocusBridge,
  accountQueryKey,
  readQueryResult,
  useAccountQueryScope,
  type AccountQueryIdentity,
} from '../../../../lib/query';
import { ConsoleRecoveryProvider } from '../console-recovery';
import { useConsoleQuery, type ConsoleQueryInitial } from '../query';

export const owner = { id: '42', issuer: 'https://core.example' };

export function initial(data = 'private DTO'): ConsoleQueryInitial<string> {
  return { owner, result: { ok: true, data }, dataUpdatedAt: Date.now() };
}

export function fixture() {
  let identity: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 };
  let scope: ReturnType<typeof useAccountQueryScope> | undefined;
  const values = new Map<string, ReturnType<typeof useValue>>();
  const listeners = new Set<() => void>();
  const source = {
    getIdentity: () => identity,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
  const recover = vi.fn<() => Promise<void>>().mockImplementation(() => Promise.resolve());
  function Inspect() {
    const current = useAccountQueryScope();
    useLayoutEffect(() => {
      scope = current;
    }, [current]);
    return null;
  }
  function Provider({ children }: { children: ReactNode }) {
    return (
      <PublicQueryProvider>
        <AccountQueryProvider source={source}>
          <QueryFocusBridge />
          <Inspect />
          <ConsoleRecoveryProvider recover={recover}>{children}</ConsoleRecoveryProvider>
        </AccountQueryProvider>
      </PublicQueryProvider>
    );
  }
  return {
    Provider,
    recover,
    capture(id: string) {
      return (value: ReturnType<typeof useValue>) => {
        values.set(id, value);
      };
    },
    value(id = 'first') {
      const value = values.get(id);
      if (!value) throw new Error('Missing query consumer');
      return value;
    },
    change(next: AccountQueryIdentity) {
      identity = next;
      for (const notify of listeners) notify();
    },
    scope() {
      if (!scope) throw new Error('Missing scope');
      return scope;
    },
    key(resource = 'conversation') {
      if (!scope) throw new Error('Missing scope');
      return accountQueryKey(scope.epoch, ['command-test', resource]);
    },
  };
}

export type ValueOptions = Partial<Parameters<typeof useConsoleQuery<string>>[0]>;

export function useValue(resource = 'conversation', options: ValueOptions = {}) {
  return useConsoleQuery({
    queryKey: ['command-test', resource],
    queryFn: ({ signal }) =>
      readQueryResult(`/api/console/${resource}`, {
        signal,
        retry: false,
        parse(data) {
          if (typeof data !== 'string') throw new Error('Invalid DTO');
          return data;
        },
      }),
    staleTime: Infinity,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    ...options,
  });
}

export function Value({
  id,
  resource,
  options,
  capture,
}: {
  id: string;
  resource?: string;
  options?: ValueOptions;
  capture?: (value: ReturnType<typeof useValue>) => void;
}) {
  const value = useValue(resource, options);
  useLayoutEffect(() => capture?.(value), [capture, value]);
  return <p data-testid={id}>{value.data ?? value.error?.kind ?? 'pending'}</p>;
}

export async function flush() {
  await Promise.resolve();
}

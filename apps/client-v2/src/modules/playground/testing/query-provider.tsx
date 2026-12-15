import { useLayoutEffect, useState, type ReactNode } from 'react';
import { render, renderHook, type RenderHookOptions } from '@testing-library/react';
import {
  AccountQueryProvider,
  PublicQueryProvider,
  useAccountQueryScope,
  type AccountQueryIdentity,
  type QueryOwner,
} from '../../../lib/query';

export const playgroundQueryOwner = { id: '42', issuer: 'https://core.example' };

export function PlaygroundQueryTestProvider({
  children,
  owner = playgroundQueryOwner,
}: {
  children: ReactNode;
  owner?: QueryOwner;
}) {
  const [source] = useState(() => ({
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  }));
  return (
    <AccountQueryProvider source={source}>
      <PublicQueryProvider>{children}</PublicQueryProvider>
    </AccountQueryProvider>
  );
}

export function renderWithPlaygroundQuery(ui: ReactNode) {
  return render(ui, { wrapper: PlaygroundQueryTestProvider });
}

export function renderHookWithPlaygroundQuery<T, P>(
  hook: (props: P) => T,
  options?: RenderHookOptions<P>,
) {
  const Wrapper = options?.wrapper;
  return renderHook(hook, {
    ...options,
    wrapper: ({ children }) => (
      <PlaygroundQueryTestProvider>
        {Wrapper ? <Wrapper>{children}</Wrapper> : children}
      </PlaygroundQueryTestProvider>
    ),
  });
}

export function createPlaygroundQueryHarness(owner: QueryOwner = playgroundQueryOwner) {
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
  let current: ReturnType<typeof useAccountQueryScope> | undefined;
  function Capture() {
    const scope = useAccountQueryScope();
    useLayoutEffect(() => {
      current = scope;
    });
    return null;
  }
  function Provider({ children }: { children: ReactNode }) {
    return (
      <AccountQueryProvider source={source}>
        <PublicQueryProvider>
          <Capture />
          {children}
        </PublicQueryProvider>
      </AccountQueryProvider>
    );
  }
  return {
    Provider,
    scope: () => {
      if (!current) throw new Error('Missing query scope');
      return current;
    },
    identity: (next: AccountQueryIdentity) => {
      identity = next;
      for (const listener of listeners) listener();
    },
  };
}

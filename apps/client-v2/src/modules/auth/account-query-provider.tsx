'use client';

import { useContext, useState, type ReactNode } from 'react';
import { AccountQueryProvider, QueryFocusBridge, type AccountQueryIdentity } from '../../lib/query';
import { AuthContext } from './store/auth-context';

export function AuthAccountQueryProvider({ children }: { children: ReactNode }) {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('Authentication context is unavailable');
  const [source] = useState(() => ({
    getIdentity: (): AccountQueryIdentity => {
      const { snapshot, revision, sessionOrigin } = auth.store.getState();
      return snapshot.status === 'authenticated'
        ? {
            status: snapshot.status,
            owner: { id: snapshot.session.user.id, issuer: snapshot.session.user.issuer },
            revision,
            bootstrap: sessionOrigin === 'initial' || sessionOrigin === 'restoration',
          }
        : { status: snapshot.status, revision };
    },
    subscribe: auth.store.subscribe,
    recovery: {
      subscribe: auth.controller.subscribeRestoration,
      restore: async () => {
        await auth.controller.restore(false);
      },
    },
  }));
  return (
    <AccountQueryProvider source={source}>
      <QueryFocusBridge />
      {children}
    </AccountQueryProvider>
  );
}

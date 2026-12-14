'use client';

import { useLayoutEffect, useState, type ReactNode } from 'react';
import { callAuthAction } from './call-auth-action';
import { restoreAuthSession } from './restore-auth-session';
import { createAuthStore } from './store/create-auth-store';
import { createAuthController } from './store/create-auth-controller';
import { AuthContext } from './store/auth-context';
import type { AuthActionsPort, AuthSnapshot } from './auth-contract';

export type AuthProviderActions = Omit<AuthActionsPort, 'restore'> &
  Partial<Pick<AuthActionsPort, 'restore'>>;

export function AuthProvider({
  children,
  actions,
  initialSnapshot,
}: {
  children: ReactNode;
  actions: AuthProviderActions;
  initialSnapshot: AuthSnapshot;
}) {
  const [context] = useState(() => {
    const store = createAuthStore(initialSnapshot);
    return {
      store,
      controller: createAuthController({
        store,
        actions: {
          restore: actions.restore ?? restoreAuthSession,
          login: (input) => callAuthAction(() => actions.login(input)),
          logout: () => callAuthAction(actions.logout),
        },
      }),
    };
  });
  useLayoutEffect(() => context.controller.attach(), [context]);
  return <AuthContext value={context}>{children}</AuthContext>;
}

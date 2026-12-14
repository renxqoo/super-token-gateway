'use client';

import { createContext, useContext, Fragment, type ReactNode } from 'react';
import { useAuth, type AuthSession } from '../../auth';
import { NavigationStateScopeProvider } from '../../../lib/navigation-state';

const ConsoleAccountContext = createContext<AuthSession['user'] | null>(null);

export function ConsoleAccountProvider({
  account,
  children,
}: {
  account: AuthSession['user'];
  children: ReactNode;
}) {
  const { revision } = useAuth();
  const identity = JSON.stringify([account.issuer ?? '', account.id])
    .split('')
    .map((character) => character.charCodeAt(0).toString(16).padStart(4, '0'))
    .join('');
  return (
    <ConsoleAccountContext value={account}>
      <Fragment key={`${identity}:${revision}`}>
        <NavigationStateScopeProvider scope={`account-id:${identity}`}>
          {children}
        </NavigationStateScopeProvider>
      </Fragment>
    </ConsoleAccountContext>
  );
}

export function useOptionalConsoleAccount() {
  return useContext(ConsoleAccountContext);
}

export function useConsoleAccount() {
  const value = useContext(ConsoleAccountContext);
  if (!value) throw new Error('Console account context is unavailable');
  return value;
}

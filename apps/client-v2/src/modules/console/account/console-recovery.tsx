'use client';

import { createContext, useContext, useEffect, type ReactNode } from 'react';
import type { AuthError } from '../../auth';

export type ConsoleRecoveryPort = (reason: AuthError | string) => Promise<void>;
const RecoveryContext = createContext<ConsoleRecoveryPort | null>(null);

export function ConsoleRecoveryProvider({
  recover,
  children,
}: {
  recover: ConsoleRecoveryPort;
  children: ReactNode;
}) {
  return <RecoveryContext value={recover}>{children}</RecoveryContext>;
}

export function useConsoleRecovery() {
  return useContext(RecoveryContext);
}

export function useConsoleErrorRecovery(error: AuthError | null | undefined) {
  const recover = useConsoleRecovery();
  useEffect(() => {
    if (recover && error && (error.kind === 'unauthenticated' || error.kind === 'session-changed'))
      void recover(error);
  }, [recover, error]);
}

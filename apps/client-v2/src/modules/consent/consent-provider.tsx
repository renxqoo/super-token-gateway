'use client';

import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createConsentStore, type ConsentState } from './consent-storage';

function disabled(): ConsentState {
  return 'disabled';
}

const Context = createContext({
  state: disabled(),
  read: disabled,
  choose: (_allow: boolean): boolean => false,
});

export function ConsentProvider({
  children,
  serverOptOut,
}: {
  children: ReactNode;
  serverOptOut: boolean;
}) {
  const [store] = useState(() => createConsentStore(serverOptOut));
  const state = useSyncExternalStore(store.subscribe, store.snapshot, disabled);
  return <Context value={{ state, read: store.read, choose: store.choose }}>{children}</Context>;
}

export function useConsent() {
  return useContext(Context);
}

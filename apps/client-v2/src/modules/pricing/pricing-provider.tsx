'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

interface PricingSummaryStore {
  getSnapshot: () => string | null;
  subscribe: (listener: () => void) => () => void;
  publish: (next: string | null) => void;
}

function createPricingSummaryStore(initial: string | null): PricingSummaryStore {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish: (next) => {
      if (value === next) return;
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

const PricingSummaryContext = createContext<PricingSummaryStore | null>(null);

export function PricingProvider({
  children,
  initialMaxDiscount = null,
}: {
  children: ReactNode;
  initialMaxDiscount?: string | null;
}) {
  const [store] = useState(() => createPricingSummaryStore(initialMaxDiscount));
  return <PricingSummaryContext value={store}>{children}</PricingSummaryContext>;
}

export function usePricingMaxDiscount(): string | null {
  const store = useContext(PricingSummaryContext);
  return useSyncExternalStore(
    (listener) => (store ? store.subscribe(listener) : () => {}),
    () => store?.getSnapshot() ?? null,
    () => store?.getSnapshot() ?? null,
  );
}

export function usePublishPricingMaxDiscount(value: string | null) {
  const store = useContext(PricingSummaryContext);
  useEffect(() => {
    store?.publish(value);
  }, [store, value]);
}

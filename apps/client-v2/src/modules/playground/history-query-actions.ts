import { useLayoutEffect, useRef } from 'react';
import { hashKey } from '@tanstack/react-query';
import type { HistoryAccountScope } from './history-query-state';

export function useHistoryReadGate(
  scope: HistoryAccountScope,
  key: readonly unknown[],
  enabled: boolean,
) {
  const committed = useRef<{ key: string; enabled: boolean; token: object } | null>(null);
  const keyHash = hashKey(key);
  const current = scope.capture();
  useLayoutEffect(() => {
    const previous = committed.current;
    committed.current = {
      key: keyHash,
      enabled,
      token:
        previous?.key === keyHash && previous.enabled === enabled && current()
          ? previous.token
          : {},
    };
  });
  useLayoutEffect(
    () => () => {
      committed.current = null;
    },
    [],
  );
  return () => {
    const receipt = committed.current;
    return receipt?.key === keyHash && receipt.enabled && current()
      ? () => current() && committed.current?.token === receipt.token
      : undefined;
  };
}

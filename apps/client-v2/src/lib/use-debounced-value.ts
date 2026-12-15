'use client';

import { useEffect, useState } from 'react';
import { delay } from './async';

export function useDebouncedValue<T>(value: T, delayMs: number, enabled = true) {
  const [draft, setDraft] = useState({ value, delayMs, enabled, version: 0 });
  const [settled, setSettled] = useState<{ value: T; version: number } | null>(null);
  if (!Object.is(draft.value, value) || draft.delayMs !== delayMs || draft.enabled !== enabled)
    setDraft({ value, delayMs, enabled, version: draft.version + 1 });
  useEffect(() => {
    if (!draft.enabled) return () => {};
    const cancellation = new AbortController();
    void delay(draft.delayMs, cancellation.signal).then(
      () => setSettled({ value: draft.value, version: draft.version }),
      () => {},
    );
    return () => cancellation.abort();
  }, [draft]);
  if (enabled && settled?.version === draft.version)
    return { value: settled.value, ready: true as const };
  return { value: settled?.value, ready: false as const };
}

'use client';

import { useState, useTransition } from 'react';
import { useRouter } from '../../lib/navigation';
import type { PlaygroundModel } from './contract';

export function useTrialAvailability(
  availability: PlaygroundModel['availability'],
  showInitialError = false,
) {
  const router = useRouter();
  const [attempted, setAttempted] = useState(false);
  const [checking, startTransition] = useTransition();

  function retry() {
    if (!checking) startTransition(() => router.refresh());
  }
  function check() {
    setAttempted(Boolean(availability));
    if (availability === 'unknown') retry();
    return Boolean(availability);
  }

  return {
    check,
    retry,
    checking,
    error: (attempted || showInitialError) && !checking ? availability : undefined,
    recovered: attempted && !checking && availability === undefined,
    clear: () => setAttempted(false),
  };
}

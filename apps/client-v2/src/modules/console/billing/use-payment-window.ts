'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { scheduleDeadline } from '../../../lib/schedule-deadline';

export function usePaymentWindow(expiresAt: string | null, onExpire?: () => void) {
  const [snapshot, setSnapshot] = useState<{ expiresAt: string; value: number } | null>(null);
  const notified = useRef<string | null>(null);
  const expire = useEffectEvent(() => onExpire?.());
  useEffect(() => {
    if (!expiresAt) return () => {};
    const deadlineKey = expiresAt;
    const deadline = Date.parse(deadlineKey);
    if (!Number.isFinite(deadline)) return () => {};
    let cancelTick: (() => void) | undefined;
    let published: number | undefined;
    function stop() {
      cancelTick?.();
      cancelTick = undefined;
    }
    function synchronize() {
      stop();
      const remaining = Math.max(0, deadline - Date.now());
      const value = Math.ceil(remaining / 1000);
      if (published !== value) {
        published = value;
        setSnapshot({ expiresAt: deadlineKey, value });
      }
      if (remaining === 0) {
        if (notified.current !== deadlineKey) {
          notified.current = deadlineKey;
          expire();
        }
      } else if (document.visibilityState === 'visible') {
        const next = performance.now() + (remaining % 1000 || 1000);
        cancelTick = scheduleDeadline(next, synchronize, () => performance.now());
      }
    }
    synchronize();
    document.addEventListener('visibilitychange', synchronize);
    window.addEventListener('focus', synchronize);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', synchronize);
      window.removeEventListener('focus', synchronize);
    };
  }, [expiresAt]);
  return snapshot?.expiresAt === expiresAt ? snapshot.value : null;
}

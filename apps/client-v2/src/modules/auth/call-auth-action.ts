'use client';

import { startTransition } from 'react';
import type { AuthError, AuthResult } from './auth-contract';

export function callAuthAction<T>(
  action: () => Promise<AuthResult<T>>,
  transportError: AuthError = { kind: 'network' },
): Promise<AuthResult<T>> {
  return new Promise((resolve) => {
    startTransition(async () => {
      try {
        resolve(await action());
      } catch {
        resolve({ ok: false, error: transportError });
      }
    });
  });
}

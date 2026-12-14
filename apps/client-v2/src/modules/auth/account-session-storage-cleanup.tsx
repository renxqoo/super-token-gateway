'use client';

import { useEffect } from 'react';
import { clearAccountDatabase } from '../../lib/account-database';
import { clearAccountSessionStorage } from '../../lib/account-session-storage';
import { useAuth } from './session';

export function AccountSessionStorageCleanup() {
  const { status, user, sessionOrigin } = useAuth();
  const id = user?.id;
  const issuer = user?.issuer;
  useEffect(() => {
    if (status === 'authenticated' && id && issuer) {
      clearAccountSessionStorage({ id, issuer });
      void clearAccountDatabase({ id, issuer }).catch(() => {});
    } else if (status === 'anonymous' && sessionOrigin === 'initial') {
      clearAccountSessionStorage();
      void clearAccountDatabase().catch(() => {});
    }
  }, [status, id, issuer, sessionOrigin]);
  return null;
}

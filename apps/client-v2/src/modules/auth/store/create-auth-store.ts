import { createStore } from 'zustand/vanilla';
import type { AuthSnapshot } from '../auth-contract';

export interface AuthState {
  snapshot: AuthSnapshot;
  revision: number;
  registeredUsername: string;
  sessionOrigin: 'initial' | 'login' | 'cancelled-login' | 'restoration';
}

export function createAuthStore(snapshot: AuthSnapshot = { status: 'anonymous' }) {
  return createStore<AuthState>()(() => ({
    snapshot,
    revision: 0,
    registeredUsername: '',
    sessionOrigin: 'initial',
  }));
}

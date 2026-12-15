import { createContext } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { AuthState } from './create-auth-store';
import type { createAuthController } from './create-auth-controller';

export const AuthContext = createContext<{
  store: StoreApi<AuthState>;
  controller: ReturnType<typeof createAuthController>;
} | null>(null);

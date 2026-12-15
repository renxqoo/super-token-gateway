'use client';

import { useContext } from 'react';
import { useStore } from 'zustand';
import { AuthContext } from './store/auth-context';
import type { AuthActionsPort } from './auth-contract';
import type { AuthCredentials, AuthError, AuthSnapshot, AuthUser } from './auth-contract';
import type { AuthState } from './store/create-auth-store';

export interface AuthView {
  isLogin: boolean;
  status: AuthSnapshot['status'];
  user: Readonly<AuthUser> | null;
  error: AuthError | null;
  revision: number;
  registeredUsername: string;
  sessionOrigin: AuthState['sessionOrigin'];
  login: (input: AuthCredentials, signal?: AbortSignal) => ReturnType<AuthActionsPort['login']>;
  logout: AuthActionsPort['logout'];
  restore: (broadcast?: boolean) => ReturnType<AuthActionsPort['restore']>;
  rememberRegistration: (username: string) => void;
}

export function useAuth(): AuthView {
  const context = useContext(AuthContext);
  if (!context) throw new Error('Authentication context is unavailable');
  const { snapshot, revision, registeredUsername, sessionOrigin } = useStore(context.store);
  const isLogin = snapshot.status === 'authenticated';
  return {
    isLogin,
    status: snapshot.status,
    user: isLogin ? snapshot.session.user : null,
    error: snapshot.status === 'unavailable' ? snapshot.error : null,
    revision,
    registeredUsername,
    sessionOrigin,
    login: context.controller.login,
    logout: context.controller.logout,
    restore: context.controller.restore,
    rememberRegistration: context.controller.rememberRegistration,
  };
}

export function usePasswordChange() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('Authentication context is unavailable');
  return context.controller.changePassword;
}

import type { StoreApi } from 'zustand/vanilla';
import type {
  AuthActionsPort,
  AuthClockSample,
  AuthCredentials,
  AuthResult,
  AuthSession,
  AuthSnapshot,
} from '../auth-contract';
import type { AuthState } from './create-auth-store';
import type { AuthRestoration } from './create-auth-restoration';
import { createAuthAttachment } from './create-auth-attachment';
import { createAuthRestoration } from './create-auth-restoration';
import { requestAuthLock } from './request-auth-lock';
import { runAuthMutation } from './run-auth-mutation';
import { announceAuthChange } from './auth-change-marker';
import type { PasswordChangeResult } from '../account-profile-contract';

export interface AuthControllerOptions {
  store: StoreApi<AuthState>;
  actions: AuthActionsPort;
  lock?: typeof requestAuthLock;
  now?: () => number;
}

export function createAuthController(options: AuthControllerOptions) {
  const context = createAuthControllerContext(options);
  const restore = createAuthRestoration(context);
  const synchronize = createAuthSynchronization(context, restore);
  return {
    attach: createAuthAttachment(context, restore, synchronize),
    restore,
    subscribeRestoration: (capture: () => () => void) => {
      context.restorations.add(capture);
      return () => {
        context.restorations.delete(capture);
      };
    },
    login: (input: AuthCredentials, signal?: AbortSignal) =>
      runAuthMutation(
        context,
        {
          task: () => context.actions.login(input),
          snapshot: (session) => ({ status: 'authenticated', session }),
          sessionOrigin: 'login',
          signal,
        },
        synchronize,
      ),
    logout: () =>
      runAuthMutation(
        context,
        {
          task: () => context.actions.logout(),
          snapshot: () => ({ status: 'anonymous' }),
          sessionOrigin: 'initial',
        },
        synchronize,
      ),
    changePassword: (task: () => Promise<AuthResult<PasswordChangeResult>>, signal: AbortSignal) =>
      runAuthMutation(
        context,
        {
          task,
          snapshot: ({ session }) =>
            session ? { status: 'authenticated', session } : { status: 'anonymous' },
          sessionOrigin: 'restoration',
          signal,
        },
        synchronize,
      ),
    rememberRegistration: (username: string) =>
      context.store.setState({ registeredUsername: username }),
  };
}

function createAuthSynchronization(context: AuthControllerContext, restore: AuthRestoration) {
  return (silent = false) => {
    if (!context.active) return;
    if (context.mutating > 0) {
      context.syncRequested = true;
      return;
    }
    context.generation++;
    context.refreshing = null;
    void restore(silent, silent);
  };
}

function createAuthControllerContext({
  store,
  actions,
  lock = requestAuthLock,
  now = Date.now,
}: AuthControllerOptions) {
  const { snapshot: initial } = store.getState();
  const context = {
    store,
    actions,
    lock,
    clockSample: null as AuthClockSample | null,
    now: (): number => {
      const sample = context.clockSample;
      return sample ? sample.serverTime + (performance.now() - sample.receivedAt) : now();
    },
    lastSession: initial.status === 'authenticated' ? initial.session : null,
    pendingIdentity: null as {
      userId: string | null;
      sessionOrigin: AuthState['sessionOrigin'];
    } | null,
    active: false,
    generation: 0,
    lifetime: new AbortController(),
    refreshing: null as {
      promise: Promise<AuthResult<AuthSession | null>>;
      finished: boolean;
    } | null,
    restorations: new Set<() => () => void>(),
    authMarker: null as string | null,
    markerReadable: false,
    cancelRestoration: null as (() => void) | null,
    channel: null as BroadcastChannel | null,
    detach: null as (() => void) | null,
    mutating: 0,
    syncRequested: false,
    renewalRetry: null as { attempt: number; deadline: number } | null,
    reschedule: null as (() => void) | null,
    aborted: (): AuthResult<never> => ({ ok: false, error: { kind: 'aborted' } }),
    current: (expected: number) => context.active && context.generation === expected,
    apply: (snapshot: AuthSnapshot, boundary = false, sessionOrigin?: AuthState['sessionOrigin']) =>
      applyAuthSnapshot(context, snapshot, { boundary, sessionOrigin }),
    publish: () => publishAuthChange(context),
  };
  return context;
}

function applyAuthSnapshot(
  context: {
    store: StoreApi<AuthState>;
    lastSession: AuthSession | null;
  },
  snapshot: AuthSnapshot,
  { boundary, sessionOrigin }: { boundary: boolean; sessionOrigin?: AuthState['sessionOrigin'] },
) {
  if (snapshot.status === 'authenticated') context.lastSession = snapshot.session;
  else if (snapshot.status === 'anonymous') context.lastSession = null;
  context.store.setState((state) => ({
    snapshot,
    revision: state.revision + (boundary ? 1 : 0),
    ...(boundary ? { registeredUsername: '' } : {}),
    ...(sessionOrigin ? { sessionOrigin } : {}),
  }));
}

function publishAuthChange(context: AuthControllerContext) {
  const marker = announceAuthChange(context);
  context.authMarker = marker.value;
  context.markerReadable = marker.available;
}

export type AuthControllerContext = ReturnType<typeof createAuthControllerContext>;

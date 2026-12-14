import type { AuthResult, AuthSnapshot } from '../auth-contract';
import type { AuthControllerContext } from './create-auth-controller';
import type { AuthState } from './create-auth-store';

interface AuthMutation<T> {
  task: () => Promise<AuthResult<T>>;
  snapshot: (data: T) => AuthSnapshot;
  sessionOrigin: AuthState['sessionOrigin'];
  signal?: AbortSignal;
}

export async function runAuthMutation<T>(
  context: AuthControllerContext,
  mutation: AuthMutation<T>,
  synchronize: (silent?: boolean) => void,
): Promise<AuthResult<T>> {
  if (!context.active || mutation.signal?.aborted) return context.aborted();
  const interruptedRestoration = context.refreshing !== null;
  const expected = ++context.generation;
  context.refreshing = null;
  const { lifetime } = context;
  context.mutating++;
  context.reschedule?.();
  let applied = false;
  const signal = mutation.signal
    ? AbortSignal.any([context.lifetime.signal, mutation.signal])
    : context.lifetime.signal;
  try {
    return await context.lock(async () => {
      if (!context.current(expected) || signal.aborted) return context.aborted();
      const result = await mutation.task();
      if (result.ok) {
        const sessionOrigin = getSessionOrigin(mutation.sessionOrigin, signal);
        const snapshot = mutation.snapshot(result.data);
        if (context.active && context.lifetime === lifetime)
          context.pendingIdentity = {
            userId: snapshot.status === 'authenticated' ? snapshot.session.user.id : null,
            sessionOrigin,
          };
        context.publish();
        if (context.current(expected)) {
          context.renewalRetry = null;
          context.apply(snapshot, true, sessionOrigin);
          applied = true;
          context.pendingIdentity = null;
        }
      }
      if (!context.current(expected)) return context.aborted();
      return signal.aborted ? context.aborted() : result;
    }, signal);
  } finally {
    finishAuthMutation(
      context,
      { lifetime, expected, recheck: interruptedRestoration && !applied },
      synchronize,
    );
  }
}

function finishAuthMutation(
  context: AuthControllerContext,
  state: { lifetime: AbortController; expected: number; recheck: boolean },
  synchronize: (silent?: boolean) => void,
) {
  if (!context.active || context.lifetime !== state.lifetime) return;
  if (context.generation !== state.expected) context.syncRequested = true;
  context.mutating--;
  if (context.mutating !== 0) return;
  if (context.syncRequested) {
    context.syncRequested = false;
    synchronize();
  } else if (state.recheck) synchronize(true);
  else context.reschedule?.();
}

function getSessionOrigin(origin: AuthState['sessionOrigin'], signal: AbortSignal) {
  return origin === 'login' && signal.aborted ? 'cancelled-login' : origin;
}

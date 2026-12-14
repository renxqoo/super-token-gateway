import type { AuthClockSample, AuthError, AuthResult, AuthSession } from '../auth-contract';
import type { AuthControllerContext } from './create-auth-controller';

export function createAuthRestoration(context: AuthControllerContext) {
  return (broadcast = true, silent = false): Promise<AuthResult<AuthSession | null>> => {
    if (!context.active) return Promise.resolve(context.aborted());
    const { snapshot } = context.store.getState();
    const background =
      silent &&
      snapshot.status === 'authenticated' &&
      snapshot.session.sessionExpiresAt > context.now();
    const current = context.refreshing;
    if (current) {
      if (
        snapshot.status === 'authenticated' &&
        (snapshot.session.sessionExpiresAt <= context.now() || (!background && !current.finished))
      )
        context.apply({ status: 'restoring' });
      return current.promise;
    }
    if (!background && snapshot.status !== 'restoring') context.apply({ status: 'restoring' });

    const expected = context.generation;
    const operation: Promise<AuthResult<AuthSession | null>> = context
      .lock(async () => {
        if (!context.current(expected)) return context.aborted();
        const confirmations = [...context.restorations].map((capture) => capture());
        const startedAt = context.now();
        let clockSample: AuthClockSample | undefined;
        const result = await context.actions.restore((sample) => {
          clockSample = sample;
        });
        if (!context.current(expected)) return context.aborted();
        if (clockSample) context.clockSample = clockSample;
        if (!result.ok) return result;
        const { data } = result;
        if (data && data.sessionExpiresAt <= context.now())
          return { ok: false, error: { kind: 'invalid-response' } };
        const { refreshing } = context;
        if (refreshing?.promise === operation) refreshing.finished = true;
        applyAuthRestoration(context, data, { broadcast, startedAt });
        if (data) for (const confirm of confirmations) confirm();
        return result;
      }, context.lifetime.signal)
      .then((result) => settleAuthRestoration(context, { operation, expected }, result));
    context.refreshing = { promise: operation, finished: false };
    context.reschedule?.();
    return operation;
  };
}

export type AuthRestoration = ReturnType<typeof createAuthRestoration>;

function settleAuthRestoration(
  context: AuthControllerContext,
  { operation, expected }: { operation: Promise<AuthResult<AuthSession | null>>; expected: number },
  result: AuthResult<AuthSession | null>,
) {
  if (context.refreshing?.promise === operation) context.refreshing = null;
  if (!context.current(expected)) return result;
  if (!result.ok && result.error.kind !== 'aborted') applyRestoreFailure(context, result.error);
  context.reschedule?.();
  return result;
}

function applyRestoreFailure(context: AuthControllerContext, error: AuthError) {
  const { snapshot } = context.store.getState();
  if (
    snapshot.status === 'authenticated' &&
    snapshot.session.sessionExpiresAt > context.now() &&
    (error.kind === 'network' ||
      error.kind === 'timeout' ||
      error.kind === 'rate-limited' ||
      error.kind === 'invalid-response')
  ) {
    delayRenewal(context, { retryAfterSeconds: error.retryAfterSeconds });
    return;
  }
  context.renewalRetry = null;
  context.apply({ status: 'unavailable', error });
}

function applyAuthRestoration(
  context: AuthControllerContext,
  session: AuthSession | null,
  { broadcast, startedAt }: { broadcast: boolean; startedAt: number },
) {
  const previous = context.lastSession;
  const identityChanged = hasIdentityChanged(previous, session);
  const pending = context.pendingIdentity;
  const pendingOrigin =
    pending?.userId === (session?.user.id ?? null) ? pending.sessionOrigin : undefined;
  updateRenewalRetry(context, session, { startedAt, identityChanged });
  context.apply(
    session ? { status: 'authenticated', session } : { status: 'anonymous' },
    identityChanged,
    pendingOrigin ?? (identityChanged ? 'restoration' : undefined),
  );
  context.pendingIdentity = null;
  if (broadcast && identityChanged) context.publish();
}

function updateRenewalRetry(
  context: AuthControllerContext,
  session: AuthSession | null,
  { startedAt, identityChanged }: { startedAt: number; identityChanged: boolean },
) {
  const priorExpiry = context.lastSession?.accessExpiresAt;
  const attemptedRenewal =
    !identityChanged && priorExpiry !== undefined && priorExpiry <= startedAt;
  if (
    session &&
    (session.accessExpiresAt <= context.now() ||
      (attemptedRenewal && session.accessExpiresAt <= priorExpiry))
  )
    delayRenewal(context, { notBefore: session.accessExpiresAt });
  else context.renewalRetry = null;
}

function delayRenewal(
  context: AuthControllerContext,
  { notBefore = 0, retryAfterSeconds = 0 }: { notBefore?: number; retryAfterSeconds?: number },
) {
  const attempt = Math.min((context.renewalRetry?.attempt ?? 0) + 1, 6);
  const backoff = Math.min(60_000, 1_000 * 2 ** attempt);
  context.renewalRetry = {
    attempt,
    deadline: Math.max(notBefore, context.now() + Math.max(backoff, retryAfterSeconds * 1_000)),
  };
}

function hasIdentityChanged(previous: AuthSession | null, next: AuthSession | null) {
  if (previous?.user.id !== next?.user.id) return true;
  const previousIssuer = previous?.user.issuer;
  const nextIssuer = next?.user.issuer;
  return previousIssuer !== undefined && nextIssuer !== undefined && previousIssuer !== nextIssuer;
}

import { isObject } from '../../../lib/validation';
import { scheduleDeadline } from '../../../lib/schedule-deadline';
import type { AuthControllerContext } from './create-auth-controller';
import type { AuthRestoration } from './create-auth-restoration';
import { authChangeStorageKey, readAuthChangeMarker } from './auth-change-marker';

export function createAuthAttachment(
  context: AuthControllerContext,
  restore: AuthRestoration,
  synchronize: (silent?: boolean) => void,
) {
  return () => {
    context.detach?.();
    context.active = true;
    context.generation++;
    const lifetime = new AbortController();
    context.lifetime = lifetime;
    const schedule = () => scheduleAuthRestoration(context, restore);
    context.reschedule = schedule;
    const unsubscribe = context.store.subscribe(schedule);
    readMarker(context);
    const visibility = () => onVisibility(context, schedule, synchronize);
    const synchronizeIdentity = (marker?: string | null) =>
      onIdentityNotification(context, synchronize, marker);
    const storage = (event: StorageEvent) => {
      if (event.key === authChangeStorageKey || event.key === null) synchronizeIdentity();
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('storage', storage);
    context.channel = createAuthChannel(synchronizeIdentity, lifetime.signal);
    const detach = () => {
      if (lifetime.signal.aborted) return;
      context.active = false;
      context.generation++;
      lifetime.abort();
      context.refreshing = null;
      context.pendingIdentity = null;
      context.syncRequested = false;
      context.mutating = 0;
      context.renewalRetry = null;
      context.reschedule = null;
      context.cancelRestoration?.();
      context.cancelRestoration = null;
      unsubscribe();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('storage', storage);
      context.channel?.close();
      context.channel = null;
      context.detach = null;
    };
    context.detach = detach;
    if (context.store.getState().snapshot.status === 'restoring') void restore(false);
    else schedule();
    return detach;
  };
}

function onVisibility(
  context: AuthControllerContext,
  schedule: () => void,
  synchronize: (silent?: boolean) => void,
) {
  if (document.visibilityState === 'hidden') {
    schedule();
    return;
  }
  const previous = context.authMarker;
  const known = context.markerReadable;
  readMarker(context);
  synchronize(
    context.channel !== null && known && context.markerReadable && previous === context.authMarker,
  );
  schedule();
}

function onIdentityNotification(
  context: AuthControllerContext,
  synchronize: () => void,
  marker?: string | null,
) {
  const previous = context.authMarker;
  readMarker(context);
  if (marker === null || context.authMarker === null || previous !== context.authMarker)
    synchronize();
}

function readMarker(context: AuthControllerContext) {
  const marker = readAuthChangeMarker();
  context.authMarker = marker.value;
  context.markerReadable = marker.available;
}

function createAuthChannel(synchronize: (marker: string | null) => void, signal: AbortSignal) {
  if (typeof BroadcastChannel === 'undefined') return null;
  const channel = new BroadcastChannel('oneaster-auth');
  channel.addEventListener(
    'message',
    (event: MessageEvent<unknown>) => {
      const { data } = event;
      if (isObject(data) && 'type' in data && data.type === 'changed')
        synchronize('marker' in data && typeof data.marker === 'string' ? data.marker : null);
    },
    { signal },
  );
  return channel;
}

function scheduleAuthRestoration(context: AuthControllerContext, restore: AuthRestoration) {
  context.cancelRestoration?.();
  context.cancelRestoration = null;
  const { snapshot } = context.store.getState();
  if (
    !context.active ||
    document.visibilityState === 'hidden' ||
    snapshot.status !== 'authenticated'
  )
    return;
  const now = context.now();
  const { accessExpiresAt, sessionExpiresAt } = snapshot.session;
  if (sessionExpiresAt <= now) {
    context.apply({ status: 'restoring' });
    if (context.mutating > 0) context.syncRequested = true;
    else if (!context.refreshing)
      context.cancelRestoration = scheduleDeadline(now + 1_000, () => void restore(), context.now);
    return;
  }
  const renewalDeadline =
    context.renewalRetry?.deadline ?? (accessExpiresAt > now ? accessExpiresAt : now + 1_000);
  const deadline =
    context.refreshing || context.mutating > 0
      ? sessionExpiresAt
      : Math.min(sessionExpiresAt, renewalDeadline);
  const cancel = scheduleDeadline(
    deadline,
    () => {
      if (context.now() < sessionExpiresAt) void restore(true, true);
      else if (context.mutating > 0) {
        context.syncRequested = true;
        context.apply({ status: 'restoring' });
      } else void restore();
    },
    context.now,
  );
  context.cancelRestoration ??= cancel;
}

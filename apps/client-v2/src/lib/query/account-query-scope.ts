import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { createQueryClient, disposeQueryClient } from './query-client';

export interface QueryOwner {
  id: string;
  issuer?: string;
}

export type AccountQueryIdentity =
  | { status: 'authenticated'; owner: QueryOwner; revision: number; bootstrap?: boolean }
  | { status: 'anonymous' | 'restoring' | 'unavailable'; revision: number };

export interface AccountQuerySource {
  getIdentity: () => AccountQueryIdentity;
  subscribe: (notify: () => void) => () => void;
  recovery?: {
    subscribe: (capture: () => () => void) => () => void;
    restore: () => Promise<void>;
  };
}

export interface AccountInitialData<T> {
  owner: QueryOwner;
  data: T;
  dataUpdatedAt: number;
}

export interface AccountQuerySnapshot {
  client: QueryClient;
  owner: QueryOwner | null;
  revision: number;
  epoch: number;
  enabled: boolean;
}

export function sameQueryOwner(left: QueryOwner, right: QueryOwner) {
  return left.id === right.id && left.issuer === right.issuer;
}

export function accountQueryKey(epoch: number, key: QueryKey): QueryKey {
  return ['account-scope', epoch, ...key];
}

export function createAccountQueryScope(source: AccountQuerySource) {
  const state = createScopeState(source);
  return {
    getSnapshot: () => state.snapshot,
    subscribe: (notify: () => void) => subscribeScope(state, notify),
    capture: (expected?: AccountQuerySnapshot) => captureScope(state, expected),
    rejectIdentity: () => rejectIdentity(state),
    captureRecoveryConfirmation: () => captureRecoveryConfirmation(state),
    recoverIdentity: source.recovery
      ? (restore?: () => Promise<void>) => recoverIdentity(state, restore)
      : undefined,
    initialData: <T>(payload?: AccountInitialData<T>) => initialData(state, payload),
  };
}

function createScopeState(source: AccountQuerySource) {
  const identity = source.getIdentity();
  const active = identity.status === 'authenticated' ? identity : null;
  const client = createQueryClient();
  return {
    source,
    active,
    client,
    epoch: 0,
    bootstrap:
      identity.status !== 'anonymous' &&
      (identity.status !== 'authenticated' || identity.bootstrap !== false),
    snapshot: snapshot(identity, client, 0),
    listeners: new Set<() => void>(),
    unsubscribe: null as (() => void) | null,
    unsubscribeRecovery: null as (() => void) | null,
    disposed: false,
    rejected: false,
  };
}

type ScopeState = ReturnType<typeof createScopeState>;

function snapshot(
  identity: AccountQueryIdentity,
  client: QueryClient,
  epoch: number,
): AccountQuerySnapshot {
  return {
    client,
    epoch,
    revision: identity.revision,
    enabled: identity.status === 'authenticated',
    owner: identity.status === 'authenticated' ? identity.owner : null,
  };
}

function synchronize(state: ScopeState) {
  const identity = state.source.getIdentity();
  const { active } = state;
  const changed = active && identityBoundary(active, identity);
  if (changed) state.rejected = false;
  if (changed) {
    state.epoch++;
    state.bootstrap = false;
    state.active = null;
    disposeQueryClient(state.client);
  }
  if (identity.status === 'anonymous') state.bootstrap = false;
  if (identity.status === 'authenticated' && identity.bootstrap === false) state.bootstrap = false;
  if (identity.status === 'authenticated' && !state.active) state.active = identity;
  if (identity.status !== 'authenticated' && state.active) void state.client.cancelQueries();
  state.snapshot = {
    ...snapshot(identity, state.client, state.epoch),
    enabled: !state.rejected && identity.status === 'authenticated',
  };
  for (const listener of state.listeners) listener();
}

function identityBoundary(
  previous: Extract<AccountQueryIdentity, { status: 'authenticated' }>,
  next: AccountQueryIdentity,
) {
  return (
    next.revision !== previous.revision ||
    next.status === 'anonymous' ||
    (next.status === 'authenticated' && !sameQueryOwner(previous.owner, next.owner))
  );
}

function subscribeScope(state: ScopeState, notify: () => void) {
  state.disposed = false;
  state.listeners.add(notify);
  if (!state.unsubscribe) {
    state.unsubscribeRecovery =
      state.source.recovery?.subscribe(() => captureRecoveryConfirmation(state)) ?? null;
    state.unsubscribe = state.source.subscribe(() => synchronize(state));
    synchronize(state);
  }
  return () => {
    state.listeners.delete(notify);
    if (state.listeners.size > 0) return;
    state.unsubscribe?.();
    state.unsubscribe = null;
    state.unsubscribeRecovery?.();
    state.unsubscribeRecovery = null;
    queueMicrotask(() => {
      if (state.listeners.size > 0) return;
      state.disposed = true;
      disposeQueryClient(state.client);
    });
  };
}

function captureScope(state: ScopeState, expected?: AccountQuerySnapshot) {
  const captured = expected ?? state.snapshot;
  return () => {
    const identity = state.source.getIdentity();
    return (
      !state.disposed &&
      !state.rejected &&
      captured.enabled &&
      identity.status === 'authenticated' &&
      captured.epoch === state.epoch &&
      captured.revision === identity.revision &&
      captured.owner !== null &&
      sameQueryOwner(captured.owner, identity.owner)
    );
  };
}

function initialData<T>(state: ScopeState, payload?: AccountInitialData<T>) {
  if (!payload || !Number.isFinite(payload.dataUpdatedAt) || payload.dataUpdatedAt <= 0)
    return null;
  const current = state.snapshot;
  if (
    !current.enabled ||
    !current.owner ||
    !sameQueryOwner(payload.owner, current.owner) ||
    !state.bootstrap
  )
    return null;
  return { initialData: payload.data, initialDataUpdatedAt: payload.dataUpdatedAt };
}

function rejectIdentity(state: ScopeState) {
  if (!state.rejected) {
    state.rejected = true;
    state.epoch++;
    state.bootstrap = false;
    state.snapshot = { ...state.snapshot, epoch: state.epoch, enabled: false };
    disposeQueryClient(state.client);
    for (const listener of state.listeners) listener();
  }
  return captureRecoveryConfirmation(state);
}

function captureRecoveryConfirmation(state: ScopeState) {
  const { epoch, active, rejected } = state;
  return () => {
    const identity = state.source.getIdentity();
    if (
      !rejected ||
      !active ||
      state.disposed ||
      state.listeners.size === 0 ||
      !state.rejected ||
      state.epoch !== epoch ||
      identity.status !== 'authenticated' ||
      identity.revision !== active.revision ||
      !sameQueryOwner(active.owner, identity.owner)
    )
      return;
    state.rejected = false;
    synchronize(state);
  };
}

async function recoverIdentity(state: ScopeState, restore = state.source.recovery?.restore) {
  if (!restore || state.disposed || state.listeners.size === 0 || !state.rejected) return;
  const { epoch } = state;
  await restore();
  if (
    !state.disposed &&
    state.listeners.size > 0 &&
    state.rejected &&
    state.epoch === epoch &&
    state.source.getIdentity().status === 'authenticated'
  )
    await state.source.recovery?.restore();
}

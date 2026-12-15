import { act, renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import {
  AccountQueryProvider,
  createAccountQueryScope,
  useAccountQueryScope,
  type AccountQueryIdentity,
} from '..';

const owner = { id: 'A', issuer: 'one' };

function fixture() {
  let identity: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 };
  const listeners = new Set<() => void>();
  const source = {
    getIdentity: () => identity,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const view = renderHook(useAccountQueryScope, {
    wrapper: ({ children }) => (
      <AccountQueryProvider source={source}>{children}</AccountQueryProvider>
    ),
  });
  return {
    view,
    change: (next: AccountQueryIdentity) => {
      act(() => {
        identity = next;
        for (const listener of listeners) listener();
      });
    },
  };
}

test('a recovery capture from before rejection cannot authorize a later rejected epoch', () => {
  const { view } = fixture();
  const before = view.result.current.captureRecoveryConfirmation();
  act(() => {
    view.result.current.rejectIdentity();
    before();
  });
  expect(view.result.current.enabled).toBe(false);
});

test('old successful proof cannot unlock a second identity rejection', () => {
  const { view } = fixture();
  let confirm: () => void;
  act(() => {
    confirm = view.result.current.rejectIdentity();
    confirm();
  });
  expect(view.result.current.enabled).toBe(true);
  act(() => {
    view.result.current.rejectIdentity();
    confirm();
  });
  expect(view.result.current.enabled).toBe(false);
  expect(view.result.current.epoch).toBe(2);
});

test.each([
  { id: 'B', issuer: 'one' },
  { id: 'A', issuer: 'two' },
])('proof cannot cross an owner boundary to %j or revive its old SSR seeds', (next) => {
  const { view, change } = fixture();
  const oldClient = view.result.current.client;
  let confirm: () => void;
  act(() => {
    confirm = view.result.current.rejectIdentity();
  });
  change({ status: 'authenticated', owner: next, revision: 0 });
  act(() => {
    view.result.current.rejectIdentity();
    confirm();
  });
  expect(view.result.current.enabled).toBe(false);
  change({ status: 'authenticated', owner, revision: 0 });
  expect(view.result.current.enabled).toBe(true);
  expect(
    view.result.current.initialData({ owner, data: 'old SSR', dataUpdatedAt: Date.now() }),
  ).toBeNull();
  expect(view.result.current.client).toBe(oldClient);
});

test('restoring, anonymous and unmounted sources cannot accept a captured confirmation', async () => {
  const { view, change } = fixture();
  let confirm: () => void;
  act(() => {
    confirm = view.result.current.rejectIdentity();
  });
  change({ status: 'restoring', revision: 0 });
  act(() => confirm());
  expect(view.result.current.enabled).toBe(false);
  change({ status: 'anonymous', revision: 1 });
  act(() => confirm());
  expect(view.result.current.enabled).toBe(false);
  change({ status: 'authenticated', owner, revision: 2 });
  act(() => {
    view.result.current.rejectIdentity();
  });
  const capture = view.result.current.capture();
  const detachedConfirm = view.result.current.captureRecoveryConfirmation();
  view.unmount();
  detachedConfirm();
  await Promise.resolve();
  expect(capture()).toBe(false);
});

test('provider detachment removes proof subscription and rejects its already captured completion', () => {
  let capture: (() => () => void) | undefined;
  let subscribed = 0;
  const scope = createAccountQueryScope({
    getIdentity: () => ({ status: 'authenticated', owner, revision: 0 }),
    subscribe: () => () => {},
    recovery: {
      restore: () => Promise.resolve(),
      subscribe: (factory) => {
        capture = factory;
        subscribed++;
        return () => {
          subscribed--;
        };
      },
    },
  });
  const detach = scope.subscribe(() => {});
  scope.rejectIdentity();
  const complete = capture?.();
  expect(subscribed).toBe(1);
  detach();
  complete?.();
  expect(subscribed).toBe(0);
  expect(scope.getSnapshot().enabled).toBe(false);
});

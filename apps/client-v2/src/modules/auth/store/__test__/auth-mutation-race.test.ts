import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { authChannelFixture } from './auth-channel-fixture';
import { createAuthController } from '../create-auth-controller';
import type { AuthResult } from '../../auth-contract';
import { controllerFixture, session } from './auth-controller-fixture';

beforeEach(() => vi.stubGlobal('BroadcastChannel', void 0));
afterEach(() => vi.unstubAllGlobals());

test('successful logout followed by a failed queued login converges to the server anonymous state', async () => {
  const { channel } = authChannelFixture();
  const fixture = controllerFixture({ status: 'authenticated', session });
  const pending = Promise.withResolvers<AuthResult<null>>();
  vi.mocked(fixture.actions.logout).mockReturnValue(pending.promise);
  vi.mocked(fixture.actions.login).mockResolvedValue({ ok: false, error: { kind: 'business' } });
  vi.mocked(fixture.actions.restore).mockResolvedValue({ ok: true, data: null });
  let tail = Promise.resolve();
  const controller = createAuthController({
    store: fixture.store,
    actions: fixture.actions,
    lock: (task) => {
      const operation = tail.then(() => task());
      tail = operation.then(() => void 0);
      return operation;
    },
  });
  const stop = controller.attach();
  const logout = controller.logout();
  await Promise.resolve();
  const login = controller.login({ username: 'other', password: 'incorrect' });
  pending.resolve({ ok: true, data: null });
  expect(await logout).toEqual({ ok: false, error: { kind: 'aborted' } });
  expect(await login).toEqual({ ok: false, error: { kind: 'business' } });
  await controller.restore(false);
  expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
  expect(fixture.store.getState().snapshot).toEqual({ status: 'anonymous' });
  expect(channel.postMessage).toHaveBeenCalledExactlyOnceWith({
    type: 'changed',
    marker: expect.any(String),
  });
  stop();
});

test('synchronization hides the previous identity while checking and retains its revision on transient recovery', async () => {
  const fixture = controllerFixture({ status: 'authenticated', session });
  const pending = Promise.withResolvers<AuthResult<typeof session | null>>();
  vi.mocked(fixture.actions.restore)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue({ ok: true, data: session });
  const stop = fixture.controller.attach();
  const operation = fixture.controller.restore();
  expect(fixture.store.getState().snapshot).toEqual({ status: 'restoring' });
  pending.resolve({ ok: false, error: { kind: 'network' } });
  await operation;
  expect(fixture.store.getState().snapshot.status).toBe('unavailable');
  await fixture.controller.restore();
  expect(fixture.store.getState().snapshot).toEqual({ status: 'authenticated', session });
  expect(fixture.store.getState().revision).toBe(0);
  stop();
});

test.each(['anonymous', 'unavailable'] as const)(
  'a failed login that interrupts restoration converges to %s instead of loading forever',
  async (status) => {
    const fixture = controllerFixture();
    const pending = Promise.withResolvers<AuthResult<typeof session | null>>();
    vi.mocked(fixture.actions.restore)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(
        status === 'anonymous'
          ? { ok: true, data: null }
          : { ok: false, error: { kind: 'network' } },
      );
    vi.mocked(fixture.actions.login).mockResolvedValue({ ok: false, error: { kind: 'business' } });
    let tail = Promise.resolve();
    const controller = createAuthController({
      store: fixture.store,
      actions: fixture.actions,
      lock: (task) => {
        const operation = tail.then(task);
        tail = operation.then(() => void 0);
        return operation;
      },
    });
    const stop = controller.attach();
    try {
      const restoring = controller.restore(false);
      await Promise.resolve();
      expect(fixture.actions.restore).toHaveBeenCalledOnce();
      const login = controller.login({ username: 'alice', password: 'incorrect' });
      pending.resolve({ ok: true, data: null });
      await restoring;
      expect(await login).toEqual({ ok: false, error: { kind: 'business' } });
      await vi.waitFor(() =>
        expect(fixture.store.getState().snapshot).toEqual(
          status === 'anonymous' ? { status } : { status, error: { kind: 'network' } },
        ),
      );
      expect(fixture.actions.restore).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  },
);

test('cancelling an already sent login preserves the real session without granting automatic navigation', async () => {
  const fixture = controllerFixture();
  const pending = Promise.withResolvers<AuthResult<typeof session>>();
  vi.mocked(fixture.actions.login).mockReturnValue(pending.promise);
  const stop = fixture.controller.attach();
  try {
    const scope = new AbortController();
    const operation = fixture.controller.login(
      { username: 'alice', password: 'password' },
      scope.signal,
    );
    expect(fixture.actions.login).toHaveBeenCalledOnce();
    scope.abort();
    pending.resolve({ ok: true, data: session });
    expect(await operation).toEqual({ ok: false, error: { kind: 'aborted' } });
    expect(fixture.store.getState()).toMatchObject({
      snapshot: { status: 'authenticated', session },
      sessionOrigin: 'cancelled-login',
    });
    expect(fixture.actions.restore).not.toHaveBeenCalled();
    await fixture.controller.restore(false);
    expect(fixture.store.getState().sessionOrigin).toBe('cancelled-login');
  } finally {
    stop();
  }
});

test('cancelling a queued login prevents its credentials from being sent after the lock is released', async () => {
  const fixture = controllerFixture();
  const gate = Promise.withResolvers<void>();
  const controller = createAuthController({
    store: fixture.store,
    actions: fixture.actions,
    lock: (task) => gate.promise.then(task),
  });
  const stop = controller.attach();
  try {
    const scope = new AbortController();
    const operation = controller.login({ username: 'alice', password: 'password' }, scope.signal);
    scope.abort();
    gate.resolve();
    expect(await operation).toEqual({ ok: false, error: { kind: 'aborted' } });
    expect(fixture.actions.login).not.toHaveBeenCalled();
    expect(fixture.store.getState().snapshot).toEqual({ status: 'anonymous' });
  } finally {
    stop();
  }
});

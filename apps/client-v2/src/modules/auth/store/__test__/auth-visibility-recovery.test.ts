import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AuthResult, AuthSession } from '../../auth-contract';
import { controllerFixture, session } from './auth-controller-fixture';
import { authChangeStorageKey } from '../auth-change-marker';

beforeEach(() =>
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function channel() {
      return Object.assign(new EventTarget(), { postMessage: vi.fn(), close: vi.fn() });
    }),
  ),
);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('returning to a visible tab keeps an unexpired authenticated page available while rechecking the session', async () => {
  const fixture = controllerFixture({
    status: 'authenticated',
    session: { ...session, accessExpiresAt: Date.now() + 60000 },
  });
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  vi.mocked(fixture.actions.restore).mockReturnValue(pending.promise);
  const stop = fixture.controller.attach();
  document.dispatchEvent(new Event('visibilitychange'));
  expect(fixture.actions.restore).toHaveBeenCalledOnce();
  expect(fixture.store.getState().snapshot.status).toBe('authenticated');
  pending.resolve({ ok: true, data: null });
  await pending.promise;
  await vi.waitFor(() => expect(fixture.store.getState().snapshot.status).toBe('anonymous'));
  stop();
});

test('returning with an expired session hides protected content until verification completes', async () => {
  const expired = Date.now() - 1;
  const fixture = controllerFixture({
    status: 'authenticated',
    session: { ...session, accessExpiresAt: expired, sessionExpiresAt: expired },
  });
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  vi.mocked(fixture.actions.restore).mockReturnValue(pending.promise);
  const stop = fixture.controller.attach();
  document.dispatchEvent(new Event('visibilitychange'));
  expect(fixture.store.getState().snapshot.status).toBe('restoring');
  pending.resolve({ ok: true, data: null });
  await pending.promise;
  stop();
});

test('an expired initial session never exposes protected content while waiting for recovery', () => {
  vi.useFakeTimers();
  const expired = Date.now() - 1;
  const fixture = controllerFixture({
    status: 'authenticated',
    session: { ...session, accessExpiresAt: expired, sessionExpiresAt: expired },
  });
  const stop = fixture.controller.attach();
  expect(fixture.store.getState().snapshot.status).toBe('restoring');
  stop();
});

test('a pending background check hides the page at the exact session expiry', async () => {
  vi.useFakeTimers();
  const expiry = Date.now() + 200;
  const fixture = controllerFixture({
    status: 'authenticated',
    session: { ...session, accessExpiresAt: expiry, sessionExpiresAt: expiry },
  });
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  vi.mocked(fixture.actions.restore).mockReturnValue(pending.promise);
  const stop = fixture.controller.attach();
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(199);
  expect(fixture.store.getState().snapshot.status).toBe('authenticated');
  await vi.advanceTimersByTimeAsync(1);
  expect(fixture.store.getState().snapshot.status).toBe('restoring');
  pending.resolve({ ok: true, data: null });
  await pending.promise;
  stop();
});

test('explicit recovery hides protected content while a background check is pending', async () => {
  const fixture = controllerFixture({
    status: 'authenticated',
    session: { ...session, accessExpiresAt: Date.now() + 60000 },
  });
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  vi.mocked(fixture.actions.restore).mockReturnValue(pending.promise);
  const stop = fixture.controller.attach();
  document.dispatchEvent(new Event('visibilitychange'));
  void fixture.controller.restore(false);
  expect(fixture.store.getState().snapshot.status).toBe('restoring');
  pending.resolve({ ok: true, data: null });
  await pending.promise;
  stop();
});

test('an identity change missed while hidden forces blocking verification on return', async () => {
  localStorage.removeItem(authChangeStorageKey);
  const fixture = controllerFixture({
    status: 'authenticated',
    session: { ...session, accessExpiresAt: Date.now() + 60000 },
  });
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  vi.mocked(fixture.actions.restore).mockReturnValue(pending.promise);
  const stop = fixture.controller.attach();
  localStorage.setItem(authChangeStorageKey, 'another-session');
  document.dispatchEvent(new Event('visibilitychange'));
  expect(fixture.store.getState().snapshot.status).toBe('restoring');
  pending.resolve({ ok: true, data: null });
  await pending.promise;
  stop();
  localStorage.removeItem(authChangeStorageKey);
});

test('without cross-tab notifications a returning tab blocks while the session is checked', () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  const fixture = controllerFixture({
    status: 'authenticated',
    session: { ...session, accessExpiresAt: Date.now() + 60000 },
  });
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  vi.mocked(fixture.actions.restore).mockReturnValue(pending.promise);
  const stop = fixture.controller.attach();
  document.dispatchEvent(new Event('visibilitychange'));
  expect(fixture.store.getState().snapshot.status).toBe('restoring');
  stop();
});

test.each([1, 5000, 120000])(
  'regression: a %i ms clock rollback cannot trigger renewal before its new deadline',
  async (rollback) => {
    vi.useFakeTimers();
    const started = Date.now();
    const fixture = controllerFixture({
      status: 'authenticated',
      session: { ...session, accessExpiresAt: started + 1000 },
    });
    vi.mocked(fixture.actions.restore).mockReturnValue(new Promise(() => {}));
    const stop = fixture.controller.attach();
    try {
      vi.setSystemTime(started - rollback);
      await vi.advanceTimersByTimeAsync(1000);
      expect(fixture.actions.restore).not.toHaveBeenCalled();
      expect(fixture.store.getState().snapshot.status).toBe('authenticated');
      await vi.advanceTimersByTimeAsync(rollback);
      expect(fixture.actions.restore).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  },
);

test.each([1, 5000, 120000])(
  'regression: a long valid session waits the remaining %i ms after the maximum timer interval',
  async (remainder) => {
    vi.useFakeTimers();
    const longExpiry = Date.now() + 2147483647 + remainder;
    const fixture = controllerFixture({
      status: 'authenticated',
      session: { ...session, accessExpiresAt: longExpiry, sessionExpiresAt: longExpiry },
    });
    vi.mocked(fixture.actions.restore).mockReturnValue(new Promise(() => {}));
    const stop = fixture.controller.attach();
    try {
      await vi.advanceTimersByTimeAsync(2147483647);
      expect(fixture.actions.restore).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(remainder);
      expect(fixture.actions.restore).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  },
);

test('regression: access token expiry inside an active session refreshes silently without hiding protected content or broadcasting to other tabs', async () => {
  vi.useFakeTimers();
  const postMessage = vi.fn();
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function channel() {
      return Object.assign(new EventTarget(), { postMessage, close: vi.fn() });
    }),
  );
  const started = Date.now();
  const currentSession = {
    ...session,
    accessExpiresAt: started + 1000,
    sessionExpiresAt: started + 60000,
  };
  const renewedSession = {
    ...currentSession,
    accessExpiresAt: started + 16000,
  };
  const fixture = controllerFixture({
    status: 'authenticated',
    session: currentSession,
  });
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  vi.mocked(fixture.actions.restore).mockReturnValue(pending.promise);
  const stop = fixture.controller.attach();
  try {
    await vi.advanceTimersByTimeAsync(1000);
    expect(fixture.actions.restore).toHaveBeenCalledOnce();
    expect(fixture.store.getState().snapshot.status).toBe('authenticated');
    pending.resolve({ ok: true, data: renewedSession });
    await pending.promise;
    await vi.waitFor(() =>
      expect(fixture.store.getState().snapshot).toEqual({
        status: 'authenticated',
        session: renewedSession,
      }),
    );
    expect(postMessage).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

test('regression: returning to a visible tab after access expiry inside an active session refreshes silently', async () => {
  const started = Date.now();
  const fixture = controllerFixture({
    status: 'authenticated',
    session: {
      ...session,
      accessExpiresAt: started - 1,
      sessionExpiresAt: started + 60000,
    },
  });
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  vi.mocked(fixture.actions.restore).mockReturnValue(pending.promise);
  const stop = fixture.controller.attach();
  try {
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fixture.actions.restore).toHaveBeenCalledOnce();
    expect(fixture.store.getState().snapshot.status).toBe('authenticated');
    pending.resolve({
      ok: true,
      data: {
        ...session,
        accessExpiresAt: started + 30000,
        sessionExpiresAt: started + 60000,
      },
    });
    await pending.promise;
  } finally {
    stop();
  }
});

test('regression: client clock ahead of server backs off instead of flashing restoring every second', async () => {
  vi.useFakeTimers();
  const started = Date.now();
  const skewedSession = {
    ...session,
    accessExpiresAt: started - 5000,
    sessionExpiresAt: started + 600000,
  };
  const fixture = controllerFixture({
    status: 'authenticated',
    session: skewedSession,
  });
  vi.mocked(fixture.actions.restore).mockResolvedValue({ ok: true, data: skewedSession });
  const stop = fixture.controller.attach();
  try {
    expect(fixture.store.getState().snapshot.status).toBe('authenticated');
    await vi.advanceTimersByTimeAsync(1000);
    expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
    expect(fixture.store.getState().snapshot.status).toBe('authenticated');
    await vi.advanceTimersByTimeAsync(1000);
    expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fixture.actions.restore).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3999);
    expect(fixture.actions.restore).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fixture.actions.restore).toHaveBeenCalledTimes(3);
  } finally {
    stop();
  }
});

test('regression: a silent access refresh that hangs until session expiry hides protected content at session expiry', async () => {
  vi.useFakeTimers();
  const started = Date.now();
  const fixture = controllerFixture({
    status: 'authenticated',
    session: {
      ...session,
      accessExpiresAt: started + 1000,
      sessionExpiresAt: started + 5000,
    },
  });
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  vi.mocked(fixture.actions.restore).mockReturnValue(pending.promise);
  const stop = fixture.controller.attach();
  try {
    await vi.advanceTimersByTimeAsync(1000);
    expect(fixture.actions.restore).toHaveBeenCalledOnce();
    expect(fixture.store.getState().snapshot.status).toBe('authenticated');
    await vi.advanceTimersByTimeAsync(3999);
    expect(fixture.store.getState().snapshot.status).toBe('authenticated');
    await vi.advanceTimersByTimeAsync(1);
    expect(fixture.store.getState().snapshot.status).toBe('restoring');
    pending.resolve({ ok: true, data: null });
    await pending.promise;
  } finally {
    stop();
  }
});

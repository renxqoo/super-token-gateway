import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AuthResult, AuthSession } from '../../auth-contract';
import { authChangeStorageKey } from '../auth-change-marker';
import { authChannelFixture } from './auth-channel-fixture';
import { controllerFixture, session } from './auth-controller-fixture';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('BroadcastChannel', void 0);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test.each([1, 250, 1_000, 1_999])(
  'regression: renewal backoff never extends a session with %i ms left after access expiry',
  async (remaining) => {
    const start = Date.now();
    const current = {
      ...session,
      accessExpiresAt: start + 100,
      sessionExpiresAt: start + 100 + remaining,
    };
    const fixture = controllerFixture({ status: 'authenticated', session: current });
    const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
    vi.mocked(fixture.actions.restore)
      .mockResolvedValueOnce({ ok: true, data: current })
      .mockReturnValueOnce(pending.promise);
    const stop = fixture.controller.attach();
    try {
      await vi.advanceTimersByTimeAsync(100 + remaining - 1);
      expect(fixture.store.getState().snapshot.status).toBe('authenticated');
      expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fixture.store.getState().snapshot.status).toBe('restoring');
      expect(fixture.actions.restore).toHaveBeenCalledTimes(2);
      pending.resolve({ ok: true, data: null });
      await fixture.controller.restore(false);
      expect(fixture.store.getState().snapshot.status).toBe('anonymous');
    } finally {
      stop();
    }
  },
);

test.each([0, 1, 5_000])(
  'regression: a response whose session ended %i ms ago never publishes authenticated',
  async (elapsed) => {
    const end = Date.now() - elapsed;
    const fixture = controllerFixture();
    vi.mocked(fixture.actions.restore).mockResolvedValue({
      ok: true,
      data: { ...session, accessExpiresAt: end, sessionExpiresAt: end },
    });
    const states: string[] = [];
    const unsubscribe = fixture.store.subscribe(({ snapshot }) => states.push(snapshot.status));
    const stop = fixture.controller.attach();
    try {
      expect(await fixture.controller.restore()).toEqual({
        ok: false,
        error: { kind: 'invalid-response' },
      });
      expect(states).not.toContain('authenticated');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      unsubscribe();
    }
  },
);

test.each(['network', 'timeout', 'rate-limited', 'invalid-response'] as const)(
  'regression: silent renewal preserves the current view through a %s failure',
  async (kind) => {
    const start = Date.now();
    const current = { ...session, accessExpiresAt: start + 50, sessionExpiresAt: start + 10_000 };
    const renewed = { ...current, accessExpiresAt: start + 8_000 };
    const { channel } = authChannelFixture();
    const fixture = controllerFixture({ status: 'authenticated', session: current });
    vi.mocked(fixture.actions.restore)
      .mockResolvedValueOnce({ ok: false, error: { kind } })
      .mockResolvedValueOnce({ ok: true, data: renewed });
    const stop = fixture.controller.attach();
    try {
      await vi.advanceTimersByTimeAsync(50);
      expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
      expect(fixture.store.getState().snapshot).toEqual({
        status: 'authenticated',
        session: current,
      });
      await vi.advanceTimersByTimeAsync(1_999);
      expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fixture.actions.restore).toHaveBeenCalledTimes(2);
      expect(fixture.store.getState().snapshot).toEqual({
        status: 'authenticated',
        session: renewed,
      });
      expect(channel.postMessage).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  },
);

test.each(['storage', 'channel'] as const)(
  'regression: a cross-tab identity change delivered by %s first starts one blocking check',
  async (first) => {
    const { changed } = authChannelFixture();
    const fixture = controllerFixture({ status: 'authenticated', session });
    const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
    vi.mocked(fixture.actions.restore).mockReturnValue(pending.promise);
    const stop = fixture.controller.attach();
    const key = authChangeStorageKey;
    const previous = localStorage.getItem(key);
    try {
      const marker = 'identity-change';
      localStorage.setItem(key, marker);
      const storage = () => window.dispatchEvent(new StorageEvent('storage', { key }));
      if (first === 'storage') {
        storage();
        changed(marker);
      } else {
        changed(marker);
        storage();
      }
      expect(fixture.store.getState().snapshot.status).toBe('restoring');
      expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
      pending.resolve({ ok: true, data: null });
      await fixture.controller.restore(false);
      expect(fixture.store.getState().snapshot.status).toBe('anonymous');
    } finally {
      stop();
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  },
);

test.each(['network', 'forbidden'] as const)(
  'regression: a %s logout failure rechecks a renewal it superseded',
  async (kind) => {
    const start = Date.now();
    const current = { ...session, accessExpiresAt: start + 100, sessionExpiresAt: start + 6_000 };
    const renewed = { ...current, accessExpiresAt: start + 3_000 };
    const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
    const fixture = controllerFixture({ status: 'authenticated', session: current });
    vi.mocked(fixture.actions.restore)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ok: true, data: renewed });
    vi.mocked(fixture.actions.logout).mockResolvedValue({ ok: false, error: { kind } });
    const stop = fixture.controller.attach();
    try {
      await vi.advanceTimersByTimeAsync(100);
      const renewal = fixture.controller.restore(false, true);
      expect(await fixture.controller.logout()).toEqual({ ok: false, error: { kind } });
      expect(fixture.actions.restore).toHaveBeenCalledTimes(2);
      expect(await fixture.controller.restore(false, true)).toEqual({ ok: true, data: renewed });
      pending.resolve({ ok: true, data: current });
      expect(await renewal).toEqual({ ok: false, error: { kind: 'aborted' } });
      expect(fixture.store.getState().snapshot).toEqual({
        status: 'authenticated',
        session: renewed,
      });
    } finally {
      stop();
    }
  },
);

test.each([
  {
    label: 'same identity',
    nextId: '42',
    from: 'https://gateway-a.test',
    to: 'https://gateway-a.test',
    changed: false,
  },
  {
    label: 'verified issuer added',
    nextId: '42',
    from: undefined,
    to: 'https://gateway-a.test',
    changed: false,
  },
  {
    label: 'different verified issuer',
    nextId: '42',
    from: 'https://gateway-a.test',
    to: 'https://gateway-b.test',
    changed: true,
  },
  {
    label: 'different user',
    nextId: '43',
    from: 'https://gateway-a.test',
    to: 'https://gateway-a.test',
    changed: true,
  },
  {
    label: 'revocation',
    nextId: null,
    from: 'https://gateway-a.test',
    to: undefined,
    changed: true,
  },
])(
  'identity boundary, revision and notification agree for $label',
  async ({ nextId, from, to, changed }) => {
    const { channel } = authChannelFixture();
    const previous = { ...session, user: { ...session.user, issuer: from } };
    const next = nextId ? { ...session, user: { ...session.user, id: nextId, issuer: to } } : null;
    const fixture = controllerFixture({ status: 'authenticated', session: previous });
    vi.mocked(fixture.actions.restore).mockResolvedValue({ ok: true, data: next });
    const stop = fixture.controller.attach();
    try {
      fixture.controller.rememberRegistration('original');
      await fixture.controller.restore(true, true);
      expect(fixture.store.getState()).toMatchObject({
        snapshot: next ? { status: 'authenticated', session: next } : { status: 'anonymous' },
        revision: changed ? 1 : 0,
        registeredUsername: changed ? '' : 'original',
      });
      expect(channel.postMessage).toHaveBeenCalledTimes(changed ? 1 : 0);
    } finally {
      stop();
    }
  },
);

test.each([100_000, 10_000_000])(
  'regression: a superseded response cannot move a newer clock forward by %i ms',
  async (jump) => {
    const { changed } = authChannelFixture();
    const start = Date.now();
    const initial = { ...session, accessExpiresAt: start + 1_000, sessionExpiresAt: start + 5_000 };
    const fixture = controllerFixture({ status: 'authenticated', session: initial });
    const pending = Promise.withResolvers<void>();
    vi.mocked(fixture.actions.restore)
      .mockImplementationOnce(async (observeClock) => {
        await pending.promise;
        observeClock?.({ serverTime: start + jump, receivedAt: performance.now() });
        return { ok: true, data: null };
      })
      .mockImplementationOnce((observeClock) => {
        observeClock?.({ serverTime: start, receivedAt: performance.now() });
        return Promise.resolve({ ok: true, data: initial });
      })
      .mockReturnValueOnce(new Promise(() => {}));
    const stop = fixture.controller.attach();
    try {
      const old = fixture.controller.restore(false, true);
      const previousMarker = localStorage.getItem(authChangeStorageKey);
      localStorage.setItem(authChangeStorageKey, `clock-test-${jump}`);
      try {
        changed();
        await fixture.controller.restore(false);
      } finally {
        if (previousMarker === null) localStorage.removeItem(authChangeStorageKey);
        else localStorage.setItem(authChangeStorageKey, previousMarker);
      }
      pending.resolve();
      expect(await old).toEqual({ ok: false, error: { kind: 'aborted' } });
      await vi.advanceTimersByTimeAsync(999);
      expect(fixture.actions.restore).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(fixture.actions.restore).toHaveBeenCalledTimes(3);
      expect(fixture.store.getState().snapshot.status).toBe('authenticated');
    } finally {
      stop();
    }
  },
);

test('regression: a channel notification still invalidates identity when storage could not record the change', async () => {
  const key = authChangeStorageKey;
  const previousMarker = localStorage.getItem(key);
  localStorage.setItem(key, 'previous-identity');
  const { changed } = authChannelFixture();
  const fixture = controllerFixture({ status: 'authenticated', session });
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  vi.mocked(fixture.actions.restore).mockReturnValue(pending.promise);
  const stop = fixture.controller.attach();
  try {
    changed(null);
    expect(fixture.store.getState().snapshot.status).toBe('restoring');
    expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
    pending.resolve({ ok: true, data: null });
    await fixture.controller.restore(false);
    expect(fixture.store.getState().snapshot.status).toBe('anonymous');
  } finally {
    stop();
    if (previousMarker === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previousMarker);
  }
});

test.each([1, 10, 500])(
  'regression: expiry unchanged after recalibration defers the next attempt beyond %i ms',
  async (correction) => {
    const start = Date.now();
    const accessExpiresAt = start + 1_000;
    const current = { ...session, accessExpiresAt, sessionExpiresAt: start + 20_000 };
    const fixture = controllerFixture({ status: 'authenticated', session: current });
    vi.mocked(fixture.actions.restore)
      .mockImplementationOnce((observeClock) => {
        observeClock?.({ serverTime: accessExpiresAt - correction, receivedAt: performance.now() });
        return Promise.resolve({ ok: true, data: current });
      })
      .mockReturnValueOnce(new Promise(() => {}));
    const stop = fixture.controller.attach();
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fixture.actions.restore).toHaveBeenCalledTimes(2);
      expect(fixture.store.getState().snapshot.status).toBe('authenticated');
    } finally {
      stop();
    }
  },
);

test.each([2_500, 4_000])(
  'regression: an overdue retry after a %i ms logout cannot leave a timer that blocks a new session',
  async (mutationDuration) => {
    const start = Date.now();
    const current = { ...session, accessExpiresAt: start + 100, sessionExpiresAt: start + 10_000 };
    const renewed = { ...current, accessExpiresAt: start + 9_000 };
    const replacement = {
      ...session,
      user: { ...session.user, id: '43' },
      accessExpiresAt: start + 20_000,
      sessionExpiresAt: start + 30_000,
    };
    const fixture = controllerFixture({ status: 'authenticated', session: current });
    const logoutResponse = Promise.withResolvers<AuthResult<null>>();
    vi.mocked(fixture.actions.logout).mockReturnValue(logoutResponse.promise);
    vi.mocked(fixture.actions.login).mockResolvedValue({ ok: true, data: replacement });
    vi.mocked(fixture.actions.restore)
      .mockResolvedValueOnce({ ok: false, error: { kind: 'network' } })
      .mockResolvedValueOnce({ ok: true, data: renewed })
      .mockReturnValue(new Promise(() => {}));
    const stop = fixture.controller.attach();
    try {
      await vi.advanceTimersByTimeAsync(100);
      const logout = fixture.controller.logout();
      await vi.advanceTimersByTimeAsync(mutationDuration);
      logoutResponse.resolve({ ok: false, error: { kind: 'network' } });
      await logout;
      await fixture.controller.restore(false, true);
      expect(fixture.actions.restore).toHaveBeenCalledTimes(2);
      await fixture.controller.login({ username: 'Bob', password: 'example' });
      await vi.advanceTimersByTimeAsync(10_000 - 100 - mutationDuration);
      expect(fixture.store.getState().snapshot).toEqual({
        status: 'authenticated',
        session: replacement,
      });
      expect(fixture.actions.restore).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  },
);

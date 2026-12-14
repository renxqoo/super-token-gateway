import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AuthResult, AuthSession } from '../../auth-contract';
import { controllerFixture, session } from './auth-controller-fixture';
import { authChannelFixture } from './auth-channel-fixture';

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', void 0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('authentication roots isolate users and never persist submitted passwords', async () => {
  const first = controllerFixture();
  const second = controllerFixture();
  const stopFirst = first.controller.attach();
  const stopSecond = second.controller.attach();
  const write = vi.spyOn(Storage.prototype, 'setItem');
  expect(await first.controller.login({ username: 'alice', password: 'secret-example' })).toEqual({
    ok: true,
    data: session,
  });
  expect(first.store.getState().snapshot.status).toBe('authenticated');
  expect(second.store.getState().snapshot.status).toBe('anonymous');
  expect(JSON.stringify(first.store.getState())).not.toContain('secret-example');
  expect(write.mock.calls.every(([, value]) => !value.includes('secret-example'))).toBe(true);
  stopFirst();
  stopSecond();
});

test('simultaneous restore callers reuse one action and receive the same result', async () => {
  const fixture = controllerFixture();
  const stop = fixture.controller.attach();
  let complete!: (value: AuthResult<AuthSession | null>) => void;
  vi.mocked(fixture.actions.restore).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const first = fixture.controller.restore();
  const second = fixture.controller.restore();
  expect(second).toBe(first);
  expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
  complete({ ok: true, data: session });
  expect(await first).toEqual({ ok: true, data: session });
  expect(fixture.store.getState().snapshot).toEqual({ status: 'authenticated', session });
  stop();
});

test('a late restore response cannot sign the user back in after confirmed logout', async () => {
  const fixture = controllerFixture({ status: 'authenticated', session });
  const stop = fixture.controller.attach();
  let complete!: (value: AuthResult<AuthSession | null>) => void;
  vi.mocked(fixture.actions.restore).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const restore = fixture.controller.restore();
  expect(await fixture.controller.logout()).toEqual({ ok: true, data: null });
  complete({ ok: true, data: session });
  expect(await restore).toEqual({ ok: false, error: { kind: 'aborted' } });
  expect(fixture.store.getState().snapshot).toEqual({ status: 'anonymous' });
  expect(fixture.store.getState().revision).toBe(1);
  stop();
});

test('failed logout retains the authenticated view and registration context', async () => {
  const fixture = controllerFixture({ status: 'authenticated', session });
  const stop = fixture.controller.attach();
  fixture.controller.rememberRegistration('alice');
  vi.mocked(fixture.actions.logout).mockResolvedValue({
    ok: false,
    error: { kind: 'network' },
  });
  expect((await fixture.controller.logout()).ok).toBe(false);
  expect(fixture.store.getState().snapshot).toEqual({ status: 'authenticated', session });
  expect(fixture.store.getState().registeredUsername).toBe('alice');
  stop();
});

test('failed restore is unavailable rather than anonymous and can recover on retry', async () => {
  const fixture = controllerFixture({ status: 'authenticated', session });
  const stop = fixture.controller.attach();
  vi.mocked(fixture.actions.restore).mockResolvedValueOnce({
    ok: false,
    error: { kind: 'rate-limited', retryAfterSeconds: 60 },
  });
  await fixture.controller.restore();
  expect(fixture.store.getState().snapshot).toEqual({
    status: 'unavailable',
    error: { kind: 'rate-limited', retryAfterSeconds: 60 },
  });
  await fixture.controller.restore();
  expect(fixture.store.getState().snapshot).toEqual({ status: 'authenticated', session });
  stop();
});

test('only a confirmed anonymous restore removes the local user', async () => {
  const fixture = controllerFixture({ status: 'authenticated', session });
  const stop = fixture.controller.attach();
  vi.mocked(fixture.actions.restore).mockResolvedValue({ ok: true, data: null });
  await fixture.controller.restore();
  expect(fixture.store.getState().snapshot.status).toBe('anonymous');
  expect(fixture.store.getState().revision).toBe(1);
  stop();
});

test('disposed controllers ignore in-flight responses and cannot invoke later actions', async () => {
  const fixture = controllerFixture();
  const stop = fixture.controller.attach();
  let complete!: (value: AuthResult<AuthSession>) => void;
  vi.mocked(fixture.actions.login).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const login = fixture.controller.login({ username: 'alice', password: 'secret-example' });
  stop();
  complete({ ok: true, data: session });
  expect((await login).ok).toBe(false);
  expect(fixture.store.getState().snapshot.status).toBe('anonymous');
  expect((await fixture.controller.restore()).ok).toBe(false);
  expect((await fixture.controller.logout()).ok).toBe(false);
  expect((await fixture.controller.login({ username: 'alice', password: 'x' })).ok).toBe(false);
  expect(fixture.actions.logout).not.toHaveBeenCalled();
});

test('session timers stop while hidden and cleanup removes all subscriptions', async () => {
  vi.useFakeTimers();
  const fixture = controllerFixture({
    status: 'authenticated',
    session: { ...session, accessExpiresAt: Date.now() + 31000 },
  });
  const stop = fixture.controller.attach();
  expect(vi.getTimerCount()).toBe(1);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  expect(vi.getTimerCount()).toBe(0);
  stop();
  fixture.store.setState({ snapshot: { status: 'authenticated', session } });
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(60000);
  expect(fixture.actions.restore).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test('the active Core session is rechecked at expiry without polling before it', async () => {
  vi.useFakeTimers();
  const fixture = controllerFixture({
    status: 'authenticated',
    session: { ...session, accessExpiresAt: Date.now() + 31000 },
  });
  const stop = fixture.controller.attach();
  await vi.advanceTimersByTimeAsync(30000);
  expect(fixture.actions.restore).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
  expect(fixture.store.getState().snapshot).toEqual({ status: 'authenticated', session });
  expect(vi.getTimerCount()).toBe(1);
  stop();
  expect(vi.getTimerCount()).toBe(0);
});

test('cross-tab messages reread server state without rebroadcasting credentials', async () => {
  const post = vi.fn();
  const close = vi.fn();
  const channel = Object.assign(new EventTarget(), { postMessage: post, close });
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function createChannel() {
      return channel;
    }),
  );
  const fixture = controllerFixture();
  const stop = fixture.controller.attach();
  channel.dispatchEvent(
    new MessageEvent('message', { data: { type: 'changed', token: 'ignored' } }),
  );
  await fixture.controller.restore(false);
  expect(fixture.store.getState().snapshot.status).toBe('authenticated');
  expect(post).not.toHaveBeenCalled();
  await fixture.controller.logout();
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: 'changed', marker: expect.any(String) });
  expect(JSON.stringify(post.mock.calls)).not.toContain('accessToken');
  stop();
  expect(close).toHaveBeenCalledOnce();
});

test('StrictMode detach and reattach cannot let the first restore overwrite the second', async () => {
  const fixture = controllerFixture({ status: 'restoring' });
  let complete!: (value: AuthResult<AuthSession | null>) => void;
  vi.mocked(fixture.actions.restore).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const firstStop = fixture.controller.attach();
  firstStop();
  const stop = fixture.controller.attach();
  await fixture.controller.restore();
  complete({ ok: true, data: null });
  await Promise.resolve();
  expect(fixture.store.getState().snapshot).toEqual({ status: 'authenticated', session });
  stop();
});

test('cross-tab logout invalidates an in-flight restore instead of restoring its stale user', async () => {
  const { changed, channel } = authChannelFixture();
  const fixture = controllerFixture({ status: 'authenticated', session });
  const stale = Promise.withResolvers<AuthResult<AuthSession | null>>();
  vi.mocked(fixture.actions.restore)
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValue({ ok: true, data: null });
  const stop = fixture.controller.attach();
  const first = fixture.controller.restore();
  changed();
  await fixture.controller.restore(false);
  stale.resolve({ ok: true, data: session });
  expect(await first).toEqual({ ok: false, error: { kind: 'aborted' } });
  expect(fixture.actions.restore).toHaveBeenCalledTimes(2);
  expect(fixture.store.getState().snapshot).toEqual({ status: 'anonymous' });
  expect(channel.postMessage).not.toHaveBeenCalled();
  stop();
});

test('cross-tab changes during login preserve its result and trigger one server reread afterwards', async () => {
  const { changed } = authChannelFixture();
  const fixture = controllerFixture();
  const pending = Promise.withResolvers<AuthResult<AuthSession>>();
  vi.mocked(fixture.actions.login).mockReturnValue(pending.promise);
  const stop = fixture.controller.attach();
  const login = fixture.controller.login({ username: 'alice', password: 'secret-example' });
  changed();
  changed();
  expect(fixture.actions.restore).not.toHaveBeenCalled();
  pending.resolve({ ok: true, data: session });
  expect(await login).toEqual({ ok: true, data: session });
  await fixture.controller.restore(false);
  expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
  expect(fixture.store.getState().snapshot).toEqual({ status: 'authenticated', session });
  stop();
});

test('cross-tab changes during confirmed logout cannot restore the old local identity', async () => {
  const { changed } = authChannelFixture();
  const fixture = controllerFixture({ status: 'authenticated', session });
  const pending = Promise.withResolvers<AuthResult<null>>();
  vi.mocked(fixture.actions.logout).mockReturnValue(pending.promise);
  vi.mocked(fixture.actions.restore).mockResolvedValue({ ok: true, data: null });
  const stop = fixture.controller.attach();
  const logout = fixture.controller.logout();
  changed();
  expect(fixture.actions.restore).not.toHaveBeenCalled();
  pending.resolve({ ok: true, data: null });
  expect(await logout).toEqual({ ok: true, data: null });
  await fixture.controller.restore(false);
  expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
  expect(fixture.store.getState().snapshot).toEqual({ status: 'anonymous' });
  stop();
});

test('a previous attachment cleanup cannot detach the replacement lifecycle or duplicate its timer', async () => {
  vi.useFakeTimers();
  const fixture = controllerFixture({ status: 'authenticated', session });
  const firstStop = fixture.controller.attach();
  const stop = fixture.controller.attach();
  expect(vi.getTimerCount()).toBe(1);
  firstStop();
  expect(await fixture.controller.login({ username: 'alice', password: 'secret-example' })).toEqual(
    { ok: true, data: session },
  );
  expect(vi.getTimerCount()).toBe(1);
  stop();
  expect(vi.getTimerCount()).toBe(0);
});

test('an old in-flight mutation does not suppress synchronization after reattachment', async () => {
  const { changed } = authChannelFixture();
  const fixture = controllerFixture();
  const pending = Promise.withResolvers<AuthResult<AuthSession>>();
  vi.mocked(fixture.actions.login).mockReturnValue(pending.promise);
  const firstStop = fixture.controller.attach();
  const login = fixture.controller.login({ username: 'alice', password: 'secret-example' });
  firstStop();
  const stop = fixture.controller.attach();
  changed();
  await fixture.controller.restore(false);
  expect(fixture.actions.restore).toHaveBeenCalledTimes(1);
  pending.resolve({ ok: true, data: session });
  expect(await login).toEqual({ ok: false, error: { kind: 'aborted' } });
  stop();
});

test('returning to visibility invalidates the stale restore that began while visible', async () => {
  const fixture = controllerFixture({ status: 'authenticated', session });
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  vi.mocked(fixture.actions.restore)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue({ ok: true, data: null });
  const stop = fixture.controller.attach();
  const stale = fixture.controller.restore();
  document.dispatchEvent(new Event('visibilitychange'));
  await fixture.controller.restore(false);
  pending.resolve({ ok: true, data: session });
  expect(await stale).toEqual({ ok: false, error: { kind: 'aborted' } });
  expect(fixture.store.getState().snapshot).toEqual({ status: 'anonymous' });
  stop();
});

test('the same user ID from two verified issuers creates an identity boundary', async () => {
  const previous = {
    ...session,
    user: { ...session.user, issuer: '018ff0de-cfea-40f0-9000-000000000001' },
  };
  const next = {
    ...session,
    user: { ...session.user, issuer: '018ff0de-cfea-40f0-9000-000000000002' },
  };
  const fixture = controllerFixture({ status: 'authenticated', session: previous });
  vi.mocked(fixture.actions.restore).mockResolvedValue({ ok: true, data: next });
  const stop = fixture.controller.attach();
  fixture.controller.rememberRegistration('previous-scope');
  await fixture.controller.restore();
  expect(fixture.store.getState()).toMatchObject({
    snapshot: { status: 'authenticated', session: next },
    revision: 1,
    registeredUsername: '',
  });
  stop();
});

test('adding a verified issuer to an existing identity preserves its UI revision', async () => {
  const next = {
    ...session,
    user: { ...session.user, issuer: '018ff0de-cfea-40f0-9000-000000000001' },
  };
  const fixture = controllerFixture({ status: 'authenticated', session });
  vi.mocked(fixture.actions.restore).mockResolvedValue({ ok: true, data: next });
  const stop = fixture.controller.attach();
  await fixture.controller.restore();
  expect(fixture.store.getState()).toMatchObject({
    snapshot: { status: 'authenticated', session: next },
    revision: 0,
  });
  stop();
});

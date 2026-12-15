import { afterEach, expect, test, vi } from 'vitest';
import { requestAuthLock } from '../request-auth-lock';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('unsupported browsers do not run uncoordinated credential mutations', async () => {
  vi.stubGlobal('navigator', {});
  const task = vi.fn();
  expect(await requestAuthLock(task, new AbortController().signal)).toEqual({
    ok: false,
    error: { kind: 'unsupported' },
  });
  expect(task).not.toHaveBeenCalled();
});

test('queued credentials use one stable browser-wide lock and return the action result', async () => {
  const request = vi.fn((_name, _options, callback) => Promise.resolve(callback()));
  vi.stubGlobal('navigator', { locks: { request } });
  const result = { ok: true, data: 'safe-user-view' } as const;
  expect(
    await requestAuthLock(() => Promise.resolve(result), new AbortController().signal),
  ).toEqual(result);
  expect(request.mock.calls[0]?.[0]).toBe('oneaster-auth');
});

test('aborted queues and disconnected action requests return safe failures', async () => {
  const controller = new AbortController();
  controller.abort();
  expect(await requestAuthLock(vi.fn(), controller.signal)).toEqual({
    ok: false,
    error: { kind: 'aborted' },
  });
  vi.stubGlobal('navigator', {
    locks: { request: vi.fn().mockRejectedValue(new Error('private transport details')) },
  });
  expect(await requestAuthLock(vi.fn(), new AbortController().signal)).toEqual({
    ok: false,
    error: { kind: 'network' },
  });
});

test('aborting a waiting lock cancels its queue and removes its timer and listener', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<never>();
  const request = vi.fn((_name: string, options: { signal: AbortSignal }) => {
    options.signal.addEventListener(
      'abort',
      () => pending.reject(new DOMException('Cancelled', 'AbortError')),
      { once: true },
    );
    return pending.promise;
  });
  vi.stubGlobal('navigator', { locks: { request } });
  const controller = new AbortController();
  const remove = vi.spyOn(controller.signal, 'removeEventListener');
  const task = vi.fn();
  const waiting = requestAuthLock(task, controller.signal);
  expect(vi.getTimerCount()).toBe(1);
  controller.abort();
  expect(await waiting).toEqual({ ok: false, error: { kind: 'aborted' } });
  expect(task).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
});

test('a lock still queued at fifteen seconds fails without invoking its credential action', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<never>();
  const request = vi.fn((_name: string, options: { signal: AbortSignal }) => {
    options.signal.addEventListener(
      'abort',
      () => pending.reject(new DOMException('Cancelled', 'AbortError')),
      { once: true },
    );
    return pending.promise;
  });
  vi.stubGlobal('navigator', { locks: { request } });
  const task = vi.fn();
  const waiting = requestAuthLock(task, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(14999);
  expect(request.mock.calls[0]?.[1].signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await waiting).toEqual({ ok: false, error: { kind: 'network' } });
  expect(task).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test('an acquired lock cannot return a late credential result after disposal', async () => {
  const pending = Promise.withResolvers<{ ok: true; data: string }>();
  const request = vi.fn((_name: string, _options: unknown, callback: () => Promise<unknown>) =>
    callback(),
  );
  vi.stubGlobal('navigator', { locks: { request } });
  const controller = new AbortController();
  const task = vi.fn(() => pending.promise);
  const action = requestAuthLock(task, controller.signal);
  controller.abort();
  pending.resolve({ ok: true, data: 'safe-user-view' });
  expect(await action).toEqual({ ok: false, error: { kind: 'aborted' } });
  expect(task).toHaveBeenCalledOnce();
});

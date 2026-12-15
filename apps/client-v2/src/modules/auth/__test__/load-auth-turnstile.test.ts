import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { loadAuthTurnstile } from '../load-auth-turnstile';
import type { AuthTurnstileApi } from '../load-auth-turnstile';

beforeEach(() => {
  const append = document.head.append.bind(document.head);
  vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
    for (const node of nodes) if (node instanceof HTMLScriptElement) node.type = 'text/plain';
    append(...nodes);
  });
});

afterEach(() => {
  delete window.turnstile;
  document.querySelectorAll('script[data-auth-turnstile]').forEach((script) => script.remove());
  vi.useRealTimers();
});

function dispatchLoad() {
  const script = document.querySelector('script[data-auth-turnstile]');
  if (!script) throw new Error('Missing verification script');
  script.dispatchEvent(new Event('load'));
}

test('an aborted mount never downloads a script', async () => {
  await expect(loadAuthTurnstile(AbortSignal.abort())).rejects.toThrow('aborted');
  expect(document.querySelector('script[data-auth-turnstile]')).toBeNull();
});

test('multiple mounts share one script while each subscriber is independently cancelled', async () => {
  const first = new AbortController();
  const second = new AbortController();
  const initial = loadAuthTurnstile(first.signal);
  const cancelled = expect(initial).rejects.toThrow('aborted');
  const pending = loadAuthTurnstile(second.signal);
  expect(document.querySelectorAll('script[data-auth-turnstile]')).toHaveLength(1);
  first.abort();
  await cancelled;
  const api: AuthTurnstileApi = { render: vi.fn(), remove: vi.fn() };
  window.turnstile = api;
  dispatchLoad();
  expect(await pending).toBe(api);
  expect(await loadAuthTurnstile(second.signal)).toBe(api);
});

test('a downloaded script without its API is removed so a later mount can retry', async () => {
  const pending = loadAuthTurnstile(new AbortController().signal);
  const failed = expect(pending).rejects.toThrow('turnstile-unavailable');
  dispatchLoad();
  await failed;
  expect(document.querySelector('script[data-auth-turnstile]')).toBeNull();
});

test('returning after a cancelled script fails immediately retries instead of waiting fifteen seconds', async () => {
  const first = new AbortController();
  const initial = loadAuthTurnstile(first.signal);
  const cancelled = expect(initial).rejects.toThrow('aborted');
  const script = document.querySelector('script[data-auth-turnstile]');
  if (!script) throw new Error('Missing initial script');
  first.abort();
  await cancelled;
  script.dispatchEvent(new Event('error'));
  const next = new AbortController();
  const retry = loadAuthTurnstile(next.signal);
  const stopped = expect(retry).rejects.toThrow('aborted');
  try {
    expect(document.querySelector('script[data-auth-turnstile]')).not.toBe(script);
  } finally {
    next.abort();
    await stopped;
  }
});

test('script timeout and unmount abort both clear their listeners and timers', async () => {
  vi.useFakeTimers();
  const pending = loadAuthTurnstile(new AbortController().signal);
  const failed = expect(pending).rejects.toThrow('turnstile-unavailable');
  await vi.advanceTimersByTimeAsync(15000);
  await failed;
  expect(document.querySelector('script[data-auth-turnstile]')).toBeNull();
  const controller = new AbortController();
  const loading = loadAuthTurnstile(controller.signal);
  const cancelled = expect(loading).rejects.toThrow('aborted');
  controller.abort();
  await cancelled;
  expect(vi.getTimerCount()).toBe(0);
});

test('regression: concurrent verification mounts allocate one shared load deadline', async () => {
  vi.useFakeTimers();
  const controllers = Array.from({ length: 3 }, () => new AbortController());
  const pending = controllers.map((controller) => loadAuthTurnstile(controller.signal));
  const settled = Promise.allSettled(pending);
  try {
    expect(vi.getTimerCount()).toBe(1);
    controllers[0].abort();
    expect(document.querySelector('script[data-auth-turnstile]')).not.toBeNull();
    const api: AuthTurnstileApi = { render: vi.fn(), remove: vi.fn() };
    window.turnstile = api;
    dispatchLoad();
    expect(await settled).toEqual([
      { status: 'rejected', reason: new Error('aborted') },
      { status: 'fulfilled', value: api },
      { status: 'fulfilled', value: api },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    controllers.forEach((controller) => controller.abort());
    await settled;
  }
});

test('regression: late verification mounts settle at the original script deadline without a leftover timer', async () => {
  vi.useFakeTimers();
  const first = new AbortController();
  const second = new AbortController();
  const failures: unknown[] = [];
  const initial = loadAuthTurnstile(first.signal).catch((error: unknown) => failures.push(error));
  await vi.advanceTimersByTimeAsync(10000);
  const pending = loadAuthTurnstile(second.signal).catch((error: unknown) => failures.push(error));
  try {
    await vi.advanceTimersByTimeAsync(5000);
    expect([...failures]).toEqual([
      new Error('turnstile-unavailable'),
      new Error('turnstile-unavailable'),
    ]);
    expect(vi.getTimerCount()).toBe(0);
    expect(document.querySelector('script[data-auth-turnstile]')).toBeNull();
  } finally {
    first.abort();
    second.abort();
    await Promise.all([initial, pending]);
  }
});

test('a marked script already in the document can be observed without inserting another script', async () => {
  vi.useFakeTimers();
  const script = document.createElement('script');
  script.dataset.authTurnstile = '';
  document.head.append(script);
  const controller = new AbortController();
  const pending = loadAuthTurnstile(controller.signal);
  const settled = Promise.allSettled([pending]);
  try {
    expect(document.querySelectorAll('script[data-auth-turnstile]')).toHaveLength(1);
    const api: AuthTurnstileApi = { render: vi.fn(), remove: vi.fn() };
    window.turnstile = api;
    dispatchLoad();
    expect(await pending).toBe(api);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    controller.abort();
    await settled;
  }
});

test('script insertion failure releases the shared loading task immediately', async () => {
  vi.useFakeTimers();
  vi.spyOn(document.head, 'append').mockImplementation(() => {
    throw new Error('Script insertion blocked');
  });
  await expect(loadAuthTurnstile(new AbortController().signal)).rejects.toThrow(
    'turnstile-unavailable',
  );
  expect(vi.getTimerCount()).toBe(0);
  expect(document.querySelector('script[data-auth-turnstile]')).toBeNull();
});

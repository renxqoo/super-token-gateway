import { expect, it, vi } from 'vitest';
import { createAuthRequest } from '../create-auth-request.server';

it('caller cancellation of site status stops its upstream fetch without waiting for the timeout', async () => {
  vi.useFakeTimers();
  try {
    const caller = new AbortController();
    const fetcher = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );
    const result = createAuthRequest(
      { upstreamUrl: 'http://127.0.0.1:9811', timeoutMs: 50, clientIp: '203.0.113.7' },
      fetcher,
      Date.now,
    )({ endpoint: 'status', signal: caller.signal });
    const upstream = fetcher.mock.calls[0][1]?.signal;
    caller.abort();
    expect(upstream?.aborted).toBe(true);
    expect(await result).toEqual({ ok: false, error: { kind: 'aborted' } });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('completed site status removes caller cancellation listeners and its timeout', async () => {
  vi.useFakeTimers();
  try {
    const caller = new AbortController();
    const remove = vi.spyOn(caller.signal, 'removeEventListener');
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ success: true, data: {} }));
    const result = await createAuthRequest(
      { upstreamUrl: 'http://127.0.0.1:9811', timeoutMs: 50, clientIp: '203.0.113.7' },
      fetcher,
      Date.now,
    )({ endpoint: 'status', signal: caller.signal });
    expect(result.ok).toBe(true);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
    caller.abort();
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('already cancelled site status cannot begin an upstream read or start a timeout', async () => {
  vi.useFakeTimers();
  try {
    const caller = new AbortController();
    caller.abort();
    const fetcher = vi.fn<typeof fetch>();
    const result = await createAuthRequest(
      { upstreamUrl: 'http://127.0.0.1:9811', timeoutMs: 50, clientIp: '203.0.113.7' },
      fetcher,
      Date.now,
    )({ endpoint: 'status', signal: caller.signal });
    expect(result).toEqual({ ok: false, error: { kind: 'aborted' } });
    expect(fetcher).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

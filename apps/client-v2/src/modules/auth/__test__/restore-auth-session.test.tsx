import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AuthProvider } from '../provider';
import { restoreAuthSession } from '../restore-auth-session';
import { useAuth } from '../session';
import type { AuthSession } from '../auth-contract';

vi.mock('../store/request-auth-lock', () => ({
  requestAuthLock: (task: () => Promise<unknown>) => task(),
}));

beforeEach(() => {
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function mockChannel() {
      return { close: vi.fn(), addEventListener: vi.fn(), postMessage: vi.fn() };
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const validSession: AuthSession = {
  user: { id: '42', issuer: 'https://gateway.example', username: 'alice', displayName: 'Alice' },
  accessExpiresAt: 1_760_000_900_000,
  sessionExpiresAt: 1_760_086_400_000,
};

test('restoreAuthSession posts to /api/auth/restore, parses session payloads and samples server time', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_760_000_060_000);
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(JSON.stringify({ ok: true, data: validSession }), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'x-oneaster-server-time': '1760000000000',
      },
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const observeClock = vi.fn();
  const result = await restoreAuthSession(observeClock);
  expect(result).toEqual({ ok: true, data: validSession });
  expect(observeClock).toHaveBeenCalledExactlyOnceWith({
    serverTime: 1_760_000_000_000,
    receivedAt: performance.now(),
  });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    '/api/auth/restore',
    expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
    }),
  );
});

test('restoreAuthSession handles anonymous, safe error envelopes, network failures and malformed responses', async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(
        { ok: true, data: null },
        {
          headers: { 'x-oneaster-server-time': '1760000000000' },
        },
      ),
    )
    .mockResolvedValueOnce(
      Response.json(
        { ok: false, error: { kind: 'rate-limited', retryAfterSeconds: 15 } },
        { status: 429 },
      ),
    )
    .mockResolvedValueOnce(new Response('<html>503</html>', { status: 503 }))
    .mockResolvedValueOnce(new Response('not-json', { status: 400 }))
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, data: { user: { id: 42 } } }), { status: 200 }),
    )
    .mockResolvedValueOnce(
      Response.json({ ok: false, error: { kind: 'unknown' } }, { status: 500 }),
    )
    .mockResolvedValueOnce(new Response(JSON.stringify('invalid'), { status: 200 }))
    .mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', fetchMock);

  expect(await restoreAuthSession()).toEqual({ ok: true, data: null });
  expect(await restoreAuthSession()).toEqual({
    ok: false,
    error: { kind: 'rate-limited', retryAfterSeconds: 15 },
  });
  expect(await restoreAuthSession()).toEqual({ ok: false, error: { kind: 'network' } });
  expect(await restoreAuthSession()).toEqual({ ok: false, error: { kind: 'invalid-response' } });
  expect(await restoreAuthSession()).toEqual({ ok: false, error: { kind: 'invalid-response' } });
  expect(await restoreAuthSession()).toEqual({ ok: false, error: { kind: 'invalid-response' } });
  expect(await restoreAuthSession()).toEqual({ ok: false, error: { kind: 'invalid-response' } });
  expect(await restoreAuthSession()).toEqual({ ok: false, error: { kind: 'network' } });
});

test.each([
  { skew: 1_200_000, clockChange: 0 },
  { skew: -1_200_000, clockChange: 86_400_000 },
  { skew: 0, clockChange: -86_400_000 },
])(
  'regression: access renewal ignores wall-clock skew $skew and changes $clockChange after calibration',
  async ({ skew, clockChange }) => {
    vi.useFakeTimers();
    const serverNow = 1_760_000_000_000;
    const clientNow = serverNow + skew;
    vi.setSystemTime(clientNow);
    const initialSession: AuthSession = {
      user: validSession.user,
      accessExpiresAt: serverNow + 30_000,
      sessionExpiresAt: serverNow + 600_000,
    };
    const renewedSession: AuthSession = {
      user: validSession.user,
      accessExpiresAt: serverNow + 60_000,
      sessionExpiresAt: serverNow + 600_000,
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, data: initialSession }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-oneaster-server-time': String(serverNow),
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, data: renewedSession }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-oneaster-server-time': String(serverNow + 30_000),
          },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const wrapper = ({ children }: { children: ReactNode }) => (
      <AuthProvider
        initialSnapshot={{ status: 'restoring' }}
        actions={{
          login: () => Promise.resolve({ ok: true, data: initialSession }),
          logout: () => Promise.resolve({ ok: true, data: null }),
        }}
      >
        {children}
      </AuthProvider>
    );

    const view = renderHook(useAuth, { wrapper });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.result.current.status).toBe('authenticated');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(clientNow + clockChange);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_999);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(view.result.current.status).toBe('authenticated');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(view.result.current.status).toBe('authenticated');
    view.unmount();
  },
);

test.each([200, 2_000, 4_000])(
  'regression: %i ms of server processing is excluded from the auth clock correction',
  async (processingTime) => {
    vi.useFakeTimers();
    const started = 1_760_000_000_000;
    vi.setSystemTime(started);
    const pending = Promise.withResolvers<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => pending.promise),
    );
    const observeClock = vi.fn();
    const restoration = restoreAuthSession(observeClock);
    await vi.advanceTimersByTimeAsync(processingTime);
    pending.resolve(
      Response.json(
        { ok: true, data: validSession },
        {
          headers: { 'x-oneaster-server-time': String(started + processingTime) },
        },
      ),
    );
    expect(await restoration).toEqual({ ok: true, data: validSession });
    expect(observeClock).toHaveBeenCalledExactlyOnceWith({
      serverTime: started + processingTime,
      receivedAt: processingTime,
    });
  },
);

test.each([400, 503])(
  'regression: HTTP %i cannot carry an authoritative anonymous result or clock sample',
  async (status) => {
    const fetcher = vi.fn().mockResolvedValue(
      Response.json(
        { ok: true, data: null },
        {
          status,
          headers: { 'x-oneaster-server-time': String(1_760_000_000_000) },
        },
      ),
    );
    vi.stubGlobal('fetch', fetcher);
    const observeClock = vi.fn();
    expect(await restoreAuthSession(observeClock)).toEqual({
      ok: false,
      error: { kind: 'invalid-response' },
    });
    expect(observeClock).not.toHaveBeenCalled();
  },
);

test.each(['headers', 'body'] as const)(
  'regression: a stalled restore releases the authentication operation while waiting for %s',
  async (phase) => {
    vi.useFakeTimers();
    const stream = new TransformStream();
    const writer = stream.writable.getWriter();
    const response = new Response(stream.readable, {
      headers: { 'content-type': 'application/json' },
    });
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      expect(input).toBe('/api/auth/restore');
      expect(init?.signal?.aborted).toBe(false);
      if (phase === 'headers') return new Promise(() => {});
      return response;
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = restoreAuthSession();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ ok: false, error: { kind: 'timeout' } });
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await writer.close();
    expect(vi.getTimerCount()).toBe(0);
  },
);

import { beforeEach, describe, expect, it, test, vi } from 'vitest';
import { RequestCookies } from 'next/dist/compiled/@edge-runtime/cookies';
import {
  runNextAuthAction,
  runNextAuthenticatedRequest,
  readNextAuthSnapshot,
  readNextAuthStatus,
} from '../../server';

const mocks = vi.hoisted(() => ({
  jar: { getAll: vi.fn(), set: vi.fn() },
  cookies: vi.fn(),
  headers: vi.fn(),
  configuration: vi.fn(),
  factory: vi.fn(),
  snapshot: vi.fn(),
  status: vi.fn(),
  authenticate: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: mocks.cookies, headers: mocks.headers }));
vi.mock('../read-auth-config.server', () => ({ readAuthConfig: mocks.configuration }));
vi.mock('../create-auth-service.server', () => ({ createAuthService: mocks.factory }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cookies.mockResolvedValue(mocks.jar);
  mocks.jar.getAll.mockReturnValue([]);
  mocks.headers.mockResolvedValue(new Headers({ origin: 'https://oneaster.test' }));
  mocks.configuration.mockReturnValue({ ok: true, data: { appOrigin: 'https://oneaster.test' } });
  mocks.factory.mockReturnValue({
    getSnapshot: mocks.snapshot,
    getStatus: mocks.status,
    authenticate: mocks.authenticate,
  });
  mocks.snapshot.mockResolvedValue({ status: 'anonymous' });
  mocks.status.mockResolvedValue({ ok: true, data: { registerEnabled: true } });
  mocks.authenticate.mockResolvedValue({
    ok: true,
    data: {
      accessToken: 'private-token',
      user: { id: '9007199254740993', username: 'aster', displayName: 'aster' },
      upstreamUrl: 'http://127.0.0.1:8081',
      timeoutMs: 3000,
    },
  });
});

describe('Next authentication adapters', () => {
  it('rejects untrusted origins even when authentication service initialization would fail', async () => {
    mocks.headers.mockResolvedValue(new Headers({ origin: 'https://attacker.test' }));
    mocks.factory.mockImplementation(() => {
      throw new Error('secret initialization detail');
    });
    expect(await runNextAuthAction(vi.fn())).toEqual({
      ok: false,
      error: { kind: 'forbidden' },
    });
  });

  it('does not expose authentication service initialization exceptions to Action callers', async () => {
    mocks.factory.mockImplementation(() => {
      throw new Error('secret initialization detail');
    });
    expect(await runNextAuthAction(vi.fn())).toEqual({
      ok: false,
      error: { kind: 'network' },
    });
  });

  it.each(['action', 'snapshot', 'status'] as const)(
    'provides request headers to the service at the %s boundary',
    async (entry) => {
      const requestHeaders = new Headers({
        origin: 'https://oneaster.test',
        'x-oneaster-client-ip': '203.0.113.7',
        'x-forwarded-for': '198.51.100.99',
      });
      mocks.headers.mockResolvedValue(requestHeaders);
      if (entry === 'action')
        await runNextAuthAction(() => Promise.resolve({ ok: true, data: null }));
      else if (entry === 'snapshot') await readNextAuthSnapshot();
      else await readNextAuthStatus();
      expect(mocks.factory).toHaveBeenCalledWith(mocks.configuration.mock.results[0].value, {
        requestHeaders,
      });
    },
  );
  it('passes the request cookie jar and service only after same-origin validation', async () => {
    const operation = vi.fn((context) =>
      Promise.resolve({ ok: true as const, data: context.jar.getAll('oneaster-session') }),
    );
    expect(await runNextAuthAction(operation)).toEqual({ ok: true, data: [] });
    expect(operation).toHaveBeenCalledOnce();
  });

  it.each([null, 'https://attacker.test', 'null'])(
    'rejects untrusted origin %s without mutation',
    async (origin) => {
      mocks.headers.mockResolvedValue(new Headers(origin ? { origin } : {}));
      const operation = vi.fn();
      expect(await runNextAuthAction(operation)).toEqual({
        ok: false,
        error: { kind: 'forbidden' },
      });
      expect(operation).not.toHaveBeenCalled();
    },
  );

  it('keeps invalid configuration diagnostics in server logs and out of Action results', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.configuration.mockReturnValue({
      ok: false,
      error: { kind: 'configuration' },
      cookieName: '__Host-oneaster-session',
      invalidFields: ['ONEASTER_SESSION_KEYS'],
    });
    const operation = vi.fn();
    expect(await runNextAuthAction(operation)).toEqual({
      ok: false,
      error: { kind: 'configuration' },
    });
    expect(log).toHaveBeenCalledExactlyOnceWith('Invalid OneAster authentication configuration', {
      fields: ['ONEASTER_SESSION_KEYS'],
    });
    expect(operation).not.toHaveBeenCalled();
  });

  it('does not disclose unexpected internal exception messages', async () => {
    expect(
      await runNextAuthAction(() => Promise.reject(new Error('secret internal detail'))),
    ).toEqual({
      ok: false,
      error: { kind: 'network' },
    });
  });

  it('preserves Next request-context control flow', async () => {
    const sentinel = new Error('request context required');
    mocks.cookies.mockRejectedValue(sentinel);
    await expect(runNextAuthAction(vi.fn())).rejects.toBe(sentinel);
    await expect(readNextAuthSnapshot()).rejects.toBe(sentinel);
    mocks.headers.mockRejectedValue(sentinel);
    await expect(readNextAuthStatus()).rejects.toBe(sentinel);
  });

  it('reads the safe server snapshot with the current request jar', async () => {
    expect(await readNextAuthSnapshot()).toEqual({ status: 'anonymous' });
    const [[jar]] = mocks.snapshot.mock.calls;
    expect(jar.getAll('oneaster-session')).toEqual([]);
    expect(mocks.jar.getAll).toHaveBeenCalledWith('oneaster-session');
  });

  it('maps unexpected snapshot and status errors without leaking their messages', async () => {
    mocks.snapshot.mockRejectedValue(new Error('secret token'));
    mocks.status.mockRejectedValue(new Error('upstream host'));
    expect(await readNextAuthSnapshot()).toEqual({
      status: 'unavailable',
      error: { kind: 'network' },
    });
    expect(await readNextAuthStatus()).toEqual({
      result: { ok: false, error: { kind: 'network' } },
      dataUpdatedAt: expect.any(Number),
    });
  });

  it('detects duplicate raw cookies in both the Action and server snapshot adapters', async () => {
    mocks.headers.mockResolvedValue(
      new Headers({
        origin: 'https://oneaster.test',
        cookie: 'oneaster-session=first; oneaster-session=second',
      }),
    );
    const result = await runNextAuthAction((context) =>
      Promise.resolve({
        ok: true as const,
        data: context.jar.getAll('oneaster-session').length,
      }),
    );
    expect(result).toEqual({ ok: true, data: 2 });
    await readNextAuthSnapshot();
    const [[jar]] = mocks.snapshot.mock.calls;
    expect(jar.getAll('oneaster-session')).toHaveLength(2);
  });

  it('rejects raw duplicate authentication cookies hidden by the Next request map', async () => {
    const raw = '__Host-oneaster-session=first; __Host-oneaster-session=second';
    const parsed = new RequestCookies(new Headers({ cookie: raw }));
    expect(parsed.getAll('__Host-oneaster-session')).toHaveLength(1);
    mocks.jar.getAll.mockImplementation((name) => parsed.getAll(name));
    mocks.headers.mockResolvedValue(new Headers({ origin: 'https://oneaster.test', cookie: raw }));
    const result = await runNextAuthAction(({ jar }) =>
      Promise.resolve({ ok: true as const, data: jar.getAll('__Host-oneaster-session') }),
    );
    expect(result.ok && result.data).toHaveLength(2);
  });

  it('retains duplicate malformed and bare cookie names without forwarding their values', async () => {
    const raw = 'oneaster-session=%invalid; oneaster-session';
    const parsed = new RequestCookies(new Headers({ cookie: raw }));
    mocks.jar.getAll.mockImplementation((name) => parsed.getAll(name));
    mocks.headers.mockResolvedValue(new Headers({ origin: 'https://oneaster.test', cookie: raw }));
    expect(
      await runNextAuthAction(({ jar }) =>
        Promise.resolve({ ok: true as const, data: jar.getAll('oneaster-session') }),
      ),
    ).toEqual({
      ok: true,
      data: [
        { name: 'oneaster-session', value: '' },
        { name: 'oneaster-session', value: '' },
      ],
    });
  });

  it('returns only the selected cookie and delegates cookie updates with security options', async () => {
    const raw = 'other=secret; oneaster-session=sealed';
    const parsed = new RequestCookies(new Headers({ cookie: raw }));
    mocks.jar.getAll.mockImplementation((name) => parsed.getAll(name));
    mocks.headers.mockResolvedValue(new Headers({ origin: 'https://oneaster.test', cookie: raw }));
    const options = {
      httpOnly: true,
      secure: true,
      sameSite: 'lax' as const,
      path: '/' as const,
      maxAge: 0,
      expires: new Date(0),
    };
    expect(
      await runNextAuthAction(({ jar }) => {
        jar.set('oneaster-session', '', options);
        return Promise.resolve({ ok: true as const, data: jar.getAll('oneaster-session') });
      }),
    ).toEqual({ ok: true, data: [{ name: 'oneaster-session', value: 'sealed' }] });
    expect(mocks.jar.set).toHaveBeenCalledExactlyOnceWith('oneaster-session', '', options);
    mocks.headers.mockResolvedValue(new Headers({ origin: 'https://oneaster.test' }));
    expect(
      await runNextAuthAction(({ jar }) =>
        Promise.resolve({ ok: true as const, data: jar.getAll('missing') }),
      ),
    ).toEqual({ ok: true, data: [] });
  });

  it('returns the safe status result', async () => {
    expect(await readNextAuthStatus()).toEqual({
      result: { ok: true, data: { registerEnabled: true } },
      dataUpdatedAt: expect.any(Number),
    });
  });
});

describe('authenticated server request boundary', () => {
  it('allows SSR reads without Origin only after validating the current session', async () => {
    mocks.headers.mockResolvedValue(new Headers({ 'x-oneaster-client-ip': '203.0.113.7' }));
    const operation = vi.fn((access) =>
      Promise.resolve({ ok: true as const, data: access.user.id }),
    );
    expect(await runNextAuthenticatedRequest(operation)).toEqual({
      ok: true,
      data: '9007199254740993',
    });
    expect(mocks.authenticate).toHaveBeenCalledOnce();
    expect(operation).toHaveBeenCalledExactlyOnceWith({
      accessToken: 'private-token',
      user: { id: '9007199254740993', username: 'aster', displayName: 'aster' },
      upstreamUrl: 'http://127.0.0.1:8081',
      timeoutMs: 3000,
    });
    expect(mocks.jar.set).not.toHaveBeenCalled();
  });
  it.each([undefined, 'https://attacker.test', 'null'])(
    'rejects a mutation Origin %s before authentication or side effects',
    async (origin) => {
      mocks.headers.mockResolvedValue(new Headers(origin ? { origin } : {}));
      const operation = vi.fn();
      expect(await runNextAuthenticatedRequest(operation, true)).toEqual({
        ok: false,
        error: { kind: 'forbidden' },
      });
      expect(mocks.authenticate).not.toHaveBeenCalled();
      expect(operation).not.toHaveBeenCalled();
    },
  );
  it('allows same-origin writes after current-session verification', async () => {
    const operation = vi.fn(() => Promise.resolve({ ok: true as const, data: null }));
    expect(await runNextAuthenticatedRequest(operation, true)).toEqual({ ok: true, data: null });
    expect(operation).toHaveBeenCalledOnce();
  });
  it.each(['unauthenticated', 'session-changed', 'network', 'configuration'] as const)(
    'stops protected operations on %s authentication failures',
    async (kind) => {
      mocks.authenticate.mockResolvedValue({ ok: false, error: { kind } });
      const operation = vi.fn();
      expect(await runNextAuthenticatedRequest(operation)).toEqual({ ok: false, error: { kind } });
      expect(operation).not.toHaveBeenCalled();
      expect(mocks.jar.set).not.toHaveBeenCalled();
    },
  );
  it('fails configuration before any protected operation', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.configuration.mockReturnValue({
      ok: false,
      error: { kind: 'configuration' },
      invalidFields: ['ONEASTER_API_ORIGIN'],
    });
    const operation = vi.fn();
    expect(await runNextAuthenticatedRequest(operation)).toEqual({
      ok: false,
      error: { kind: 'configuration' },
    });
    expect(operation).not.toHaveBeenCalled();
  });
  it('does not leak backend access tokens or exception details when an operation throws', async () => {
    expect(
      await runNextAuthenticatedRequest(() => Promise.reject(new Error('private-token'))),
    ).toEqual({ ok: false, error: { kind: 'network' } });
  });
});

test('SSR site configuration records the actual successful completion time', async () => {
  const pending = Promise.withResolvers<{ ok: true; data: { registerEnabled: boolean } }>();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
  mocks.status.mockReturnValue(pending.promise);
  const result = readNextAuthStatus();
  await vi.waitFor(() => expect(mocks.status).toHaveBeenCalledOnce());
  clock.mockReturnValue(4000);
  pending.resolve({ ok: true, data: { registerEnabled: false } });
  expect(await result).toEqual({
    result: { ok: true, data: { registerEnabled: false } },
    dataUpdatedAt: 4000,
  });
});

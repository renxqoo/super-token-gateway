import { afterEach, expect, test, vi } from 'vitest';
import { createAuthService } from '../create-auth-service.server';
import { readAuthConfig } from '../read-auth-config.server';
import {
  bundle,
  environment,
  fetchBody,
  fetchUrl,
  makeJar,
  queueFetch,
  response,
  status,
  user,
} from '../../testing/auth-fixtures.server';

const settings = {
  ...environment,
  TURNSTILE_ENABLED: 'true',
  TURNSTILE_SITE_KEY: 'public-site-key',
  TURNSTILE_SECRET_KEY: 'private-secret-key',
};
const credentials = { username: 'aster', password: 'private-password', turnstileToken: 'proof' };
const available = { ...status, register_enabled: true, password_register_enabled: true };

function service(fetcher: typeof fetch, changes: Record<string, string | undefined> = {}) {
  return createAuthService(readAuthConfig({ ...settings, ...changes }), {
    fetch: fetcher,
    requestHeaders: new Headers({ 'x-oneaster-client-ip': '203.0.113.7' }),
  });
}

function verified(action: 'login' | 'register', overrides: Record<string, unknown> = {}) {
  return Response.json({ success: true, hostname: 'localhost', action, ...overrides });
}

afterEach(() => vi.useRealTimers());

test('enabled verification publishes only the site key and never the secret', async () => {
  const result = await service(queueFetch(response(available))).getStatus();
  expect(result).toEqual({
    ok: true,
    data: {
      registerEnabled: true,
      passwordRegisterEnabled: true,
      emailVerificationRequired: false,
      passwordLoginEnabled: true,
      turnstile: { siteKey: 'public-site-key' },
    },
  });
  expect(JSON.stringify(result)).not.toContain(settings.TURNSTILE_SECRET_KEY);
});

test.each([
  { TURNSTILE_SITE_KEY: '' },
  { TURNSTILE_SECRET_KEY: '' },
  { TURNSTILE_SITE_KEY: 'bad key' },
  { TURNSTILE_SECRET_KEY: 'bad\nkey' },
  { TURNSTILE_ENABLED: 'yes' },
])('invalid verification configuration cannot silently disable protection %j', async (changes) => {
  const config = readAuthConfig({ ...settings, ...changes });
  expect(config).toMatchObject({ ok: false, invalidFields: Object.keys(changes) });
  const fetcher = queueFetch();
  expect(await service(fetcher, changes).register(credentials)).toEqual({
    ok: false,
    error: { kind: 'configuration' },
  });
  expect(fetcher).not.toHaveBeenCalled();
  expect(JSON.stringify(config)).not.toContain(settings.TURNSTILE_SECRET_KEY);
});

test('explicitly disabled verification retains the existing password flow', async () => {
  const fetcher = queueFetch(response(available), response());
  expect(
    await service(fetcher, { TURNSTILE_ENABLED: 'false' }).register({
      username: 'aster',
      password: 'private-password',
    }),
  ).toEqual({ ok: true, data: null });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetchUrl(fetcher.mock.calls[1][0])).toContain('/api/user/register');
});

for (const action of ['login', 'register'] as const) {
  test.each([undefined, '', 'with space', 'a'.repeat(2049), '不可用'])(
    `${action} rejects missing or malformed verification before calling authentication`,
    async (turnstileToken) => {
      const fetcher = queueFetch(response(available));
      const auth = service(fetcher);
      const input = { ...credentials, turnstileToken };
      const result =
        action === 'login' ? await auth.login(input, makeJar().jar) : await auth.register(input);
      expect(result).toEqual({ ok: false, error: { kind: 'validation', field: 'turnstile' } });
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );

  test.each([
    { success: false, 'error-codes': ['timeout-or-duplicate'] },
    { hostname: 'attacker.example' },
    { action: 'other-action' },
    { action: undefined },
    { hostname: undefined },
  ])(`${action} refuses expired, replayed or mismatched verification %j`, async (change) => {
    const fetcher = queueFetch(response(available), verified(action, change));
    const auth = service(fetcher);
    const result =
      action === 'login'
        ? await auth.login(credentials, makeJar().jar)
        : await auth.register(credentials);
    expect(result).toEqual({ ok: false, error: { kind: 'validation', field: 'turnstile' } });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test(`${action} verifies at the fixed endpoint and never forwards verification material upstream`, async () => {
    const fetcher =
      action === 'login'
        ? queueFetch(
            response(available),
            verified(action),
            response({ enabled: false }),
            bundle(),
            response(user),
          )
        : queueFetch(response(available), verified(action), response());
    const auth = service(fetcher);
    const jar = makeJar();
    const result =
      action === 'login'
        ? await auth.login(credentials, jar.jar)
        : await auth.register(credentials);
    expect(result.ok).toBe(true);
    const [, [url, request]] = fetcher.mock.calls;
    expect(fetchUrl(url)).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(Object.fromEntries(new URLSearchParams(fetchBody(request?.body)))).toEqual({
      secret: 'private-secret-key',
      response: 'proof',
      remoteip: '203.0.113.7',
    });
    expect(request).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error' });
    const [mutationUrl, mutationRequest] = fetcher.mock.calls[action === 'login' ? 3 : 2];
    expect(JSON.parse(fetchBody(mutationRequest?.body))).toEqual({
      username: 'aster',
      password: 'private-password',
    });
    expect(fetchUrl(mutationUrl)).not.toContain('proof');
    expect(jar.calls.length > 0).toBe(action === 'login');
  });
}

test.each([
  [new Error('secret upstream error'), 'network'],
  [new Response(null, { status: 503 }), 'network'],
  [Response.json({ success: 'true' }), 'invalid-response'],
  [Response.json(null), 'invalid-response'],
] as const)(
  'verification unavailability fails closed without replaying the mutation',
  async (failure, kind) => {
    const fetcher = queueFetch(response(available), failure);
    expect(await service(fetcher).register(credentials)).toEqual({ ok: false, error: { kind } });
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

test('invalid credential fields do not consume the verification token', async () => {
  const fetcher = queueFetch(response(available));
  expect(await service(fetcher).register({ ...credentials, password: 'short' })).toEqual({
    ok: false,
    error: { kind: 'validation', field: 'password' },
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

test('an upstream verification gate cannot cause the token to be consumed twice', async () => {
  const fetcher = queueFetch(response({ ...available, turnstile_check: true }));
  expect(await service(fetcher).register(credentials)).toEqual({
    ok: false,
    error: { kind: 'unsupported' },
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

test('verification timeout aborts the request and never reaches account creation', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response(available));
  let signal: AbortSignal | null | undefined;
  fetcher.mockImplementationOnce(
    (_input, request) =>
      new Promise((_resolve, reject) => {
        signal = request?.signal;
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
  );
  const pending = service(fetcher, { ONEASTER_AUTH_TIMEOUT_MS: '20' }).register(credentials);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(20);
  expect(await pending).toEqual({ ok: false, error: { kind: 'timeout' } });
  expect(signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

import { describe, expect, it } from 'vitest';
import { createAuthService } from '../create-auth-service.server';
import { readAuthConfig } from '../read-auth-config.server';
import {
  bundle,
  environment,
  issuer,
  user,
  fetchBody,
  fetchUrl,
  makeJar,
  now,
  queueFetch,
  response,
  session,
  status,
} from '../../testing/auth-fixtures.server';

function service(fetcher: typeof fetch, config = readAuthConfig(environment)) {
  return createAuthService(config, {
    fetch: fetcher,
    clock: () => now,
    requestHeaders: new Headers({ 'x-oneaster-client-ip': '203.0.113.7' }),
  });
}

describe('native gateway authentication operations', () => {
  it.each(['password', 'email_verification'])(
    'does not block existing-account login when registration mode is %s',
    async (registration) => {
      const fetcher = queueFetch(
        response({ ...status, registration, password_login_enabled: true }),
        response({ enabled: false }),
        bundle(),
        response(user),
      );
      const { jar, calls } = makeJar();
      expect(
        await service(fetcher).login({ username: 'aster', password: 'original' }, jar),
      ).toMatchObject({
        ok: true,
        data: { user: { id: user.id, issuer } },
      });
      expect(fetcher).toHaveBeenCalledTimes(4);
      expect(calls).toHaveLength(1);
    },
  );
  it.each(['invitation', 'password', 'email_verification'])(
    'does not send credentials or write a session when password login is disabled in %s mode',
    async (registration) => {
      const disabled = { ...status, registration, password_login_enabled: false };
      const fetcher = queueFetch(response(disabled), response(disabled));
      const instance = service(fetcher);
      const { jar, calls } = makeJar();
      expect(await instance.getStatus()).toMatchObject({
        ok: true,
        data: { passwordLoginEnabled: false, registerEnabled: false },
      });
      expect(await instance.login({ username: 'aster', password: 'original' }, jar)).toEqual({
        ok: false,
        error: { kind: 'unsupported' },
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(calls).toHaveLength(0);
    },
  );
  it.each(['invitation', 'password', 'email_verification'])(
    'rejects missing or malformed password-login capability in %s mode',
    async (registration) => {
      for (const password_login_enabled of [undefined, null, 'true', 1]) {
        const fetcher = queueFetch(response({ ...status, registration, password_login_enabled }));
        const { jar, calls } = makeJar();
        expect(
          await service(fetcher).login({ username: 'aster', password: 'original' }, jar),
        ).toEqual({
          ok: false,
          error: { kind: 'invalid-response' },
        });
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(calls).toHaveLength(0);
      }
    },
  );
  it('fails closed without deployment settings without issuing requests', async () => {
    const fetcher = queueFetch();
    const instance = service(fetcher, readAuthConfig({}));
    const { jar } = makeJar();
    const results = await Promise.all([
      instance.getStatus(),
      instance.login({ username: 'a', password: 'b' }, jar),
      instance.register({ username: 'a', password: 'password' }),
      instance.restore(jar),
      instance.logout(jar),
      instance.authenticate(jar),
    ]);
    for (const result of results)
      expect(result).toEqual({ ok: false, error: { kind: 'configuration' } });
    expect(await instance.getSnapshot(jar)).toEqual({ status: 'anonymous' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('preserves an existing cookie when deployment configuration fails', async () => {
    const instance = service(queueFetch(), readAuthConfig({ NODE_ENV: 'production' }));
    const { jar, calls } = makeJar([{ name: '__Host-oneaster-session', value: 'sealed' }]);
    expect(await instance.getSnapshot(jar)).toEqual({
      status: 'unavailable',
      error: { kind: 'configuration' },
    });
    expect(calls).toHaveLength(0);
  });
  it('authenticates native gateway credentials and exposes only the safe session', async () => {
    const fetcher = queueFetch(
      response(status),
      response({ enabled: false }),
      bundle(),
      response(user),
    );
    const { jar, calls } = makeJar();
    expect(
      await service(fetcher).login({ username: ' aster ', password: ' original ' }, jar),
    ).toEqual({
      ok: true,
      data: {
        user: { ...session.user, issuer },
        accessExpiresAt: session.accessExpiresAt,
        sessionExpiresAt: session.sessionExpiresAt,
      },
    });
    expect(fetchUrl(fetcher.mock.calls[2][0])).toBe(
      `${environment.ONEASTER_API_ORIGIN}/api/user/login`,
    );
    expect(JSON.parse(fetchBody(fetcher.mock.calls[2][1]?.body))).toEqual({
      username: ' aster ',
      password: ' original ',
    });
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls)).not.toContain(session.accessToken);
  });
  it('maps invitation status to disabled registration without inventing endpoints', async () => {
    const fetcher = queueFetch(response(status), response(status));
    const instance = service(fetcher);
    expect(await instance.getStatus()).toMatchObject({
      ok: true,
      data: {
        registerEnabled: false,
        passwordRegisterEnabled: false,
        emailVerificationRequired: false,
        passwordLoginEnabled: true,
      },
    });
    expect(await instance.register({ username: 'a', password: 'password' })).toEqual({
      ok: false,
      error: { kind: 'unsupported' },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([
    null,
    {},
    { registration: 'open', payment_enabled: false },
    { ...status, password_login_encryption_enabled: 'true' },
    { registration: 'invitation' },
  ])('rejects malformed native gateway status %j before login', async (value) => {
    const fetcher = queueFetch(response(value));
    const { jar, calls } = makeJar();
    expect(await service(fetcher).login({ username: 'a', password: 'b' }, jar)).toEqual({
      ok: false,
      error: { kind: 'invalid-response' },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(0);
  });
  it('rejects invalid credentials before sending a login', async () => {
    const fetcher = queueFetch(response(status));
    const { jar } = makeJar();
    expect(await service(fetcher).login({ username: '', password: 'x' }, jar)).toEqual({
      ok: false,
      error: { kind: 'validation', field: 'username' },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each(['status', 'login'] as const)(
    'does not retry a failed %s operation or write a cookie',
    async (stage) => {
      const fetcher =
        stage === 'status'
          ? queueFetch(response(null, { status: 503 }))
          : queueFetch(response(status), response(null, { status: 401 }));
      const { jar, calls } = makeJar();
      expect(await service(fetcher).login({ username: 'a', password: 'b' }, jar)).toMatchObject({
        ok: false,
      });
      expect(fetcher).toHaveBeenCalledTimes(stage === 'status' ? 1 : 2);
      expect(calls).toHaveLength(0);
    },
  );
  it('does not write credentials for malformed login data or cookie overflow', async () => {
    for (const value of [response({}), bundle({ access_token: 'a'.repeat(4000) })]) {
      const { jar, calls } = makeJar();
      expect(
        await service(queueFetch(response(status), value, response(user))).login(
          { username: 'a', password: 'b' },
          jar,
        ),
      ).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
      expect(calls).toHaveLength(0);
    }
  });
  it('reports cookie persistence failure without returning a logged-in session', async () => {
    const { jar } = makeJar();
    jar.set = () => {
      throw new Error('private');
    };
    expect(
      await service(
        queueFetch(response(status), response({ enabled: false }), bundle(), response(user)),
      ).login({ username: 'a', password: 'b' }, jar),
    ).toEqual({ ok: false, error: { kind: 'configuration' } });
  });
});

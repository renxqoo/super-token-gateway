import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { readAuthConfig } from '../read-auth-config.server';
import { environment } from '../../testing/auth-fixtures.server';

describe('authentication configuration', () => {
  it('identifies invalid deployment fields without returning their secret values', () => {
    const result = readAuthConfig({
      ...environment,
      NODE_ENV: 'production',
      ONEASTER_API_ORIGIN: 'https://api.example/path?secret=hidden',
      ONEASTER_APP_ORIGIN: 'https://app.example',
      ONEASTER_SESSION_KEYS: 'sensitive-invalid-key',
    });
    expect(result).toEqual({
      ok: false,
      error: { kind: 'configuration' },
      cookieName: '__Host-oneaster-session',
      invalidFields: ['ONEASTER_API_ORIGIN', 'ONEASTER_SESSION_KEYS'],
    });
  });

  it('uses explicit origins, bounded timeout and first rotation key', () => {
    const result = readAuthConfig(environment);
    expect(result).toMatchObject({
      ok: true,
      data: {
        upstreamUrl: environment.ONEASTER_API_ORIGIN,
        appOrigin: environment.ONEASTER_APP_ORIGIN,
        timeoutMs: 10000,
        cookieName: 'oneaster-session',
        secure: false,
      },
    });
    expect(
      readAuthConfig({
        ...environment,
        ONEASTER_API_ORIGIN: 'https://api.example/',
        ONEASTER_APP_ORIGIN: 'https://app.example/',
        NODE_ENV: 'production',
      }),
    ).toMatchObject({ ok: true, data: { cookieName: '__Host-oneaster-session', secure: true } });
    expect(
      readAuthConfig({
        ...environment,
        ONEASTER_API_ORIGIN: 'http://[::1]:8912',
        ONEASTER_AUTH_TIMEOUT_MS: '1',
        ONEASTER_SESSION_KEYS: `${environment.ONEASTER_SESSION_KEYS},old:${Buffer.alloc(32, 8).toString('base64url')}`,
      }),
    ).toMatchObject({ ok: true, data: { timeoutMs: 1, keys: [{ id: 'primary' }, { id: 'old' }] } });
  });
  it.each([
    { ONEASTER_API_ORIGIN: undefined },
    { ONEASTER_API_ORIGIN: '' },
    { ONEASTER_APP_ORIGIN: undefined },
    { ONEASTER_SESSION_KEYS: undefined },
    { ONEASTER_API_ORIGIN: 'not-url' },
    { ONEASTER_API_ORIGIN: 'https://name:pass@api.example' },
    { ONEASTER_API_ORIGIN: 'https://api.example/?q=1' },
    { ONEASTER_API_ORIGIN: 'https://api.example/#x' },
    { ONEASTER_API_ORIGIN: 'http://api.example' },
    { ONEASTER_API_ORIGIN: 'ftp://localhost' },
    { ONEASTER_SESSION_KEYS: '' },
    { ONEASTER_SESSION_KEYS: 'kid:bad' },
    { ONEASTER_SESSION_KEYS: `bad id:${Buffer.alloc(32).toString('base64url')}` },
    { ONEASTER_SESSION_KEYS: `kid:${Buffer.alloc(32).toString('base64url')}:extra` },
    { ONEASTER_SESSION_KEYS: Array(4).fill(environment.ONEASTER_SESSION_KEYS).join(',') },
    { ONEASTER_SESSION_KEYS: Array(2).fill(environment.ONEASTER_SESSION_KEYS).join(',') },
    { ONEASTER_SESSION_KEYS: 'kid:___________________________________________' },
    { ONEASTER_SESSION_KEYS: `kid:${Buffer.alloc(32, 255).toString('base64').replace(/=+$/, '')}` },
    { ONEASTER_AUTH_TIMEOUT_MS: '0' },
    { ONEASTER_AUTH_TIMEOUT_MS: '10001' },
    { ONEASTER_AUTH_TIMEOUT_MS: '1.5' },
    { ONEASTER_AUTH_TIMEOUT_MS: '' },
    { ONEASTER_AUTH_TIMEOUT_MS: '-1' },
    { ONEASTER_AUTH_TIMEOUT_MS: 'NaN' },
  ])('rejects invalid or missing settings %j', (change) => {
    expect(readAuthConfig({ ...environment, ...change })).toEqual({
      ok: false,
      error: { kind: 'configuration' },
      cookieName: 'oneaster-session',
      invalidFields: Object.keys(change),
    });
  });

  it('rejects a production HTTP app origin while permitting loopback HTTP API', () => {
    expect(readAuthConfig({ ...environment, NODE_ENV: 'production' })).toEqual({
      ok: false,
      error: { kind: 'configuration' },
      cookieName: '__Host-oneaster-session',
      invalidFields: ['ONEASTER_APP_ORIGIN'],
    });
  });
});

it('supports the local HTTP nginx API in production while keeping the browser origin HTTPS', () => {
  expect(
    readAuthConfig({
      ...environment,
      NODE_ENV: 'production',
      ONEASTER_API_ORIGIN: 'http://127.0.0.1:8081',
      ONEASTER_APP_ORIGIN: 'https://oneaster.test',
    }),
  ).toMatchObject({
    ok: true,
    data: {
      upstreamUrl: 'http://127.0.0.1:8081',
      secure: true,
      cookieName: '__Host-oneaster-session',
    },
  });
  expect(
    readAuthConfig({
      ...environment,
      NODE_ENV: 'production',
      ONEASTER_API_ORIGIN: 'http://api.example',
      ONEASTER_APP_ORIGIN: 'https://oneaster.test',
    }),
  ).toMatchObject({ ok: false, invalidFields: ['ONEASTER_API_ORIGIN'] });
});

it('does not accept the retired NEW_API_URL configuration alias', () => {
  expect(
    readAuthConfig({
      ...environment,
      ONEASTER_API_ORIGIN: undefined,
      NEW_API_URL: environment.ONEASTER_API_ORIGIN,
    }),
  ).toMatchObject({ ok: false, invalidFields: ['ONEASTER_API_ORIGIN'] });
});

it('does not require or retain retired login proxy credentials', () => {
  for (const token of [undefined, '', 'old-secret']) {
    const result = readAuthConfig({ ...environment, ONEASTER_LOGIN_PROXY_TOKEN: token });
    expect(result).toMatchObject({ ok: true });
    expect(result).not.toHaveProperty('data.loginProxyToken');
  }
});

it('permits a TLS-only remote API origin and the local loopback native gateway origin in production', () => {
  for (const apiOrigin of ['https://core.internal', 'http://127.0.0.1:3300', 'http://[::1]:3300']) {
    expect(
      readAuthConfig({
        ...environment,
        NODE_ENV: 'production',
        ONEASTER_APP_ORIGIN: 'https://app.test',
        ONEASTER_API_ORIGIN: apiOrigin,
      }),
    ).toMatchObject({ ok: true, data: { upstreamUrl: apiOrigin } });
  }
});

import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import type { AuthConfig } from '../auth-server-types';
import { createSessionCookie } from '../create-session-cookie.server';
import { readAuthConfig } from '../read-auth-config.server';
import { environment, makeJar, now, session } from '../../testing/auth-fixtures.server';

function config(changes = {}): AuthConfig {
  const parsed = readAuthConfig({ ...environment, ...changes });
  if (!parsed.ok) throw new Error('Invalid test config');
  return parsed.data;
}

describe('authenticated session cookie', () => {
  it('seals a minimal native gateway session and restores it without leaking tokens', async () => {
    const cookie = createSessionCookie(config(), () => now);
    const { jar, calls } = makeJar();
    expect(await cookie.write(jar, session)).toEqual({ ok: true, data: null });
    expect(calls[0]).toMatchObject({
      name: 'oneaster-session',
      options: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: false,
        maxAge: 2592000,
        expires: new Date(session.sessionExpiresAt),
      },
    });
    expect(calls[0].value).not.toContain(session.accessToken);
    expect(calls[0].value.length).toBeLessThan(3800);
    expect(await cookie.read(jar)).toEqual({ ok: true, data: session });
    await cookie.clear(jar);
    expect(calls[1]).toMatchObject({ value: '', options: { maxAge: 0, expires: new Date(0) } });
    expect(await cookie.read(jar)).toEqual({ ok: true, data: null });
  });
  it('uses production host-only cookie and secure HTTPS development', async () => {
    const { jar, calls } = makeJar();
    const cookie = createSessionCookie(
      config({
        NODE_ENV: 'production',
        ONEASTER_API_ORIGIN: 'https://api.example',
        ONEASTER_APP_ORIGIN: 'https://app.example',
      }),
      () => now,
    );
    await cookie.write(jar, session);
    expect(calls[0]).toMatchObject({
      name: '__Host-oneaster-session',
      options: { secure: true, httpOnly: true, path: '/' },
    });
    expect(calls[0].options).not.toHaveProperty('domain');
  });
  it('reads previous rotation key and writes only active key', async () => {
    const { jar, calls } = makeJar();
    await createSessionCookie(config(), () => now).write(jar, session);
    const rotated = createSessionCookie(
      config({
        ONEASTER_SESSION_KEYS: `next:${Buffer.alloc(32, 8).toString('base64url')},${environment.ONEASTER_SESSION_KEYS}`,
      }),
      () => now,
    );
    expect(await rotated.read(jar)).toEqual({ ok: true, data: session });
    await rotated.write(jar, session);
    expect(calls[1].value).toMatch(/^next\./);
  });
  it('rejects tampering, duplicate cookies, wrong keys, site and expired payloads', async () => {
    const { jar, calls } = makeJar();
    const cookie = createSessionCookie(config(), () => now);
    await cookie.write(jar, session);
    const raw = calls[0].value;
    const [id, nonce, ciphertext] = raw.split('.');
    const altered = Buffer.from(ciphertext, 'base64url');
    altered[0] ^= 1;
    const invalid = [
      'missing',
      'unknown.1234567890123456.payload',
      raw.replace(/^primary/, 'unknown'),
      `${raw}.extra`,
      `${id}.${nonce}.${altered.toString('base64url')}`,
      'x'.repeat(3801),
      'primary.invalid.payload',
      'primary.1234567890123456.$',
    ];
    for (const value of invalid)
      expect(await cookie.read(makeJar([{ name: 'oneaster-session', value }]).jar)).toMatchObject({
        ok: false,
        error: { kind: 'unauthenticated' },
      });
    expect(
      await cookie.read(
        makeJar([
          { name: 'oneaster-session', value: raw },
          { name: 'oneaster-session', value: raw },
        ]).jar,
      ),
    ).toMatchObject({ ok: false });
    expect(
      await createSessionCookie(
        config({ ONEASTER_SESSION_KEYS: `primary:${Buffer.alloc(32, 9).toString('base64url')}` }),
        () => now,
      ).read(jar),
    ).toMatchObject({ ok: false });
    expect(
      await createSessionCookie(
        config({ ONEASTER_APP_ORIGIN: 'http://localhost:9000' }),
        () => now,
      ).read(jar),
    ).toMatchObject({ ok: false });
    expect(
      await createSessionCookie(config(), () => session.sessionExpiresAt).read(jar),
    ).toMatchObject({ ok: false });
  });
  it.each([
    { user: null },
    { user: { ...session.user, issuer: 'malformed-issuer' } },
    { user: { id: '0', username: 'a', displayName: 'A' } },
    { accessToken: 'bad token' },
    { sessionExpiresAt: null },
    { accessExpiresAt: NaN },
    { accessExpiresAt: session.sessionExpiresAt + 1 },
  ])('rejects malformed authenticated payload %j', async (change) => {
    const { jar } = makeJar();
    const cookie = createSessionCookie(config(), () => now);
    const payload = JSON.stringify({ ...session, ...change });
    const parsed = config();
    const [key] = parsed.keys;
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const aes = await crypto.subtle.importKey('raw', new Uint8Array(key.bytes), 'AES-GCM', false, [
      'encrypt',
    ]);
    const sealed = await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: nonce,
        additionalData: new TextEncoder().encode(
          `oneaster-auth-session:${parsed.appOrigin}:${parsed.upstreamUrl}:${key.id}`,
        ),
      },
      aes,
      new TextEncoder().encode(payload),
    );
    jar.set(
      parsed.cookieName,
      [
        key.id,
        Buffer.from(nonce).toString('base64url'),
        Buffer.from(sealed).toString('base64url'),
      ].join('.'),
      {
        httpOnly: true,
        secure: false,
        path: '/',
        sameSite: 'lax',
        maxAge: 1000,
        expires: new Date(now + 1000),
      },
    );
    expect(await cookie.read(jar)).toMatchObject({ ok: false });
  });
  it('rejects ciphertext overflow and normalizes storage failures', async () => {
    const cookie = createSessionCookie(config(), () => now);
    const { jar, calls } = makeJar();
    expect(await cookie.write(jar, { ...session, accessToken: 'a'.repeat(4000) })).toEqual({
      ok: false,
      error: { kind: 'invalid-response' },
    });
    expect(calls).toHaveLength(0);
    expect(
      await cookie.write(
        {
          ...jar,
          set: () => {
            throw new Error('private');
          },
        },
        session,
      ),
    ).toEqual({ ok: false, error: { kind: 'configuration' } });
    const importKey = vi
      .spyOn(crypto.subtle, 'importKey')
      .mockRejectedValueOnce(new Error('crypto unavailable'));
    expect(await cookie.write(jar, session)).toEqual({
      ok: false,
      error: { kind: 'configuration' },
    });
    importKey.mockRestore();
  });
});

it('a sealed verified issuer survives a cookie round trip', async () => {
  const { jar } = makeJar();
  const cookie = createSessionCookie(config(), () => now);
  const pinned = {
    ...session,
    user: { ...session.user, issuer: 'https://gateway.example/gateway-test' },
  };
  expect(await cookie.write(jar, pinned)).toEqual({ ok: true, data: null });
  expect(await cookie.read(jar)).toEqual({ ok: true, data: pinned });
});

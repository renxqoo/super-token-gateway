import { expect, test } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { createAuthService } from '../create-auth-service.server';
import { createSessionCookie } from '../create-session-cookie.server';
import { readAuthConfig } from '../read-auth-config.server';
import {
  environment,
  fetchBody,
  fetchUrl,
  issuer,
  makeJar,
  now,
  queueFetch,
  response,
  session,
  user,
} from '../../testing/auth-fixtures.server';

const owner = { id: user.id, issuer };
const profile = {
  ...user,
  display_name: 'Aster Lee',
  email: 'aster@example.test',
  has_password: true,
};
const scope = 'account.password.change';
const oldPassword = ' current password ';
const newPassword = ' new password ';
const passwords = { currentPassword: oldPassword, newPassword };
const change = { ...passwords, verification: { method: 'password' } };
const rotatedToken = 'rotated.payload.signature';

async function setup(...responses: Parameters<typeof queueFetch>) {
  const config = readAuthConfig(environment);
  if (!config.ok) throw new Error('Invalid test configuration');
  const { jar, calls } = makeJar();
  const cookie = createSessionCookie(config.data, () => now);
  const stored = await cookie.write(jar, session);
  expect(stored.ok).toBe(true);
  const fetcher = queueFetch(...responses);
  const service = createAuthService(config, {
    clock: () => now,
    fetch: fetcher,
    requestHeaders: new Headers({
      origin: environment.ONEASTER_APP_ORIGIN,
      'x-oneaster-client-ip': '203.0.113.7',
    }),
  });
  return { service, jar, calls, fetcher, cookie };
}

function proof(method = 'password', overrides: Record<string, unknown> = {}) {
  return response({
    scope,
    method,
    proof_token: 'test.password.proof',
    expires_at: now / 1000 + 60,
    ...overrides,
  });
}

function rotation(sid = session.sid) {
  return response({
    has_password: true,
    notification_warning: true,
    access_token: rotatedToken,
    token_type: 'Bearer',
    access_expires_at: now / 1000 + 901,
    session: { sid, expires_at: session.sessionExpiresAt / 1000 },
  });
}

test('reads only safe fields and available password verification methods for the authenticated profile', async () => {
  const { service, jar, fetcher } = await setup(
    response(profile),
    response({
      scope,
      methods: [
        { method: 'password', available: false },
        { method: 'passkey', available: true },
        { method: '2fa', available: true },
        { method: 'oauth', available: true },
      ],
    }),
  );
  expect(await service.getAccountProfile(jar)).toEqual({
    ok: true,
    data: {
      user: { ...owner, username: 'aster', displayName: 'Aster Lee' },
      email: 'aster@example.test',
      hasPassword: true,
      verification: { ok: true, data: ['passkey', '2fa'] },
    },
  });
  expect(fetcher.mock.calls.map(([url]) => fetchUrl(url))).toEqual([
    `${issuer}/api/user/self`,
    `${issuer}/api/verify/methods?scope=account.password.change`,
  ]);
});

test('reads a profile without email or password without starting password-change verification', async () => {
  const { service, jar, fetcher } = await setup(
    response({ ...profile, has_password: false, email: '' }),
  );
  expect(await service.getAccountProfile(jar)).toMatchObject({
    ok: true,
    data: { hasPassword: false, email: '', verification: null },
  });
  expect(fetcher.mock.calls.map(([url]) => fetchUrl(url))).toEqual([`${issuer}/api/user/self`]);
});

test.each([
  ['missing password status', { ...profile, has_password: undefined }, 'invalid-response'],
  ['wrong account', { ...profile, id: '8' }, 'session-changed'],
  ['invalid account', { ...profile, id: '' }, 'invalid-response'],
  ['malformed email', { ...profile, email: 'a\nb' }, 'invalid-response'],
] as const)('rejects a native profile with %s', async (_label, value, kind) => {
  const { service, jar } = await setup(response(value));
  expect(await service.getAccountProfile(jar)).toEqual({ ok: false, error: { kind } });
});

test.each([
  ['unavailable methods', () => response(null, { status: 503 }), 'network'],
  ['wrong scope', () => response({ scope: 'account.delete', methods: [] }), 'invalid-response'],
  ['malformed option', () => response({ scope, methods: [{ method: '2fa' }] }), 'invalid-response'],
] as const)('keeps profile details visible with %s', async (_label, methods, kind) => {
  const { service, jar } = await setup(response(profile), methods());
  expect(await service.getAccountProfile(jar)).toMatchObject({
    ok: true,
    data: { email: profile.email, verification: { ok: false, error: { kind } } },
  });
});

test('uses a fresh scoped password proof, transmits exact credentials, and seals access rotation with the original refresh token', async () => {
  const { service, jar, calls, fetcher, cookie } = await setup(
    response(profile),
    response({ enabled: false }),
    proof(),
    rotation(),
  );
  const result = await service.changePassword(owner, change, jar);
  expect(result).toEqual({
    ok: true,
    data: {
      session: {
        user: { ...owner, username: 'aster', displayName: 'Aster Lee' },
        accessExpiresAt: now + 901000,
        sessionExpiresAt: session.sessionExpiresAt,
      },
      notificationWarning: true,
    },
  });
  const [, , [verifyUrl, verify], [putUrl, put]] = fetcher.mock.calls;
  expect(fetchUrl(verifyUrl)).toBe(`${issuer}/api/verify`);
  expect(JSON.parse(fetchBody(verify?.body))).toEqual({
    scope,
    method: 'password',
    password: oldPassword,
  });
  expect(fetchUrl(putUrl)).toBe(`${issuer}/api/user/self`);
  expect(put?.method).toBe('PUT');
  expect(JSON.parse(fetchBody(put?.body))).toEqual({
    original_password: oldPassword,
    password: newPassword,
  });
  const headers = new Headers(put?.headers);
  expect(headers.get('X-Security-Proof')).toBe('test.password.proof');
  expect(headers.get('Authorization')).toBe(`Bearer ${session.accessToken}`);
  expect(headers.get('Origin')).toBe(environment.ONEASTER_APP_ORIGIN);
  expect(headers.get('Cookie')).toBeNull();
  expect(calls[1].options.httpOnly).toBe(true);
  expect(await cookie.read(jar)).toMatchObject({
    ok: true,
    data: { sid: session.sid, accessToken: rotatedToken, refreshToken: session.refreshToken },
  });
});

test('uses encrypted step-up when enabled and keeps the original password only on the protected update request', async () => {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { service, jar, fetcher } = await setup(
    response(profile),
    response({
      enabled: true,
      kid: 'security',
      public_key: publicKey.export({ type: 'spki', format: 'pem' }),
    }),
    proof(),
    rotation(),
  );
  expect((await service.changePassword(owner, change, jar)).ok).toBe(true);
  expect(JSON.parse(fetchBody(fetcher.mock.calls[2][1]?.body))).toEqual({
    scope,
    method: 'password',
    encryption_key_id: 'security',
    password_encrypted: expect.stringMatching(/^v2\./),
  });
  expect(JSON.parse(fetchBody(fetcher.mock.calls[3][1]?.body))).toHaveProperty(
    'original_password',
    oldPassword,
  );
});

test('requires a code for 2FA and does not update the password if verification fails', async () => {
  const { service, jar, calls, fetcher } = await setup(
    response(profile),
    response(null, {
      success: false,
      code: 'SECURITY_VERIFICATION_FAILED',
      message: 'Untrusted details',
    }),
  );
  const verification = { method: '2fa', code: ' 123456 ' };
  expect(await service.changePassword(owner, { ...passwords, verification }, jar)).toEqual({
    ok: false,
    error: { kind: 'business', upstreamCode: 'SECURITY_VERIFICATION_FAILED' },
  });
  expect(fetcher.mock.calls.map(([url]) => fetchUrl(url))).toEqual([
    `${issuer}/api/user/self`,
    `${issuer}/api/verify`,
  ]);
  expect(JSON.parse(fetchBody(fetcher.mock.calls[1][1]?.body))).toEqual({
    scope,
    method: '2fa',
    code: '123456',
  });
  expect(calls).toHaveLength(1);
});

test('completes the scoped Passkey ceremony before using the proof on the password update', async () => {
  const options = {
    challenge: 'challenge',
    rpId: 'client.example.test',
    userVerification: 'required',
    allowCredentials: [{ id: 'publicKey', type: 'public-key' }],
  };
  const { service, jar, fetcher } = await setup(
    response(profile),
    response({ flow_token: 'flowToken', options: { publicKey: options } }),
    response(profile),
    proof('passkey'),
    rotation(),
  );
  expect(await service.beginPasswordPasskey(owner, jar)).toEqual({
    ok: true,
    data: { flowToken: 'flowToken', options },
  });
  const credential = {
    id: 'publicKey',
    rawId: 'publicKey',
    type: 'public-key',
    response: {
      authenticatorData: 'authData',
      clientDataJSON: 'clientData',
      signature: 'signature',
    },
    clientExtensionResults: {},
  };
  expect(
    (
      await service.changePassword(
        owner,
        { ...passwords, verification: { method: 'passkey', flowToken: 'flowToken', credential } },
        jar,
      )
    ).ok,
  ).toBe(true);
  expect(fetchUrl(fetcher.mock.calls[1][0])).toBe(`${issuer}/api/user/passkey/verify/begin`);
  expect(JSON.parse(fetchBody(fetcher.mock.calls[1][1]?.body))).toEqual({ scope });
  expect(fetchUrl(fetcher.mock.calls[3][0])).toBe(`${issuer}/api/user/passkey/verify/finish`);
  expect(JSON.parse(fetchBody(fetcher.mock.calls[3][1]?.body))).toEqual({
    flow_token: 'flowToken',
    credential,
  });
});

test.each([
  ['another scope', { scope: 'account.delete' }],
  ['another factor', { method: 'passkey' }],
  ['already expired', { expires_at: now / 1000 }],
  ['malformed token', { proof_token: 'invalid\nheader' }],
] as const)('never writes a password with a proof for %s', async (_label, overrides) => {
  const { service, jar, fetcher } = await setup(
    response(profile),
    response({ enabled: false }),
    proof('password', overrides),
  );
  expect(await service.changePassword(owner, change, jar)).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
  expect(fetcher.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false);
});

test.each([
  ['missing original password', { ...change, currentPassword: '' }],
  ['too short', { ...change, newPassword: 'short' }],
  ['unchanged', { ...change, newPassword: oldPassword }],
  ['missing authenticator code', { ...passwords, verification: { method: '2fa', code: ' ' } }],
  [
    'broken Passkey response',
    { ...passwords, verification: { method: 'passkey', flowToken: 'flowToken', credential: {} } },
  ],
  ['unknown verification method', { ...passwords, verification: { method: 'oauth' } }],
] as const)('rejects %s before sending anything to the gateway', async (_label, input) => {
  const { service, jar, fetcher } = await setup();
  expect(await service.changePassword(owner, input, jar)).toEqual({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test('blocks a stale profile owner before issuing a security proof', async () => {
  const { service, jar, fetcher } = await setup(response(profile));
  expect(await service.changePassword({ ...owner, id: '8' }, change, jar)).toEqual({
    ok: false,
    error: { kind: 'session-changed' },
  });
  expect(fetcher.mock.calls.map(([url]) => fetchUrl(url))).toEqual([`${issuer}/api/user/self`]);
});

test('requires sign-in after a confirmed password update with a mismatched rotation session', async () => {
  const { service, jar, cookie } = await setup(
    response(profile),
    response({ enabled: false }),
    proof(),
    rotation('another-session'),
  );
  expect(await service.changePassword(owner, change, jar)).toEqual({
    ok: true,
    data: { session: null, notificationWarning: true },
  });
  expect(await cookie.read(jar)).toEqual({ ok: true, data: null });
});

test('does not replay an update when the connection is lost after submission', async () => {
  const { service, jar, calls, fetcher } = await setup(
    response(profile),
    response({ enabled: false }),
    proof(),
    new Error('connection reset'),
  );
  expect(await service.changePassword(owner, change, jar)).toEqual({
    ok: false,
    error: { kind: 'network', upstreamCode: 'PASSWORD_CHANGE_UNCONFIRMED' },
  });
  expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
  expect(calls).toHaveLength(1);
});

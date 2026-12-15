import { expect, test } from 'vitest';
import { createAuthService } from '../create-auth-service.server';
import { readAuthConfig } from '../read-auth-config.server';
import {
  environment,
  fetchBody,
  fetchUrl,
  makeJar,
  queueFetch,
  response,
} from '../../testing/auth-fixtures.server';

const passwordStatus = {
  password_login_encryption_enabled: false,
  turnstile_check: false,
  register_enabled: true,
  password_register_enabled: true,
  password_login_enabled: true,
  email_verification: false,
};

function service(fetcher: typeof fetch) {
  return createAuthService(readAuthConfig(environment), {
    fetch: fetcher,
    requestHeaders: new Headers({ 'x-oneaster-client-ip': '203.0.113.7' }),
  });
}

test('password registration no longer rejects the live native gateway capability response', async () => {
  expect(await service(queueFetch(response(passwordStatus))).getStatus()).toEqual({
    ok: true,
    data: {
      registerEnabled: true,
      passwordRegisterEnabled: true,
      emailVerificationRequired: false,
      passwordLoginEnabled: true,
    },
  });
});

test.each([undefined, null, 'true', 1])(
  'registration rejects malformed native capability %s',
  async (password_register_enabled) => {
    expect(
      await service(
        queueFetch(response({ ...passwordStatus, password_register_enabled })),
      ).getStatus(),
    ).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
  },
);

test('password registration submits the public native gateway contract instead of returning unsupported', async () => {
  const fetcher = queueFetch(
    response(passwordStatus),
    response({ id: '9007199254740993' }, { status: 201 }),
  );
  expect(
    await service(fetcher).register({
      username: 'New_User',
      password: ' private-password ',
    }),
  ).toEqual({
    ok: true,
    data: null,
  });
  expect(fetchUrl(fetcher.mock.calls[1][0])).toBe(
    `${environment.ONEASTER_API_ORIGIN}/api/user/register`,
  );
  expect(JSON.parse(fetchBody(fetcher.mock.calls[1][1]?.body))).toEqual({
    username: 'New_User',
    password: ' private-password ',
  });
  expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('x-oneaster-login-proxy-token')).toBe(
    null,
  );
  expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('x-forwarded-for')).toBe('203.0.113.7');
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('when email verification is required password registration remains available and sends the normalized code', async () => {
  const verificationStatus = { ...passwordStatus, email_verification: true };
  const fetcher = queueFetch(
    response(verificationStatus),
    response(verificationStatus),
    response(),
  );
  const auth = service(fetcher);
  expect(await auth.getStatus()).toMatchObject({
    ok: true,
    data: { passwordRegisterEnabled: true, emailVerificationRequired: true },
  });
  expect(
    await auth.register({
      username: 'Aster',
      password: 'password',
      emailVerification: { email: ' User+Tag@Example.com ', code: ' A8e2F0 ' },
    }),
  ).toEqual({ ok: true, data: null });
  expect(fetchUrl(fetcher.mock.calls[2][0])).toBe(
    `${environment.ONEASTER_API_ORIGIN}/api/user/register`,
  );
  expect(JSON.parse(fetchBody(fetcher.mock.calls[2][1]?.body))).toEqual({
    username: 'Aster',
    password: 'password',
    email: 'user+tag@example.com',
    verification_code: 'a8e2f0',
  });
});

test.each([
  { register_enabled: false },
  { password_register_enabled: false },
  { turnstile_check: true },
])('registration respects the current capability switch %j', async (change) => {
  const fetcher = queueFetch(response({ ...passwordStatus, ...change }));
  expect(
    await service(fetcher).register({ username: 'aster', password: 'private-password' }),
  ).toEqual({ ok: false, error: { kind: 'unsupported' } });
  expect(fetcher).toHaveBeenCalledOnce();
});

test('disabling password login does not disable password registration or write a session', async () => {
  const fetcher = queueFetch(response({ ...passwordStatus, password_login_enabled: false }));
  const { jar, calls } = makeJar();
  expect(
    await service(fetcher).login({ username: 'aster', password: 'private-password' }, jar),
  ).toEqual({ ok: false, error: { kind: 'unsupported' } });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(calls).toHaveLength(0);
  expect(
    await service(
      queueFetch(response({ ...passwordStatus, password_login_enabled: false })),
    ).getStatus(),
  ).toMatchObject({
    ok: true,
    data: { registerEnabled: true, passwordRegisterEnabled: true, passwordLoginEnabled: false },
  });
});

test.each([
  'register_enabled',
  'password_register_enabled',
  'password_login_enabled',
  'email_verification',
])('missing %s cannot silently enable a registration or login method', async (field) => {
  expect(
    await service(queueFetch(response({ ...passwordStatus, [field]: undefined }))).getStatus(),
  ).toEqual({ ok: false, error: { kind: 'invalid-response' } });
});

test.each([
  { username: '', password: 'private-password', field: 'username' },
  { username: 'a'.repeat(21), password: 'private-password', field: 'username' },
  { username: ' aster ', password: 'private-password', field: 'username' },
  { username: 'aster', password: '1234567', field: 'password' },
  { username: 'aster', password: '😀'.repeat(129), field: 'password' },
])(
  'rejects invalid native registration $field before creation',
  async ({ username, password, field }) => {
    const fetcher = queueFetch(response(passwordStatus));
    expect(await service(fetcher).register({ username, password })).toEqual({
      ok: false,
      error: { kind: 'validation', field },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test.each([
  { username: 'Abc', password: '12345678' },
  { username: '星'.repeat(20), password: '😀'.repeat(128) },
  { username: 'İAB', password: ' private-password ' },
])('registers native credentials without case normalization $username', async (credentials) => {
  const fetcher = queueFetch(response(passwordStatus), response(null));
  expect(await service(fetcher).register(credentials)).toEqual({ ok: true, data: null });
  expect(JSON.parse(fetchBody(fetcher.mock.calls[1][1]?.body))).toEqual(credentials);
});

test('native registration success has no account DTO and never authenticates', async () => {
  const fetcher = queueFetch(response(passwordStatus), response());
  expect(await service(fetcher).register({ username: 'aster', password: 'password' })).toEqual({
    ok: true,
    data: null,
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each([
  [409, 'business'],
  [403, 'forbidden'],
  [429, 'rate-limited'],
  [503, 'network'],
] as const)(
  'registration preserves HTTP %s failure without replaying account creation',
  async (status, kind) => {
    const fetcher = queueFetch(
      response(passwordStatus),
      response(null, { status, headers: { 'retry-after': '30' } }),
    );
    expect(
      await service(fetcher).register({ username: 'aster', password: 'private-password' }),
    ).toMatchObject({
      ok: false,
      error: { kind, ...(status === 429 ? { retryAfterSeconds: 30 } : {}) },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

test('registration does not send credentials when reading current capabilities fails', async () => {
  const fetcher = queueFetch(new Error('offline'));
  expect(
    await service(fetcher).register({ username: 'aster', password: 'private-password' }),
  ).toEqual({ ok: false, error: { kind: 'network' } });
  expect(fetcher).toHaveBeenCalledOnce();
});

test.each([
  { email: 'one@example.test', code: 'ab123', field: 'verificationCode' },
  { email: 'one@example.test', code: 'xxxxxx', field: 'verificationCode' },
  { email: 'one@example.test', code: '', field: 'verificationCode' },
  { email: 'invalid', code: 'abc123', field: 'email' },
])('rejects invalid $field without attempting account creation', async ({ email, code, field }) => {
  const fetcher = queueFetch(response({ ...passwordStatus, email_verification: true }));
  const result = await service(fetcher).register({
    username: 'aster',
    password: 'private-password',
    emailVerification: { email, code },
  });
  expect(result).toEqual({ ok: false, error: { kind: 'validation', field } });
  expect(fetcher).toHaveBeenCalledOnce();
});

test.each([true, false])(
  'registration refuses stale mode when the gateway email requirement is %s',
  async (required) => {
    const fetcher = queueFetch(response({ ...passwordStatus, email_verification: required }));
    const result = await service(fetcher).register({
      username: 'aster',
      password: 'private-password',
      ...(!required && { emailVerification: { email: 'one@example.test', code: 'a4cdef' } }),
    });
    expect(result).toEqual({
      ok: false,
      error: { kind: 'unsupported', upstreamCode: 'registration_changed' },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test('an incorrect or expired code is returned as a verification-field error on HTTP 200', async () => {
  const fetcher = queueFetch(
    response({ ...passwordStatus, email_verification: true }),
    Response.json({
      success: false,
      message: '验证码不正确或已过期',
      message_key: 'Verification code is incorrect or has expired',
    }),
  );
  const result = await service(fetcher).register({
    username: 'aster',
    password: 'private-password',
    emailVerification: { email: 'one@example.test', code: 'b274ca' },
  });
  expect(result).toEqual({
    ok: false,
    error: {
      kind: 'business',
      field: 'verificationCode',
      upstreamCode: 'registration_code_invalid',
    },
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each([
  'Username already exists or has been deleted',
  '用户名已存在或已删除',
  'An internal upstream response',
])(
  'duplicate username errors retain a stable public field without disclosing upstream text (%s)',
  async (message) => {
    const fetcher = queueFetch(
      response(passwordStatus),
      Response.json({
        success: false,
        message,
        message_key: 'Username already exists or has been deleted',
      }),
    );
    expect(await service(fetcher).register({ username: 'aster', password: 'password' })).toEqual({
      ok: false,
      error: { kind: 'business', field: 'username', upstreamCode: 'registration_username_taken' },
    });
  },
);

const registrationMatrix = Array.from({ length: 32 }, (_, mask) => ({
  registerEnabled: Boolean(mask & 1),
  passwordEnabled: Boolean(mask & 2),
  nativeTurnstile: Boolean(mask & 4),
  requiresEmail: Boolean(mask & 8),
  hasEmail: Boolean(mask & 16),
}));

test.each(registrationMatrix)(
  'registration and send gates satisfy the gateway rules for %j',
  async ({ registerEnabled, passwordEnabled, nativeTurnstile, requiresEmail, hasEmail }) => {
    const capabilities = {
      ...passwordStatus,
      register_enabled: registerEnabled,
      password_register_enabled: passwordEnabled,
      turnstile_check: nativeTurnstile,
      email_verification: requiresEmail,
    };
    const register = queueFetch(response(capabilities), response());
    const send = queueFetch(response(capabilities), response());
    const result = await service(register).register({
      username: 'Aster',
      password: ' secret-password ',
      ...(hasEmail
        ? { emailVerification: { email: ' USER+X@Example.test ', code: ' aB0f09 ' } }
        : {}),
    });
    const code = await service(send).sendRegistrationCode(' USER+X@Example.test ');
    const closed = !registerEnabled || !passwordEnabled || nativeTurnstile;
    if (closed || requiresEmail !== hasEmail) {
      expect(result).toMatchObject({ ok: false, error: { kind: 'unsupported' } });
      expect(register).toHaveBeenCalledOnce();
    } else {
      expect(result).toEqual({ ok: true, data: null });
      expect(register).toHaveBeenCalledTimes(2);
      const [, [url, options]] = register.mock.calls;
      expect(new URL(fetchUrl(url)).pathname).toBe('/api/user/register');
      expect(JSON.parse(fetchBody(options?.body))).toEqual({
        username: 'Aster',
        password: ' secret-password ',
        ...(requiresEmail ? { email: 'user+x@example.test', verification_code: 'ab0f09' } : {}),
      });
    }
    if (closed || !requiresEmail) {
      expect(code).toMatchObject({ ok: false, error: { kind: 'unsupported' } });
      expect(send).toHaveBeenCalledOnce();
    } else {
      expect(code).toEqual({ ok: true, data: null });
      expect(send).toHaveBeenCalledTimes(2);
      expect(new URL(fetchUrl(send.mock.calls[1][0])).searchParams.get('email')).toBe(
        'user+x@example.test',
      );
    }
  },
);

test.each([502, 503, 504])(
  '%s from an intermediary after account dispatch is uncertain and is never replayed',
  async (status) => {
    const fetcher = queueFetch(response(passwordStatus), new Response('Proxy error', { status }));
    const result = await service(fetcher).register({
      username: 'Aster',
      password: 'private-password',
    });
    expect(result).toMatchObject({
      ok: false,
      error: { upstreamCode: 'registration_result_unknown' },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

test.each([
  'User registration failed or user ID retrieval failed',
  'Failed to generate default token',
  'Failed to create default token',
])('a native post-insert outcome is uncertain and is never replayed (%s)', async (message) => {
  const fetcher = queueFetch(
    response(passwordStatus),
    Response.json({ success: false, message_key: message, message }),
  );
  const result = await service(fetcher).register({
    username: 'Aster',
    password: 'private-password',
  });
  expect(result).toEqual({
    ok: false,
    error: { kind: 'business', upstreamCode: 'registration_result_unknown' },
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

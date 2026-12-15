import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { sendRegistrationCodeResponse as POST } from '../../server';
import {
  environment,
  fetchUrl,
  queueFetch,
  response,
  status,
} from '../../testing/auth-fixtures.server';

const available = {
  ...status,
  register_enabled: true,
  password_register_enabled: true,
  email_verification: true,
};
const trustedIp = '203.0.113.7';

beforeEach(() => {
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function request(
  body: BodyInit = JSON.stringify({ email: 'EMAIL+Alias@Example.test' }),
  {
    origin = environment.ONEASTER_APP_ORIGIN,
    signal,
    search = '',
    contentType = 'application/json',
  }: {
    origin?: string | null;
    signal?: AbortSignal;
    search?: string;
    contentType?: string;
  } = {},
) {
  const value = new Request(
    `${environment.ONEASTER_APP_ORIGIN}/api/auth/register/email-code${search}`,
    {
      method: 'POST',
      body,
      signal,
    },
  );
  Object.defineProperty(value, 'headers', {
    value: new Headers({
      ...(origin === null ? {} : { origin }),
      'Content-Type': contentType,
      'X-OneAster-Client-IP': trustedIp,
      'X-Forwarded-For': '192.0.2.3',
      'X-Real-IP': '192.0.2.3',
      Authorization: 'Bearer never-forward',
      Cookie: 'never=forward',
    }),
  });
  return value;
}

test('posts a mailbox to the same-origin route and only sends a canonical email to the native GET', async () => {
  const fetcher = queueFetch(response(available), Response.json({ success: true, message: '' }));
  vi.stubGlobal('fetch', fetcher);
  const result = await POST(request());
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect(await result.json()).toEqual({ ok: true, data: null });
  expect(fetcher).toHaveBeenCalledTimes(2);
  const [, [target, init]] = fetcher.mock.calls;
  expect(fetchUrl(target)).toBe(
    `${environment.ONEASTER_API_ORIGIN}/api/verification?email=email%2Balias%40example.test`,
  );
  expect(init).toMatchObject({ method: 'GET', cache: 'no-store', redirect: 'manual' });
  expect(init?.body).toBeUndefined();
  const headers = new Headers(init?.headers);
  expect(headers.get('x-forwarded-for')).toBe(trustedIp);
  expect(headers.get('x-real-ip')).toBe(trustedIp);
  expect(headers.has('authorization')).toBe(false);
  expect(headers.has('cookie')).toBe(false);
});

test.each([null, 'https://unrelated.test'])(
  'origin %s cannot start a native request',
  async (origin) => {
    const fetcher = queueFetch();
    vi.stubGlobal('fetch', fetcher);
    expect((await POST(request(undefined, { origin }))).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each([
  ['wrong content type', '{"email":"ok@example.test"}', { contentType: 'text/plain' }],
  ['unexpected query', '{"email":"ok@example.test"}', { search: '?email=ignored' }],
  ['unexpected body properties', '{"email":"ok@example.test","role":100}', {}],
  ['invalid JSON', '{broken', {}],
  ['non-string email', '{"email":5}', {}],
  ['overlong body', JSON.stringify({ email: 'a'.repeat(1025) }), {}],
  ['missing domain', '{"email":"invalid"}', {}],
  ['overlong email', JSON.stringify({ email: `${'a'.repeat(49)}@example.test` }), {}],
] as const)(
  '%s is rejected without sending or querying the gateway',
  async (_name, body, options) => {
    const fetcher = queueFetch();
    vi.stubGlobal('fetch', fetcher);
    expect((await POST(request(body, options))).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each([
  { email_verification: false },
  { register_enabled: false },
  { password_register_enabled: false },
  { turnstile_check: true },
])('changed or unavailable registration prevents sending %j', async (change) => {
  const fetcher = queueFetch(response({ ...available, ...change }));
  vi.stubGlobal('fetch', fetcher);
  expect(await (await POST(request())).json()).toEqual({
    ok: false,
    error: { kind: 'unsupported', upstreamCode: 'registration_changed' },
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

test.each([
  [{ code: 'EMAIL_ADDRESS_REJECTED', message: 'private detail' }, { field: 'email' }],
  [
    { message_key: 'Email address is already in use', message: 'private detail' },
    { field: 'email', upstreamCode: 'registration_email_taken' },
  ],
  [
    { message_key: 'Verification email could not be sent', message: 'private detail' },
    { upstreamCode: 'registration_delivery_failed' },
  ],
  [{ message: 'private smtp response or other unrecognized error' }, {}],
])(
  'HTTP 200 success:false maps safe fields without exposing raw gateway details %j',
  async (body, error) => {
    const fetcher = queueFetch(response(available), Response.json({ success: false, ...body }));
    vi.stubGlobal('fetch', fetcher);
    const result = await POST(request());
    expect(await result.json()).toEqual({ ok: false, error: { kind: 'business', ...error } });
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

test.each([
  ['17', 17],
  [undefined, 11],
] as const)(
  'HTTP 429 uses Retry-After when supplied (%s) or the known gateway wait field',
  async (header, seconds) => {
    const fetcher = queueFetch(
      response(available),
      Response.json(
        {
          success: false,
          message: 'Please wait 11 seconds before requesting another verification code.',
          message_key:
            'Please wait {{seconds}} seconds before requesting another verification code.',
          message_params: { seconds: 11 },
        },
        { status: 429, headers: header ? { 'Retry-After': header } : {} },
      ),
    );
    vi.stubGlobal('fetch', fetcher);
    const result = await POST(request());
    expect(result.status).toBe(429);
    expect(await result.json()).toEqual({
      ok: false,
      error: { kind: 'rate-limited', retryAfterSeconds: seconds },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

test('disconnect propagates after dispatching the upstream send without retry', async () => {
  const caller = new AbortController();
  const cancelled = vi.fn();
  const fetcher = queueFetch(
    response(available),
    new Response(new ReadableStream({ cancel: cancelled }), {
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  const result = POST(request(undefined, { signal: caller.signal }));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  caller.abort();
  expect(await (await result).json()).toEqual({ ok: false, error: { kind: 'aborted' } });
  expect(fetcher.mock.calls[1][1]?.signal?.aborted).toBe(true);
  expect(cancelled).toHaveBeenCalledOnce();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('international mailbox characters are forwarded for gateway normalization without expanding them', async () => {
  const fetcher = queueFetch(response(available), Response.json({ success: true, message: '' }));
  vi.stubGlobal('fetch', fetcher);
  const result = await POST(request(JSON.stringify({ email: 'İ@Example.test' })));
  expect(result.status).toBe(200);
  expect(new URL(fetchUrl(fetcher.mock.calls[1][0])).searchParams.get('email')).toBe(
    'İ@example.test',
  );
});

test.each([502, 503, 504])(
  '%s without a native JSON receipt leaves the send outcome uncertain',
  async (statusCode) => {
    const fetcher = queueFetch(
      response(available),
      new Response('Proxy error', { status: statusCode }),
    );
    vi.stubGlobal('fetch', fetcher);
    const result = await POST(request());
    expect(await result.json()).toEqual({
      ok: false,
      error: { kind: 'network', upstreamCode: 'registration_delivery_unknown' },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

test('native Turnstile enabled after the capability check refreshes the local registration mode', async () => {
  const message = 'Turnstile token is empty';
  const fetcher = queueFetch(
    response(available),
    Response.json({ success: false, message_key: message, message }),
  );
  vi.stubGlobal('fetch', fetcher);
  const result = await POST(request());
  expect(await result.json()).toEqual({
    ok: false,
    error: { kind: 'business', upstreamCode: 'registration_changed' },
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each([502, 503, 504])(
  'a pre-write capability error %s cannot start native email delivery',
  async (statusCode) => {
    const fetcher = queueFetch(response(null, { status: statusCode }));
    vi.stubGlobal('fetch', fetcher);
    const result = await POST(request());
    expect(await result.json()).toEqual({
      ok: false,
      error: { kind: 'network', upstreamCode: 'registration_send_not_started' },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

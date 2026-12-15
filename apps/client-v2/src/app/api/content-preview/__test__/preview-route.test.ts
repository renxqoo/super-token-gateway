import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cookies } from 'next/headers';
import { RequestCookiesAdapter } from 'next/dist/server/web/spec-extension/adapters/request-cookies';
import { RequestCookies } from 'next/dist/compiled/@edge-runtime/cookies';
import { GET as enter } from '../route';
import { POST as exit } from '../exit/route';
import { ContentReadError } from '../../../../lib/content/server';
import { readModelPreviewPage } from '../../../../modules/models/server';
import { revokePreviewGrant } from '../../../../modules/model-content/server';
import { publishedModelViewFixture } from '../../../../modules/models/testing';

vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('../../../../modules/models/server', () => ({ readModelPreviewPage: vi.fn() }));
vi.mock('../../../../modules/model-content/revoke-preview.server', () => ({
  revokePreviewGrant: vi.fn(),
}));
const grant = 'opaque-preview-grant-'.padEnd(64, 'g');
const slug = 'demo-orion-text-v1';
function request(additions = '') {
  return new Request(
    `https://app.example/api/content-preview?${new URLSearchParams({ slug, locale: 'en', grant })}${additions}`,
  );
}
function exitRequest(origin = 'https://app.example') {
  const outgoing = new Request('https://app.example/api/content-preview/exit', { method: 'POST' });
  outgoing.headers.set('Origin', origin);
  return outgoing;
}
function privacy(response: Response) {
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
}
function setCookie(value?: string) {
  vi.mocked(cookies).mockResolvedValue(
    RequestCookiesAdapter.seal(
      new RequestCookies(new Headers(value ? { Cookie: `oneaster.content-preview=${value}` } : {})),
    ),
  );
}
beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example');
  vi.stubEnv('ONEASTER_APP_ORIGIN', 'https://app.example');
  vi.mocked(readModelPreviewPage)
    .mockReset()
    .mockResolvedValue({
      model: publishedModelViewFixture(),
      related: [],
      variants: [],
      comparisons: [],
      comparisonDimensions: [],
      locale: 'en',
      preview: true,
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      maxAge: 600,
    });
  vi.mocked(revokePreviewGrant).mockReset().mockResolvedValue();
  setCookie();
});
afterEach(() => vi.unstubAllEnvs());

test('validated opaque grants set a secure short cookie and redirect without credentials', async () => {
  const response = await enter(request());
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(`https://app.example/models/${slug}`);
  expect(response.headers.get('location')).not.toContain(grant);
  privacy(response);
  const cookie = response.headers.get('set-cookie');
  expect(cookie).toContain(`oneaster.content-preview=${grant}`);
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('SameSite=lax');
  expect(cookie).toContain('Secure');
  expect(cookie).toMatch(/Max-Age=(?:59\d|600)(?:;|$)/);
  expect(readModelPreviewPage).toHaveBeenCalledWith(slug, 'en', grant);
});

test.each([
  '&slug=another',
  '&locale=zh',
  '&grant=another',
  '&next=https://evil.example',
  '&token=legacy',
])('unrecognized or duplicate query keys never reach CMS', async (addition) => {
  const response = await enter(request(addition));
  expect(response.status).toBe(401);
  privacy(response);
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(readModelPreviewPage).not.toHaveBeenCalled();
});

test.each(['slug', 'locale', 'grant'])('entry requires %s exactly once', async (missing) => {
  const url = new URL(request().url);
  url.searchParams.delete(missing);
  const response = await enter(new Request(url));
  expect(response.status).toBe(401);
  expect(readModelPreviewPage).not.toHaveBeenCalled();
});

test.each([
  ['slug', '../other'],
  ['locale', 'en-us'],
  ['grant', 'short'],
  ['grant', 'x'.repeat(1025)],
])('malformed %s is refused before requesting', async (key, value) => {
  const url = new URL(request().url);
  url.searchParams.set(key, value);
  expect((await enter(new Request(url))).status).toBe(401);
  expect(readModelPreviewPage).not.toHaveBeenCalled();
});

test.each([
  ['rejected', 401],
  ['not-found', 404],
  ['unavailable', 503],
] as const)('CMS %s remains a private failure with no cookie', async (reason, status) => {
  vi.mocked(readModelPreviewPage).mockRejectedValue(new ContentReadError(reason));
  const response = await enter(request());
  expect(response.status).toBe(status);
  privacy(response);
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(JSON.stringify(await response.json())).not.toContain(grant);
});

test('missing content configuration cannot set a preview cookie', async () => {
  delete process.env.ONEASTER_CONTENT_ORIGIN;
  const response = await enter(request());
  expect(response.status).toBe(503);
  expect(readModelPreviewPage).not.toHaveBeenCalled();
});

test('grant expiry during loading cannot establish local preview access', async () => {
  vi.useFakeTimers();
  const page = await readModelPreviewPage(slug, 'en', grant);
  vi.mocked(readModelPreviewPage).mockImplementation(() => {
    vi.setSystemTime(Date.now() + 601000);
    return Promise.resolve(page);
  });
  const response = await enter(request());
  expect(response.status).toBe(401);
  expect(response.headers.get('set-cookie')).toBeNull();
});

test('a mismatched draft identity cannot establish a cookie', async () => {
  const page = await readModelPreviewPage(slug, 'en', grant);
  page.model.slug = 'another';
  vi.mocked(readModelPreviewPage).mockResolvedValue(page);
  expect((await enter(request())).status).toBe(401);
});

test('loopback development retains HttpOnly and SameSite while omitting Secure', async () => {
  vi.stubEnv('ONEASTER_APP_ORIGIN', 'http://127.0.0.1:4191');
  const response = await enter(request());
  expect(response.status).toBe(303);
  expect(response.headers.get('set-cookie')).not.toContain('Secure');
  expect(response.headers.get('set-cookie')).toContain('HttpOnly');
});

test('same-origin POST revokes the grant and clears local access', async () => {
  setCookie(grant);
  const response = await exit(exitRequest());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ exited: true, revoked: true });
  expect(revokePreviewGrant).toHaveBeenCalledWith(grant, 'en');
  expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
  privacy(response);
});

test.each(['https://evil.example', 'null', ''])(
  'cross-origin exit %s cannot revoke or clear a session',
  async (origin) => {
    setCookie(grant);
    const response = await exit(exitRequest(origin));
    expect(response.status).toBe(403);
    expect(revokePreviewGrant).not.toHaveBeenCalled();
    expect(response.headers.get('set-cookie')).toBeNull();
  },
);

test('CMS downtime clears the cookie without falsely confirming server revocation', async () => {
  setCookie(grant);
  vi.mocked(revokePreviewGrant).mockRejectedValue(new ContentReadError('unavailable'));
  const response = await exit(exitRequest());
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    exited: true,
    revoked: false,
    error: 'preview_revocation_unconfirmed',
  });
  expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
  privacy(response);
  setCookie();
  const repeated = await exit(exitRequest());
  expect(await repeated.json()).toEqual({ exited: true, revoked: false });
  expect(revokePreviewGrant).toHaveBeenCalledTimes(1);
});

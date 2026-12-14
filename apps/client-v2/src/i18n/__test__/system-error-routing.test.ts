import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError } from '../../lib/content/server';
import { getInterfaceLanguages } from '../server';
import proxy from '../../proxy';

vi.mock('../server', () => ({ getInterfaceLanguages: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.mocked(getInterfaceLanguages)
    .mockReset()
    .mockRejectedValue(new ContentReadError('unavailable'));
});

test.each(['not-found', 'unavailable', 'configuration', 'invalid-response'] as const)(
  'regression: a %s CMS publication keeps the requested page route',
  async (reason) => {
    vi.mocked(getInterfaceLanguages).mockRejectedValue(new ContentReadError(reason));
    const response = await proxy(
      new NextRequest('https://oneaster.test/ar/models?query=example', {
        headers: { accept: 'text/html' },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('x-middleware-rewrite')).toBeNull();
    expect(response.headers.get('x-middleware-request-x-next-intl-locale')).toBe('ar');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('location')).toBeNull();
  },
);

test('the standalone 404 preview works without fetching a CMS publication or trusting inbound error headers', async () => {
  const response = await proxy(
    new NextRequest('https://oneaster.test/404?locale=zh', {
      headers: { 'x-oneaster-error-locale': 'ar', 'x-oneaster-error-status': '503' },
    }),
  );
  expect(response.status).toBe(404);
  expect(response.headers.get('x-middleware-rewrite')).toBe('https://oneaster.test/site-error');
  expect(response.headers.get('x-middleware-request-x-oneaster-error-locale')).toBe('zh');
  expect(response.headers.get('x-middleware-request-x-oneaster-error-status')).toBe('404');
  expect(getInterfaceLanguages).not.toHaveBeenCalled();
});

test('render-time recovery returns a no-store 503 and a verified local retry address without CMS reads', async () => {
  const query = new URLSearchParams({
    locale: 'zh',
    status: '503',
    retry: '/zh/models/image-model?catalog=%2Fmodels&_rsc=temporary',
  });
  const response = await proxy(new NextRequest(`https://oneaster.test/site-error?${query}`));
  expect(response.status).toBe(503);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  expect(response.headers.get('x-middleware-request-x-oneaster-error-retry')).toBe(
    '/zh/models/image-model?catalog=%2Fmodels',
  );
  expect(getInterfaceLanguages).not.toHaveBeenCalled();
});

test('external retry URLs and inbound retry headers cannot redirect recovery actions', async () => {
  const response = await proxy(
    new NextRequest('https://oneaster.test/site-error?retry=https%3A%2F%2Fother.test%2Fen', {
      headers: { 'x-oneaster-error-retry': '/en/console' },
    }),
  );
  expect(response.headers.get('x-middleware-request-x-oneaster-error-retry')).toBeNull();
  expect(response.headers.get('location')).toBeNull();
});

test('CMS failures during client navigation keep the requested page', async () => {
  const response = await proxy(
    new NextRequest('https://oneaster.test/models', {
      headers: { accept: 'text/x-component', rsc: '1' },
    }),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('x-middleware-rewrite')).toBe('https://oneaster.test/en/models');
  expect(response.headers.get('x-middleware-request-x-next-intl-locale')).toBe('en');
});

test('server actions retain a machine-readable service error during a publication outage', async () => {
  const response = await proxy(
    new NextRequest('https://oneaster.test/login', {
      method: 'POST',
      headers: { accept: 'text/html' },
    }),
  );
  expect(response.status).toBe(503);
  expect(response.headers.get('x-middleware-rewrite')).toBeNull();
  expect(await response.json()).toEqual({ error: 'Published content is unavailable' });
});

test('regression: a CMS outage continues normal page routing instead of rewriting to 503', async () => {
  const response = await proxy(
    new NextRequest('https://oneaster.test/', { headers: { accept: 'text/html' } }),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('x-middleware-rewrite')).toBe('https://oneaster.test/en');
  expect(response.headers.get('x-middleware-request-x-next-intl-locale')).toBe('en');
  expect(response.headers.get('location')).toBeNull();
});

test('regression: a preview POST during a CMS outage retains all privacy response headers', async () => {
  const request = new NextRequest('https://oneaster.test/models/private-model', {
    method: 'POST',
  });
  request.cookies.set('oneaster.content-preview', 'opaque-preview-cookie');
  const response = await proxy(request);
  expect(response.status).toBe(503);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
});

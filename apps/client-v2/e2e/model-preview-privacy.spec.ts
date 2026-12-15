import { test, expect } from './support/browser-fixture';
import { PREVIEW_COOKIE } from '../src/modules/model-content';
import { modelSlug, modelName } from './support/content-publication';

test('model preview cookies keep actual SSR and API responses private without breaking public rendering', async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Test base URL is required');
  await context.addCookies([
    {
      name: PREVIEW_COOKIE,
      value: 'invalid-preview-token',
      url: baseURL,
      httpOnly: true,
      sameSite: 'Lax',
      secure: true,
    },
  ]);
  const response = await page.goto(`/models/${modelSlug}`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${modelName} API`);
  const headers = response?.headers();
  expect(headers?.['cache-control']).toContain('no-store');
  expect(headers?.['cache-control']).toContain('private');
  expect(headers?.['x-robots-tag']).toBe('noindex, nofollow');
  expect(headers?.['referrer-policy']).toBe('no-referrer');
  expect(headers?.vary).toMatch(/(?:^|,)\s*rsc(?:,|$)/i);
  const invalid = await page.request.get(
    '/api/content-preview?slug=sample-model&locale=en&grant=invalid-preview-grant&unexpected=1',
  );
  expect(invalid.status()).toBe(401);
  expect(invalid.headers()['referrer-policy']).toBe('no-referrer');
  expect(invalid.headers()['cache-control']).toBe('private, no-store');
  expect(invalid.headers()['x-robots-tag']).toBe('noindex, nofollow');
  expect(await invalid.json()).toEqual({ error: 'invalid_preview' });
  expect(invalid.headers()['set-cookie']).toBeUndefined();
  await context.clearCookies({ name: PREVIEW_COOKIE });
  const published = await page.goto(`/models/${modelSlug}`);
  expect(published?.status()).toBe(200);
  expect(published?.headers()['x-robots-tag']).toBeUndefined();
});

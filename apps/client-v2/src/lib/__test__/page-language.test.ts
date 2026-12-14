import { afterEach, expect, test, vi } from 'vitest';
import { fetchPageApi } from '../page-language';

afterEach(() => {
  document.documentElement.lang = '';
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

test('API fetch uses the current page language and preserves other headers', async () => {
  document.documentElement.lang = 'sv-SE';
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetcher);
  await fetchPageApi('/api/auth/site-status', {
    headers: { 'X-OneAster-Owner': '7', 'Accept-Language': 'en' },
  });
  const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
  expect(headers.get('accept-language')).toBe('sv-SE');
  expect(headers.get('x-oneaster-owner')).toBe('7');
});

test('API fetch uses the page locale instead of the HTML language alias', async () => {
  window.history.replaceState(null, '', '/zh/models');
  document.documentElement.lang = 'zh-CN';
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetcher);
  await fetchPageApi('/api/auth/site-status');
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('accept-language')).toBe('zh');
});

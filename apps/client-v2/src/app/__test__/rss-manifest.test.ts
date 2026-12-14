import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createBlogCatalog, createBlogSummary } from '../../modules/blog/testing';
import { configureContentTransport } from '../../lib/testing/configure-content-transport';
import { GET } from '../blog/rss.xml/route';
import manifest from '../manifest';

vi.mock('../../i18n/server', () => ({
  getPageInterface: async () => ({
    messages: (await import('../../i18n/testing/messages')).testMessages.en,
  }),
}));
configureContentTransport();

beforeEach(() => {
  vi.stubEnv('ONEASTER_SITE_ORIGIN', 'https://oneaster.test');
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example.test');
});

afterEach(() => vi.unstubAllEnvs());

test('blog RSS works within the CMS pagination limit and publishes canonical escaped RSS', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation((input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    expect(url.pathname).toBe('/v1/public/blog');
    expect(url.searchParams.get('locale')).toBe('en');
    expect(url.searchParams.get('page')).toBe('1');
    const pageSize = Number(url.searchParams.get('pageSize'));
    if (pageSize > 48 || pageSize < 1) return Promise.resolve(new Response(null, { status: 400 }));
    const post = createBlogSummary(1, {
      title: 'API & Routing <Guide>',
      slug: 'api-routing-guide',
      summary: 'Fast "unified" gateway',
      cover: null,
    });
    return Promise.resolve(
      Response.json({
        contractVersion: 'oneaster-public.v3',
        locale: 'en',
        revision: '1'.repeat(64),
        data: createBlogCatalog([post], { pageSize }),
      }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const response = await GET();
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('application/rss+xml');
  const xml = await response.text();
  expect(xml).toContain('<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">');
  expect(xml).toContain('href="https://oneaster.test/blog/rss.xml"');
  expect(xml).toContain('API &amp; Routing &lt;Guide&gt;');
  expect(xml).toContain('Fast &quot;unified&quot; gateway');
  expect(xml).toContain('https://oneaster.test/blog/api-routing-guide');
});

test('blog RSS feed fails closed with 503 when origin is missing or CMS is unavailable', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 })),
  );
  expect((await GET()).status).toBe(503);
  vi.stubEnv('ONEASTER_SITE_ORIGIN', '');
  expect((await GET()).status).toBe(503);
});

test('web app manifest declares OneAster metadata and icons', () => {
  const value = manifest();
  expect(value.name).toBe('OneAster');
  expect(value.start_url).toBe('/');
  expect(value.icons?.length).toBeGreaterThan(0);
});

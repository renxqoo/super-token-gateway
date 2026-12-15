import { localizedPath } from '../src/lib/localized-path';
import { expect, test } from './support/auth-fixture';
import { localeRegistry } from '../src/i18n/locale-registry';
import { modelName, modelSummary, contentLocales } from './support/content-publication';
import { testMessages } from '../src/i18n/testing/messages';

function expectedSiteOrigin() {
  return new URL(process.env.ONEASTER_SITE_ORIGIN ?? 'https://oneaster.test').origin;
}

test('public SSR exposes localized content and only configured canonical translation URLs', async ({
  browser,
  baseURL,
  watchStylesheets,
}) => {
  if (!baseURL) throw new Error('Test base URL is required');
  const origin = expectedSiteOrigin();
  const context = await browser.newContext({ javaScriptEnabled: false, ignoreHTTPSErrors: false });
  watchStylesheets(context);
  try {
    const page = await context.newPage();
    for (const locale of ['en', 'zh'] as const) {
      const response = await page.goto(
        `${baseURL}${localizedPath(locale, '/models/minimax-m3-1-flash')}`,
      );
      expect(response?.status()).toBe(200);
      await expect(page.locator('html')).toHaveAttribute('lang', localeRegistry[locale].htmlLang);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${modelName} API`);
      await expect(page.getByText(modelSummary[locale], { exact: true })).toBeVisible();
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        'href',
        `${origin}${localizedPath(locale, '/models/minimax-m3-1-flash')}`,
      );
      await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(
        contentLocales.length + 1,
      );
      for (const language of ['en', 'zh'] as const)
        await expect(
          page.locator(`link[rel="alternate"][hreflang="${localeRegistry[language].htmlLang}"]`),
        ).toHaveAttribute(
          'href',
          `${origin}${localizedPath(language, '/models/minimax-m3-1-flash')}`,
        );
      await expect(page.locator('link[hreflang="x-default"]')).toHaveAttribute(
        'href',
        `${origin}/models/minimax-m3-1-flash`,
      );
      expect(response?.headers().link ?? '').not.toContain('hreflang');
    }
  } finally {
    await context.close();
  }
});

test('robots blocks all crawling and omits the sitemap directive', async ({ request }) => {
  const response = await request.get('/robots.txt');
  expect(response.status()).toBe(200);
  expect((await response.text()).trim()).toBe('User-Agent: *\nDisallow: /');
});

test('sitemap lists canonical public resources without private or invented URLs', async ({
  request,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Test base URL is required');
  const origin = expectedSiteOrigin();
  const sitemap = await request.get('/sitemap.xml');
  expect(sitemap.status()).toBe(200);
  const xml = await sitemap.text();
  const shards = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  expect(xml).toContain('<sitemapindex ');
  expect(shards.map((shard) => new URL(shard).pathname)).toEqual([
    '/sitemap-pages.xml',
    '/sitemap-model.xml',
    '/sitemap-blog.xml',
  ]);
  expect(new Set(shards).size).toBe(shards.length);
  const urls: string[] = [];
  for (const shard of shards) {
    const target = new URL(shard);
    expect(target.origin).toBe(origin);
    expect(target.pathname).toMatch(/^\/sitemap-(?:pages|model|blog)\.xml$/);
    expect(target.search).toBe('');
    expect(target.hash).toBe('');
    const response = await request.get(target.pathname);
    expect(response.status(), target.pathname).toBe(200);
    const contents = await response.text();
    expect(contents).toContain('<urlset ');
    urls.push(...[...contents.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]));
  }
  expect(urls).toContain(`${origin}/models/minimax-m3-1-flash`);
  expect(urls.some((url) => new URL(url).pathname.includes('/docs'))).toBe(false);
  expect(urls).toContain(`${origin}/ar`);
  expect(new Set(urls).size).toBe(urls.length);
  for (const value of urls) {
    const url = new URL(value);
    const [, locale] = url.pathname.split('/');
    expect(url.origin).toBe(origin);
    if (url.pathname !== '/' && !/^(?:about|models|blog|legal|pricing)$/.test(locale)) {
      expect(Object.hasOwn(localeRegistry, locale)).toBe(true);
      expect(locale).not.toBe('en');
    }
    expect(url.pathname).not.toMatch(/\/(?:console|login|register)(?:\/|$)/);
    expect(url.search).toBe('');
    expect(url.hash).toBe('');
  }
});

test('auth and console metadata prohibit indexing while missing public resources return 404', async ({
  page,
}) => {
  for (const path of ['/login', '/zh/register', '/console', '/console/keys']) {
    const response = await page.request.get(path);
    expect(response.status()).toBe(200);
    expect(await response.text()).toMatch(/name="robots" content="[^"]*noindex/);
  }
  for (const path of ['/models/not-a-model', '/unknown-page', '/xx/models']) {
    const response = await page.request.get(path);
    expect(response.status(), path).toBe(404);
    expect(new URL(response.url()).pathname).not.toBe('/');
  }
  const model = await page.goto('/models/minimax-m3-1-flash');
  expect(model?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${modelName} API`);
});

test('explicit locale URLs override cookies and all public internal links retain their locale', async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Test base URL is required');
  await context.addCookies([{ name: 'oneaster.locale', value: 'ar', url: baseURL }]);
  await page.goto('/models?task=chat');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect
    .poll(
      async () =>
        (await context.cookies()).find((cookie) => cookie.name === 'oneaster.locale')?.value,
    )
    .toBe('en');
  await page.goto('/ar/models?task=chat');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const links = await page
    .locator('a[href^="/"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('href')));
  expect(links.length).toBeGreaterThan(3);
  for (const href of links) expect(href).toMatch(/^\/ar(?:\/|#|\?|$)/);
});

test('language navigation and Router Cache history keep URL, lang, direction, content and preference coherent', async ({
  page,
  context,
}) => {
  await page.goto('/models?task=chat#models');
  const language = page.getByRole('banner').getByRole('combobox');
  await language.selectOption('ar');
  await expect(page).toHaveURL(/\/ar\/models\?task=chat#models$/);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page
    .getByRole('banner')
    .getByRole('link', { name: testMessages.ar.site.homeLabel, exact: true })
    .click();
  await expect(page).toHaveURL(/\/ar$/);
  await language.selectOption('en');
  await expect(page).toHaveURL('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.goBack();
  await expect(page).toHaveURL(/\/ar\/models\?task=chat#models$/);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect
    .poll(
      async () =>
        (await context.cookies()).find((cookie) => cookie.name === 'oneaster.locale')?.value,
    )
    .toBe('ar');
  await page.goForward();
  await expect(page).toHaveURL('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName(
    'One AI API for image, video and LLM models',
  );
  await expect
    .poll(
      async () =>
        (await context.cookies()).find((cookie) => cookie.name === 'oneaster.locale')?.value,
    )
    .toBe('en');
});

test('one failed language RSC request recovers through Next navigation and leaves language controls usable', async ({
  page,
}) => {
  await page.goto('/models?task=chat#models');
  let blocked = false;
  await page.route('**/zh/models**', async (route) => {
    const headers = route.request().headers();
    if (!blocked && headers.rsc === '1') {
      blocked = true;
      await route.abort('failed');
    } else await route.continue();
  });
  await page.getByRole('banner').getByRole('combobox').selectOption('zh');
  await expect(page).toHaveURL(/\/zh\/models\?task=chat#models$/);
  expect(blocked).toBe(true);
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await page.waitForLoadState('networkidle');
  const language = page.getByRole('banner').getByRole('combobox');
  await expect(language).toBeEnabled();
  await language.selectOption('en');
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/models\?task=chat#models$/);
});

test('HTTP-only public rendering never consults the authentication upstream even with a session cookie', async ({
  page,
  context,
  auth,
}) => {
  await auth.login();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.close();
  const before = await auth.control();
  for (const path of ['/', '/models', '/zh/models/minimax-m3-1-flash', '/ar/models?task=chat']) {
    const response = await context.request.get(path);
    expect(response.status()).toBe(200);
  }
  const after = await auth.control();
  expect(after.selfCount).toBe(before.selfCount);
  expect(after.loginCount).toBe(before.loginCount);
});

test('a server-rendered language control cannot lose a selection while its JavaScript is still loading', async ({
  page,
}) => {
  const scripts = Promise.withResolvers<void>();
  await page.route(/\/_next\/static\/.*\.js(?:\?|$)/, async (route) => {
    await scripts.promise;
    await route.continue();
  });
  const language = page.getByRole('banner').getByRole('combobox');
  let selected = false;
  try {
    await page.goto('/models?task=chat#models', { waitUntil: 'commit' });
    await expect(language).toBeVisible();
    if (await language.isEnabled()) {
      await language.selectOption('ar');
      selected = true;
    }
  } finally {
    scripts.resolve();
  }
  if (!selected) await language.selectOption('ar');
  await expect(page).toHaveURL(/\/ar\/models\?task=chat#models$/);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
});

test('legacy English redirects preserve repeated query values and terminate at a stable English address', async ({
  request,
}) => {
  const headers = { 'Accept-Language': 'zh', Cookie: 'oneaster.locale=ar' };
  const query = '?ref=a&ref=b';
  for (const legacy of [
    '/en/models/minimax-m3-1-flash',
    '/en/models/minimax-m3-1-flash/',
    '/EN/models/minimax-m3-1-flash',
    '/%65n/models/minimax-m3-1-flash',
  ]) {
    const old = await request.get(`${legacy}${query}`, { maxRedirects: 0, headers });
    expect(old.status(), legacy).toBe(308);
    const target = new URL(old.headers().location, old.url());
    expect(target.origin).toBe(new URL(old.url()).origin);
    expect(target.pathname + target.search, legacy).toBe(`/models/minimax-m3-1-flash${query}`);
  }
  const page = await request.get(`/models/minimax-m3-1-flash${query}`, {
    maxRedirects: 0,
    headers,
  });
  expect(page.status()).toBe(200);
  expect(await page.text()).toContain('<html lang="en"');
});

test('homepage publishes organization data and links to the CMS About page without listing blog posts', async ({
  page,
}) => {
  await page.goto('/');
  const json = JSON.parse(
    (await page.locator('script[type="application/ld+json"]').textContent()) ?? '',
  );
  expect(json['@graph']).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        '@type': 'WebSite',
        url: `${expectedSiteOrigin()}/`,
        inLanguage: 'en',
      }),
      expect.objectContaining({ '@type': 'Organization', name: 'OneAster' }),
    ]),
  );
  await expect(
    page.getByRole('main').getByRole('heading', { name: 'Blog', exact: true }),
  ).toHaveCount(0);
  await page.getByRole('contentinfo').getByRole('link', { name: 'About us' }).click();
  await expect(page).toHaveURL('/about');
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: 'About us at OneAster',
    }),
  ).toBeVisible();
  await expect(page).toHaveTitle('About us at OneAster');
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    'content',
    'Meet the OneAster team',
  );
  await expect(page.getByRole('article')).toContainText('Our published story');
});

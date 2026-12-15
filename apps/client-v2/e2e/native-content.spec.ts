import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './support/browser-fixture';
import { signInForTest } from './support/login-auth-test-user';
import { controlAuthTest } from './support/auth-control';

const siteOrigin = process.env.ONEASTER_SITE_ORIGIN ?? 'https://oneaster.test';

function readModelDestinations(links: Element[]) {
  return links.map((link) => link.getAttribute('href'));
}

function readStarterRowSizes(items: Element[]) {
  const rows = Map.groupBy(items, (item) => item.getBoundingClientRect().top);
  return [...rows.values()].map((row) => row.length);
}

test.describe.serial('published native CMS content', () => {
  test.beforeEach(async ({ request }) => {
    await control(request, { reset: true });
  });

  test('switching between eight and two starter cards keeps the hero and category tabs still', async ({
    page,
    request,
  }) => {
    await control(request, { twoRowStarters: true });
    try {
      await page.setViewportSize({ width: 1440, height: 1080 });
      await page.goto('/');
      const dock = page.locator('#starter-models:visible');
      const tabs = dock.getByRole('tab');
      const cards = dock.getByRole('listitem');
      await expect(cards).toHaveCount(8);
      await expect(dock.locator('dd').first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const title = page.getByRole('heading', { level: 1 });
      const hero = page.getByRole('region').filter({ has: title });
      await expect(hero).toBeVisible();
      await expect(tabs).toHaveCount(4);
      const positions = async () => {
        const items = [hero, title, ...(await tabs.all()), cards.first()];
        return Promise.all(items.map((item) => item.boundingBox()));
      };
      const baseline = await positions();
      expect(await cards.evaluateAll(readStarterRowSizes)).toEqual([3, 3, 2]);
      const audio = tabs.filter({ hasText: 'Audio' });
      await audio.click();
      await expect(audio).toHaveAttribute('aria-selected', 'true');
      expect(await dock.locator('[data-starter-model]:visible').count()).toBe(2);
      await expect(cards).toHaveCount(2);
      expect(await positions()).toEqual(baseline);
      await audio.press('Home');
      const text = dock.getByRole('tab', { name: 'Text' });
      await expect(text).toBeFocused();
      await text.press('Enter');
      await expect(text).toHaveAttribute('aria-selected', 'true');
      expect(await dock.locator('[data-starter-model]:visible').count()).toBe(8);
      await expect(cards).toHaveCount(8);
      expect(await positions()).toEqual(baseline);
    } finally {
      await control(request, { reset: true });
    }
  });

  test('a short starter group on a scrolled tablet keeps the background in place without empty card rows', async ({
    page,
    request,
  }) => {
    await control(request, { twoRowStarters: true, heroBackground: true });
    try {
      await page.setViewportSize({ width: 820, height: 1000 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto('/');
      const dock = page.locator('#starter-models:visible');
      const cards = dock.getByRole('listitem');
      await expect(cards).toHaveCount(8);
      await expect(dock.locator('dd').first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.mouse.wheel(0, 200);
      await page.waitForFunction(() => window.scrollY === 200);
      const background = page.locator('section[aria-labelledby="home-title"] img[src$="0304"]');
      await expect(background).toBeVisible();
      const tabs = dock.getByRole('tablist');
      const start = await tabs.boundingBox();
      const image = await background.boundingBox();
      await dock.getByRole('tab', { name: 'Audio' }).click();
      await expect(cards).toHaveCount(2);
      expect(await tabs.boundingBox()).toEqual(start);
      expect(await background.boundingBox()).toEqual(image);
      const section = await dock.boundingBox();
      const card = await cards.last().boundingBox();
      if (!section || !card) throw new Error('Missing audio starter cards');
      const space = section.y + section.height - (card.y + card.height);
      expect(space).toBeGreaterThanOrEqual(0);
      expect(space).toBeLessThan(card.height);
    } finally {
      await control(request, { reset: true });
    }
  });

  test('model navigation shows published content while Core is slow and then replaces loading with real prices', async ({
    page,
    request,
  }) => {
    const credentials = { username: 'e2e-model-navigation', password: 'local-browser-password' };
    await controlAuthTest(request, credentials, { publicQuotesDelayed: true });
    try {
      await page.goto('/');
      const link = page
        .getByRole('contentinfo')
        .locator('a[href="/models/minimax-m3-1-flash"]')
        .first();
      const startedAt = performance.now();
      await link.click();
      await expect(page.locator('main[aria-busy="true"]')).toBeVisible();
      const publishedContentMs = performance.now() - startedAt;
      await expect(
        page.getByRole('heading', { level: 1, name: 'MiniMax M3.1 Flash API', exact: true }),
      ).toBeVisible();
      await expect(page.locator('#pricing').getByRole('table')).toBeVisible();
      await expect(page.locator('main[aria-busy="true"]')).toHaveCount(0);
      await test.info().attach('model-navigation-timing', {
        body: JSON.stringify({
          publishedContentMs,
          completeMs: performance.now() - startedAt,
          fixtureCoreDelayMs: 2000,
        }),
        contentType: 'application/json',
      });
    } finally {
      await controlAuthTest(request, credentials, { publicQuotesDelayed: false });
    }
  });

  test('regression: homepage body and hero share one CMS read per SSR request without retaining completed publications', async ({
    request,
  }) => {
    for (const expected of [1, 2]) {
      const response = await request.get('/');
      expect(response.status()).toBe(200);
      const html = await response.text();
      expect(html).toContain('id="home-title"');
      expect(html).not.toContain('\\"billing\\":{');
      expect(html).not.toContain('\\"playground\\":{');
      const metrics = await request.post('/__content-control', { data: {} });
      expect(metrics.ok()).toBe(true);
      expect(await metrics.json()).toMatchObject({
        homeReadCount: expected,
        interfaceReadCount: expected,
      });
    }
  });

  {
    const locale = 'ar-SA';
    test('the Chinese alias hydrates consistently when browser and page languages differ', async ({
      browser,
      baseURL,
      request,
      watchStylesheets,
    }) => {
      await control(request, { chineseAlias: true });
      const context = await browser.newContext({ locale, baseURL });
      watchStylesheets(context);
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('crash', () => errors.push('Browser renderer crashed'));
      const hydration = Promise.withResolvers<void>();
      await page.route(/\/_next\/.*\.js(?:\?.*)?$/, async (route) => {
        await hydration.promise;
        await route.continue();
      });
      try {
        await page.goto('/cn', { waitUntil: 'commit' });
        const table = page.locator('#starter-models:visible');
        const titles = table.getByRole('heading', { level: 3 });
        const links = table.locator('[data-starter-model] a');
        async function expectPublishedPrices() {
          await expect(table).toHaveCount(1);
          for (const slug of ['minimax-m3-1-flash', 'demo-orion-text-v1']) {
            const amounts = table.locator(`[data-starter-model="${slug}"] dd bdi[dir=ltr]`);
            await expect(amounts).toHaveText(
              slug === 'demo-orion-text-v1' ? ['100', '200', '200', '400'] : ['100', '200'],
            );
            for (const amount of await amounts.all()) await expect(amount).toBeVisible();
          }
          await expect(table).toContainText('积分 / 1M');
        }
        await expect(table).toHaveCount(1);
        await expect(titles).toHaveText(['MiniMax M3.1 Flash', 'Local Demo Orion']);
        const serverTitle = await page.locator('#home-title:visible').textContent();
        const serverModels = await titles.allTextContents();
        const serverLinks = await links.evaluateAll(readModelDestinations);
        expect(serverLinks).toEqual([
          '/cn/models/minimax-m3-1-flash',
          '/cn/models/demo-orion-text-v1',
          '/cn/models/media-image-v1',
          '/cn/models/media-video-v1',
          '/cn/models/media-seedance25-v1',
          '/cn/models/media-music-v1',
          '/cn/models/media-asr-v1',
        ]);
        hydration.resolve();
        await page.unrouteAll({ behavior: 'wait' });
        await expect(page.locator('#home-title:visible')).toBeVisible();
        expect(await page.locator('#home-title:visible').textContent(), locale).toBe(serverTitle);
        await expect(titles).toHaveText(serverModels);
        expect(await links.evaluateAll(readModelDestinations)).toEqual(serverLinks);
        await expectPublishedPrices();
        const hydratedText = await table.textContent();
        await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
        await expect(page.getByRole('banner').getByRole('combobox')).toHaveValue('cn');
        await expect(table.locator('[data-starter-model] a').first()).toHaveAttribute(
          'href',
          /^\/cn\/models\//,
        );
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('#home-title:visible')).toBeVisible();
        await expectPublishedPrices();
        await expect(titles).toHaveText(serverModels);
        expect(await links.evaluateAll(readModelDestinations)).toEqual(serverLinks);
        expect(await table.textContent(), locale).toBe(hydratedText);
        expect(errors, locale).toEqual([]);
      } finally {
        hydration.resolve();
        await page.unrouteAll({ behavior: 'wait' });
        await context.close();
      }
    });
  }

  test('SSR serves the published translated body and metadata without model ID or price substitution', async ({
    request,
  }) => {
    const response = await request.get('/zh/models/demo-orion-text-v1');
    expect(response.status()).toBe(200);
    const html = await response.text();
    expect(html).toMatch(/<p\b[^>]*>本地接口联调示例，不代表真实模型规格或评测。<\/p>/);
    expect(html).toContain('demo/orion.text-v1');
    expect(html).toContain('这是真实模型吗？');
    expect(html).toContain(`href="${siteOrigin}/zh/models/demo-orion-text-v1"`);
    expect(html).toMatch(/hreflang="en"/i);
    expect(html).toMatch(/hreflang="zh-CN"/i);
    expect(html).not.toMatch(/hreflang="ja"/i);
    expect(html).not.toContain('href="/zh/models/gpt-4.1"');
  });

  test('cn public pages expose Chinese hreflang tags while keeping cn canonical paths', async ({
    request,
  }) => {
    await control(request, { chineseAlias: true });
    for (const path of ['/cn', '/cn/models', '/cn/models/demo-orion-text-v1']) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(200);
      const html = await response.text();
      expect(html, path).toMatch(/hreflang="zh-CN"/i);
      expect(html, path).not.toMatch(/hreflang="cn"/i);
      expect(html, path).toContain(`rel="canonical" href="${siteOrigin}${path}"`);
    }
  });

  test('a missing translation or draft fact stays 404 and never falls back to English or demo models', async ({
    request,
  }) => {
    expect((await request.get('/models/demo-lyra-text-v1')).status()).toBe(200);
    for (const path of [
      '/zh/models/demo-lyra-text-v1',
      '/models/demo-private-text-v1',
      '/zh/models/demo-private-text-v1',
    ]) {
      const response = await request.get(path);
      expect(response.status()).toBe(404);
      expect(await response.text()).not.toContain('用于验证独立翻译发布与服务端输出。');
    }
  });

  test('catalog and homepage expose only published CMS model links', async ({ page }) => {
    await page.goto('/zh/models');
    await expect(page.getByRole('heading', { name: 'Local Demo Orion' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'MiniMax M3.1 Flash' })).toBeVisible();
    await expect(page.getByText('Local Demo Lyra', { exact: true })).toHaveCount(0);
    await expect(page.locator('a[href*="gpt-4.1"]')).toHaveCount(0);
    await page.goto('/zh');
    const featured = page.locator('#starter-models');
    await expect(featured.getByRole('heading', { name: 'Local Demo Orion' })).toBeVisible();
    await expect(featured.locator('[data-starter-model="demo-orion-text-v1"]')).toHaveCount(1);
    await expect(
      featured
        .getByRole('link')
        .filter({ has: page.getByRole('heading', { name: 'Local Demo Orion', exact: true }) }),
    ).toHaveAttribute('href', '/zh/models/demo-orion-text-v1');
    for (const slug of ['minimax-m3-1-flash', 'demo-orion-text-v1']) {
      const card = featured.locator(`[data-starter-model="${slug}"]`);
      await expect(card.locator('dd bdi').first()).toBeVisible();
      await expect(card.locator('dd bdi').last()).toBeVisible();
      await expect(card.locator('dd bdi[dir=ltr]')).toHaveText(
        slug === 'demo-orion-text-v1' ? ['100', '200', '200', '400'] : ['100', '200'],
      );
    }
    await expect(featured.getByText('未公布', { exact: true })).toHaveCount(0);
  });

  test('pilot: a slow pricing directory leaves the first screen usable and no-script visitors can load full real prices', async ({
    browser,
    baseURL,
    request,
    watchStylesheets,
  }) => {
    expect((await request.get('/')).status()).toBe(200);
    await control(request, { modelsDelayed: true });
    const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
    watchStylesheets(context);
    try {
      const page = await context.newPage();
      const start = performance.now();
      await page.goto('/', { waitUntil: 'commit' });
      await expect(page.locator('#home-title')).toBeVisible();
      const loadingHero = page.locator('section[aria-labelledby="home-title"]');
      await expect(loadingHero).toBeVisible();
      await expect(loadingHero.locator('video')).toHaveCount(0);
      await expect(loadingHero.locator('img[src*="alpine-hero"]')).toHaveCount(0);
      const firstScreenMilliseconds = performance.now() - start;
      await test.info().attach('pricing-first-screen.json', {
        body: JSON.stringify({ firstScreenMilliseconds, directoryDelayMilliseconds: 2000 }),
        contentType: 'application/json',
      });
      expect(firstScreenMilliseconds).toBeLessThan(1500);
      await expect(
        page
          .locator('#starter-models')
          .getByRole('heading', { name: 'MiniMax M3.1 Flash', exact: true }),
      ).toBeVisible();
      const nativeCard = page.locator('[data-starter-model="minimax-m3-1-flash"]:visible');
      await expect(nativeCard.getByRole('link')).toHaveAttribute(
        'href',
        '/models/minimax-m3-1-flash',
      );
      await expect(nativeCard.getByRole('status')).toBeVisible();
      await expect(nativeCard.locator('dd')).toHaveCount(0);
      await expect(nativeCard).not.toContainText('No public Core quote is published');
      await page.goto('/?pricing=full#pricing');
      await expect(page).toHaveURL(/^https?:\/\/[^/]+\/pricing\?pricing=full#model-rates$/);
      await expect(page.locator('#model-rates table').first()).toBeVisible();
      await expect(page.locator('#model-rates')).toContainText('$1.00 / $2.00');
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        'href',
        `${siteOrigin}/pricing`,
      );
    } finally {
      await context.close();
    }
  });

  test('pilot: complete pricing avoids an invisible streamed table for no-script visitors', async ({
    browser,
    baseURL,
    request,
    watchStylesheets,
  }) => {
    expect((await request.get('/pricing')).status()).toBe(200);
    await control(request, { modelsDelayed: true });
    const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
    watchStylesheets(context);
    try {
      const page = await context.newPage();
      await page.goto('/pricing?pricing=full#model-rates');
      const rates = page.locator('#model-rates');
      await expect(rates.locator('table').first()).toBeVisible();
      await expect(rates).toContainText('MiniMax M3.1 Flash');
      await expect(rates).toContainText('$1.00 / $2.00');
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        'href',
        `${siteOrigin}/pricing`,
      );
      await page.goto('/pricing');
      const complete = rates.getByRole('link', { name: 'Browse all model rates', exact: true });
      await expect(complete).toBeVisible();
      await expect(complete).toHaveAttribute('href', '/pricing?pricing=full#model-rates');
      await complete.click();
      await expect(rates.locator('table').first()).toBeVisible();
      await expect(rates).toContainText('$1.00 / $2.00');
    } finally {
      await context.close();
    }
  });

  test('sitemap alternates reflect the actual language publications and omit missing translations', async ({
    request,
  }) => {
    await control(request, { chineseAlias: true });
    const response = await request.get('/sitemap.xml');
    expect(response.status()).toBe(200);
    const index = await response.text();
    const shards = [...index.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]);
    expect(shards).toHaveLength(3);
    const documents: string[] = [];
    for (const shard of shards) {
      expect(new URL(shard).origin).toBe(siteOrigin);
      const part = await request.get(new URL(shard).pathname);
      expect(part.status()).toBe(200);
      documents.push(await part.text());
    }
    const xml = documents.join('');
    expect(xml).toContain(`${siteOrigin}/zh/models/demo-orion-text-v1`);
    expect(xml).toContain(`${siteOrigin}/models/demo-lyra-text-v1`);
    expect(xml).not.toContain('/zh/models/demo-lyra-text-v1');
    expect(xml).not.toContain('demo-private-text-v1');
    expect(xml).not.toContain('/ja/');
    expect(xml).not.toContain(`${siteOrigin}/en/docs/getting-started`);
    expect(xml).not.toContain(`<loc>${siteOrigin}/docs</loc>`);
    expect(xml).not.toContain('gpt-4.1');
    expect(xml).toContain(`hreflang="zh-CN" href="${siteOrigin}/cn/models/demo-orion-text-v1"`);
    expect(xml).not.toContain('hreflang="cn"');
  });

  test('a newly enabled language is consumed without rebuilding the client', async ({
    request,
    page,
  }) => {
    await control(request, { british: true });
    const response = await request.get('/en-GB/models/demo-orion-text-v1');
    expect(response.status()).toBe(200);
    expect(await response.text()).toContain('British English model publication.');
    await page.goto('/en-GB');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-GB');
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `${siteOrigin}/en-GB`,
    );
    expect(await page.locator('body').textContent()).toContain(
      'OneAster British English publication',
    );
  });

  test('language selection uses a published target and falls back to the target catalog only when the translation is absent', async ({
    page,
  }) => {
    await page.goto('/models/demo-lyra-text-v1');
    await page.getByRole('combobox', { name: 'Language', exact: true }).first().selectOption('zh');
    await expect(page).toHaveURL(/\/zh\/models$/);
    await expect(page.getByRole('heading', { name: 'Local Demo Orion' })).toBeVisible();
    await page.goto('/models/demo-orion-text-v1');
    await page.getByRole('combobox', { name: 'Language', exact: true }).first().selectOption('zh');
    await expect(page).toHaveURL(/\/zh\/models\/demo-orion-text-v1$/);
    await expect(
      page.getByText('本地接口联调示例，不代表真实模型规格或评测。', { exact: true }),
    ).toBeVisible();
  });

  test('pilot: unavailable content leaves the page shell visible without fabricated data', async ({
    request,
  }) => {
    await control(request, { unavailable: true });
    for (const path of ['/', '/models']) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(200);
      const html = await response.text();
      expect(html).toContain('id="site-header"');
      expect(html).toContain('id="main"');
      expect(html).not.toContain('href="/models/gpt-4.1"');
      expect(html).not.toContain('Local Demo Orion');
      expect(html).not.toContain('Make your first OneAster text request.');
    }
    const index = await request.get('/sitemap.xml');
    expect(index.status()).toBe(503);
    for (const section of ['pages', 'model', 'blog'])
      expect((await request.get(`/sitemap/${section}.xml`)).status()).toBe(503);
  });

  test('pilot: a stopped publication service keeps pages renderable and recovers from CMS on reload', async ({
    request,
    page,
  }) => {
    await control(request, { publicationUnavailable: true });
    for (const path of [
      '/',
      '/models',
      '/models/demo-orion-text-v1',
      '/login',
      '/register',
      '/ar/models',
    ]) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(200);
      expect(response.headers()['cache-control']).toContain('no-store');
      expect(response.headers()['content-type']).toContain('text/html');
      const html = await response.text();
      expect(html, path).toContain('<main');
      expect(html, path).not.toContain('Local Demo Orion');
      if (path.startsWith('/ar/')) expect(html).toContain('dir="rtl"');
    }
    const unavailable = await page.goto('/models');
    expect(unavailable?.status()).toBe(200);
    await expect(page.locator('#site-header')).toHaveCount(1);
    await expect(page.getByRole('heading', { name: 'Local Demo Orion', exact: true })).toHaveCount(
      0,
    );
    await control(request, { reset: true });
    await page.reload();
    await expect(
      page.getByRole('heading', { name: 'Local Demo Orion', exact: true }),
    ).toBeVisible();
    await expect(page.locator('#site-header option[value="ja"]')).toHaveCount(0);
    await page.goto('/login');
    await expect(page.getByLabel('Username', { exact: true })).toBeEnabled();
    await expect(page.getByLabel('Password', { exact: true })).toBeEnabled();
  });

  test('pilot: CMS outage keeps the current published language and supports switching after recovery', async ({
    request,
    page,
  }) => {
    await page.goto('/zh/models?task=chat#catalog');
    await expect(
      page.getByRole('heading', { name: 'Local Demo Orion', exact: true }),
    ).toBeVisible();
    const language = page.getByRole('banner').getByRole('combobox');
    await expect(language).toBeEnabled();
    await control(request, { publicationUnavailable: true });
    await language.selectOption('en');
    await expect(page.getByText('语言加载失败，请重试。', { exact: true })).toBeVisible();
    await expect(language).toBeEnabled();
    await expect(language).toHaveValue('zh');
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === '/zh/models' && url.search === '?task=chat' && url.hash === '#catalog',
    );
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
    await expect(
      page.getByRole('heading', { name: 'Local Demo Orion', exact: true }),
    ).toBeVisible();
    await expect(page.locator('#site-header option[value="ja"]')).toHaveCount(0);
    await control(request, { reset: true });
    await language.selectOption('en');
    await expect(page).toHaveURL(
      (url) => url.pathname === '/models' && url.search === '?task=chat' && url.hash === '#catalog',
    );
    await expect(page.getByRole('banner').getByRole('combobox')).toHaveValue('en');
  });

  test('pilot: an unpublished homepage withholds curated cards and shows the empty state', async ({
    request,
    page,
  }) => {
    await control(request, { homeUnpublished: true });
    await page.goto('/zh');
    await expect(page.getByRole('heading', { name: '这里还没有内容', exact: true })).toBeVisible();
    const featured = page.locator('#starter-models');
    await expect(featured).toHaveCount(0);
    await expect(page.locator('main [data-starter-model]')).toHaveCount(0);
    await expect(page.locator('#home-title, #home-faq-title')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('One API. Access leading AI models.');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      'content',
      'noindex, nofollow',
    );
  });

  test('pilot: unavailable homepage content exposes retry without published copy or model substitutes', async ({
    request,
    page,
  }) => {
    await control(request, { unavailable: true });
    await page.goto('/zh');
    await expect(
      page.getByRole('heading', { name: '暂时无法加载内容', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: '重新加载', exact: true })).toBeVisible();
    const featured = page.locator('#starter-models');
    await expect(featured).toHaveCount(0);
    await expect(page.locator('main a[href^="/zh/models/"]')).toHaveCount(0);
    await expect(page.locator('#home-title, #home-faq-title')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('Local Demo Orion');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      'content',
      'noindex, nofollow',
    );
  });

  test('pilot: unavailable authentication retains console navigation without exposing private content', async ({
    page,
  }) => {
    const credentials = await signInForTest(page, '/console/keys');
    await expect(page.getByRole('button', { name: 'Create API key', exact: true })).toBeVisible();
    await controlAuthTest(page.request, credentials, { self: 'unavailable' });
    await page.reload();
    await expect(page.locator('#console-sidebar')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create API key', exact: true })).toHaveCount(0);
    await controlAuthTest(page.request, credentials, { self: 'success' });
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Create API key', exact: true })).toBeVisible();
  });

  test('pilot: llms.txt reports unavailable CMS content and recovers without cached output', async ({
    request,
  }) => {
    for (const failure of ['unavailable', 'publicationUnavailable']) {
      try {
        await control(request, { [failure]: true });
        const response = await request.get('/llms.txt', { maxRedirects: 0 });
        expect(response.status()).toBe(503);
        expect(response.headers()['content-type']).toBe('text/plain; charset=utf-8');
        expect(response.headers()['cache-control']).toBe('no-store');
        expect(response.headers().location).toBeUndefined();
      } finally {
        await control(request, { reset: true });
      }
      const recovered = await request.get('/llms.txt', { maxRedirects: 0 });
      expect(recovered.status()).toBe(200);
    }
  });

  test('pilot: favicon.ico remains available when published content is unavailable', async ({
    request,
  }) => {
    await control(request, { publicationUnavailable: true });
    const icon = await request.get('/favicon.ico', { maxRedirects: 0 });
    expect(icon.status()).toBe(200);
    expect(icon.headers()['content-type']).toMatch(/image\/(?:x-icon|vnd.microsoft.icon)/);
    expect([...(await icon.body()).subarray(0, 4)]).toEqual([0, 0, 1, 0]);
    for (const asset of ['/oneaster-logo.svg', '/favicon.svg']) {
      const response = await request.get(asset);
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toContain('image/svg+xml');
      expect(await response.text()).toContain('<svg');
    }
  });
});

async function control(request: APIRequestContext, body: Record<string, boolean>) {
  const result = await request.post('/__content-control', { data: body });
  expect(result.ok()).toBe(true);
}

test('a CMS language absent from frontend bundles renders payment, API connection and key creation text', async ({
  page,
  request,
}) => {
  await control(request, { reset: true, british: true });
  await signInForTest(page);
  await page.goto('/en-GB/console/billing');
  await expect(
    page.getByRole('group', { name: 'CMS published payment amounts', exact: true }),
  ).toBeVisible();
  await page.getByRole('tab', { name: 'Payment history', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Payment orders', exact: true })).toBeVisible();
  await page.goto('/en-GB/console/keys');
  const connection = page.getByRole('region', { name: 'CMS API connection URLs', exact: true });
  await expect(connection.getByRole('textbox', { name: 'OpenAI API', exact: true })).toHaveValue(
    'https://api.oneaster.test/v1',
  );
  await expect(connection.getByRole('link', { name: 'Read the documentation' })).toHaveAttribute(
    'href',
    'https://docs.oneaster.ai/en-GB',
  );
  await page.getByRole('button', { name: 'Create API key', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key', exact: true });
  await expect(form.getByText('CMS allowed models', { exact: true })).toBeVisible();
  await form.getByRole('button', { name: 'Specific models', exact: true }).click();
  await expect(form.getByRole('searchbox', { name: 'CMS model search' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'test/fast', exact: true })).toBeVisible();
  await form.getByRole('checkbox', { name: 'test/fast', exact: true }).check();
  await expect(form.getByRole('checkbox', { name: 'test/fast', exact: true })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
});

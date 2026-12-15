import { expect, test } from './support/browser-fixture';
import { testMessages } from '../src/i18n/testing/messages';
import type { Route } from '@playwright/test';

function agreementRequest(url: URL) {
  return url.pathname === '/zh/legal/terms';
}

function renderedFrames() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

test.describe.configure({ mode: 'serial' });
test.afterEach(async ({ request }) => {
  expect((await request.post('/__content-control', { data: { reset: true } })).ok()).toBe(true);
});

test('an interface without legal links keeps the published English page usable', async ({
  page,
  request,
}) => {
  expect(
    (await request.post('/__content-control', { data: { legalLinksMissing: true } })).ok(),
  ).toBe(true);
  expect((await page.goto('/'))?.status()).toBe(200);
  await expect(page.locator('#home-title')).toBeVisible();
  await expect(page.getByRole('contentinfo').locator('a[href*="/legal/"]')).toHaveCount(0);
});

test('published English agreements include readable SSR text, stable contents and exact SEO', async ({
  page,
  request,
}) => {
  const response = await request.get('/legal/terms');
  expect(response.status()).toBe(200);
  expect(await response.text()).toContain('<article lang="en"');
  await page.goto('/legal/terms');
  await expect(page.getByRole('banner').getByRole('combobox')).toBeEnabled();
  const article = page.locator('article[lang="en"]');
  await expect(article.locator('time')).toHaveAttribute('datetime', '2026-11-09');
  await expect(article.locator('p').last()).not.toBeEmpty();
  const sidebar = page.locator('aside nav');
  await expect(sidebar).toBeVisible();
  const sectionLink = sidebar.getByRole('link').last();
  const sectionId = await sectionLink.getAttribute('href');
  if (!sectionId || !/^#section-\d+$/.test(sectionId)) throw new Error('Missing section target');
  const section = page.locator(sectionId);
  await sectionLink.click();
  expect(new URL(page.url()).hash).toBe(sectionId);
  await expect(section).toBeInViewport();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    /^https?:\/\/[^/]+\/legal\/terms$/,
  );
  await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(2);
  await expect(page.locator('link[rel="alternate"][hreflang="en"]')).toHaveAttribute(
    'href',
    /^https?:\/\/[^/]+\/legal\/terms$/,
  );
  await expect(page.locator('link[rel="alternate"][hreflang="x-default"]')).toHaveAttribute(
    'href',
    /^https?:\/\/[^/]+\/legal\/terms$/,
  );
  await expect(page.locator('meta[name="description"]')).toHaveCount(0);
  await expect(page.locator('meta[property="og:description"]')).toHaveCount(0);
  await expect(page.locator('meta[name="twitter:description"]')).toHaveCount(0);
  await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute(
    'content',
    'index, follow',
  );
});

test('regression: agreement navigation preserves Chinese without an English or empty-shell flash', async ({
  page,
  context,
  request,
}) => {
  test.setTimeout(process.env.ONEASTER_E2E_MODE === 'development' ? 90000 : 45000);
  expect((await request.get('/zh')).ok()).toBe(true);
  await page.goto('/zh');
  await expect(page.getByRole('banner').getByRole('combobox')).toBeEnabled();
  const terms = page
    .getByRole('contentinfo')
    .getByRole('link', { name: 'Terms of Service', exact: true });
  await expect(terms).toHaveAttribute('href', '/zh/legal/terms');
  const shell = await page.evaluateHandle(() => {
    const initialDocument = document;
    const header = document.querySelector('header');
    const footer = document.querySelector('footer');
    const violations = new Set<string>();
    let frame = 0;
    let samples = 0;
    function sample() {
      samples++;
      if (document.documentElement.lang !== 'zh-CN') violations.add('wrong-interface-language');
      for (const element of [header, footer]) {
        if (
          !element?.isConnected ||
          !element.textContent?.trim() ||
          element.getClientRects().length === 0 ||
          getComputedStyle(element).visibility === 'hidden'
        )
          violations.add('shell-disappeared');
      }
      frame = requestAnimationFrame(sample);
    }
    sample();
    return {
      finish() {
        cancelAnimationFrame(frame);
        return { sameDocument: document === initialDocument, samples, violations: [...violations] };
      },
    };
  });
  const { promise: blocked, resolve: release } = Promise.withResolvers<void>();
  let waiting = false;
  const holdAgreement = async (route: Route) => {
    if (route.request().headers().rsc === '1') {
      waiting = true;
      await blocked;
    }
    await route.continue();
  };
  await page.route(agreementRequest, holdAgreement);
  try {
    await terms.click();
    await expect.poll(() => waiting).toBe(true);
    await page.evaluate(renderedFrames);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      '一个 API，连接图像、视频与大语言模型',
    );
    await expect(page.getByRole('banner')).toBeVisible();
    await expect(page.getByRole('contentinfo')).toBeVisible();
  } finally {
    release();
  }
  await expect(page).toHaveURL(/\/zh\/legal\/terms$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Terms of Service');
  await page.unroute(agreementRequest, holdAgreement);
  await expect(page.locator('article')).toHaveAttribute('lang', 'en');
  await expect(page.locator('article')).toHaveAttribute('dir', 'ltr');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    /^https?:\/\/[^/]+\/legal\/terms$/,
  );
  await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(2);
  const refund = page
    .locator('article')
    .getByRole('link', { name: 'Refund Policy', exact: true })
    .first();
  await expect(refund).toHaveAttribute('href', '/zh/legal/refund-policy');
  await refund.click();
  await expect(page).toHaveURL(/\/zh\/legal\/refund-policy$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Refund Policy');
  await page
    .getByRole('banner')
    .getByRole('link', { name: testMessages.zh.site.mainNavigation.models, exact: true })
    .click();
  await expect(page).toHaveURL(/\/zh\/models$/);
  await expect(page.getByRole('searchbox')).toBeEnabled();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Refund Policy');
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Terms of Service');
  await page.goForward();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Refund Policy');
  const observation = await shell.evaluate((state) => state.finish());
  expect(observation.sameDocument).toBe(true);
  expect(observation.samples).toBeGreaterThan(1);
  expect(observation.violations).toEqual([]);
  expect((await context.cookies()).find((cookie) => cookie.name === 'oneaster.locale')?.value).toBe(
    'zh',
  );
  const refreshed = await request.get('/zh/legal/refund-policy');
  expect(refreshed.status()).toBe(200);
  expect(await refreshed.text()).toContain('<html lang="zh-CN"');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page.locator('article')).toHaveAttribute('lang', 'en');
  await page.getByRole('banner').getByRole('combobox').selectOption('ar');
  await expect(page).toHaveURL(/\/ar\/legal\/refund-policy$/);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('article')).toHaveAttribute('lang', 'en');
  await expect(page.locator('article')).toHaveAttribute('dir', 'ltr');
  await expect(page.getByRole('banner').getByRole('combobox')).toHaveValue('ar');
});

test('malformed publication and upstream outage show unavailable feedback with noindex', async ({
  page,
  request,
}) => {
  for (const data of [{ agreementsMalformed: true }, { reset: true, unavailable: true }]) {
    expect((await request.post('/__content-control', { data })).ok()).toBe(true);
    await page.goto('/legal/terms');
    await expect(
      page.getByRole('region', { name: 'Unable to load this content', exact: true }),
    ).toBeVisible();
    await expect(page.locator('article')).toHaveCount(0);
    await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute('content', /noindex/);
  }
});

test('unpublishing removes the legal page, footer discovery and every sitemap entry', async ({
  page,
  request,
}) => {
  expect(
    (await request.post('/__content-control', { data: { agreementsUnpublished: true } })).ok(),
  ).toBe(true);
  const missing = await page.goto('/legal/terms');
  expect(missing?.status()).toBe(404);
  await expect(
    page.getByRole('heading', { level: 1, name: 'This page could not be found', exact: true }),
  ).toBeVisible();
  await page.goto('/zh');
  await expect(page.getByRole('contentinfo').locator('a[href*="/legal/"]')).toHaveCount(0);
  for (const id of ['pages', 'model', 'blog']) {
    const response = await request.get(`/sitemap/${id}.xml`);
    expect(response.ok()).toBe(true);
    expect(await response.text()).not.toContain('/legal/');
  }
});

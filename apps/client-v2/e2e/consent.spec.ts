import { test, expect } from './support/browser-fixture';
import type { Page } from '@playwright/test';

async function watchTags(page: Page) {
  const requests: string[] = [];
  await page
    .context()
    .route(/^https:\/\/[^/]*(googletagmanager\.com|google-analytics\.com)\//, async (route) => {
      requests.push(route.request().url());
      await route.fulfill({
        contentType: 'application/javascript',
        body: 'document.documentElement.dataset.beforeLoad=JSON.stringify(window.dataLayer?.slice(0,2).map(entry=>Array.from(entry)));document.documentElement.dataset.tagLoaded="yes"',
      });
    });
  return requests;
}

function settings(page: Page) {
  return page.getByRole('button', { name: 'Cookie settings' });
}

test('acceptance starts one container, public navigation records one safe event, withdrawal stops tracking', async ({
  page,
}) => {
  const requests = await watchTags(page);
  await page.goto('/?source=private-value');
  const banner = page.getByRole('complementary', { name: 'Your privacy choices' });
  await expect(banner.getByRole('link', { name: 'Cookie Policy' })).toHaveAttribute(
    'href',
    '/legal/cookie',
  );
  await expect(banner.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute(
    'href',
    '/legal/privacy',
  );
  expect(requests).toEqual([]);
  await banner.getByRole('button', { name: 'Accept all' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-tag-loaded', 'yes');
  const commands = await page.locator('html').getAttribute('data-before-load');
  expect(JSON.parse(commands ?? 'null')).toEqual([
    [
      'consent',
      'default',
      {
        analytics_storage: 'denied',
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied',
      },
    ],
    [
      'consent',
      'update',
      {
        analytics_storage: 'granted',
        ad_storage: 'granted',
        ad_user_data: 'granted',
        ad_personalization: 'granted',
      },
    ],
  ]);
  await expect(banner).toHaveCount(0);
  await page.locator('footer a[href="/pricing"]').first().click();
  await expect(page).toHaveURL(/\/pricing$/);
  const events = () =>
    page.evaluate(() =>
      window.dataLayer?.filter((item) => typeof item === 'object' && item && 'event' in item),
    );
  await expect.poll(events).toEqual([
    { event: 'oneaster_page_view', page: 'home' },
    { event: 'oneaster_page_view', page: 'pricing' },
  ]);
  expect(requests).toEqual(['https://www.googletagmanager.com/gtm.js?id=GTM-TEST1234']);
  await page.evaluate(() => {
    document.cookie = '_ga=abc; Path=/';
    document.cookie = 'oneaster.locale=en; Path=/';
  });
  await settings(page).click();
  await expect(banner).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(settings(page)).toBeFocused();
  await settings(page).click();
  await Promise.all([
    page.waitForEvent('domcontentloaded'),
    banner.getByRole('button', { name: 'Reject all' }).click(),
  ]);
  await expect(settings(page)).toBeVisible();
  expect(await page.evaluate(() => document.cookie)).not.toContain('_ga=');
  expect(await page.evaluate(() => document.cookie)).toContain('oneaster.locale=en');
  expect(await events()).toBeUndefined();
  expect(requests).toHaveLength(1);
});

test('mobile rejection persists across languages and tabs without any tag request', async ({
  page,
  context,
}) => {
  const requests = await watchTags(page);
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto('/zh');
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByRole('button', { name: 'Accept all' })).toBeVisible();
  await page.getByRole('button', { name: '全部拒绝' }).click();
  await expect(second.getByRole('button', { name: 'Accept all' })).toHaveCount(0);
  await page.goto('/');
  await expect(settings(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept all' })).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('GPC overrides saved consent and prevents reactivation', async ({ page }) => {
  const requests = await watchTags(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Accept all' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-tag-loaded', 'yes');
  await page.setExtraHTTPHeaders({ 'Sec-GPC': '1' });
  await page.reload();
  await settings(page).click();
  await expect(page.getByRole('complementary', { name: 'Your privacy choices' })).toContainText(
    'Global Privacy Control',
  );
  await expect(page.getByRole('button', { name: 'Accept all' })).toHaveCount(0);
  expect(requests).toHaveLength(1);
});

test('saved consent is restored on public pages and a transition to registration leaves the container behind', async ({
  page,
}) => {
  const requests = await watchTags(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Accept all' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-tag-loaded', 'yes');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-tag-loaded', 'yes');
  await expect(page.getByRole('button', { name: 'Accept all' })).toHaveCount(0);
  expect(await page.evaluate(() => window.dataLayer)).toContainEqual({
    event: 'oneaster_page_view',
    page: 'home',
  });
  await page.getByRole('banner').getByRole('link', { name: 'Sign up', exact: true }).click();
  await expect(page).toHaveURL(/\/register$/);
  await expect(page.locator('html')).not.toHaveAttribute('data-tag-loaded', 'yes');
  await expect(page.getByRole('main')).toBeVisible();
  expect(await page.evaluate(() => window.dataLayer)).toBeUndefined();
  expect(requests).toHaveLength(2);
});

test('a blocked Google script does not interrupt the page or the settings bar', async ({
  page,
}) => {
  await page.route('https://www.googletagmanager.com/**', (route) => route.abort());
  await page.goto('/');
  const failure = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('googletagmanager.com/gtm.js'),
  );
  await page.getByRole('button', { name: 'Accept all' }).click();
  await failure;
  await expect(page.locator('#home-title')).toBeVisible();
  await settings(page).click();
  await expect(
    page
      .getByRole('complementary', { name: 'Your privacy choices' })
      .getByRole('button', { name: 'Reject all' }),
  ).toBeEnabled();
});

test('a browser privacy opt-out takes precedence in a narrow RTL viewport', async ({ page }) => {
  const requests = await watchTags(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/ar');
  const banner = page.getByRole('complementary', { name: 'خيارات الخصوصية' });
  await expect(banner.getByRole('button', { name: 'رفض الكل' })).toBeInViewport({ ratio: 1 });
  await expect(banner.getByRole('button', { name: 'قبول الكل' })).toBeInViewport({ ratio: 1 });
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'globalPrivacyControl', { value: true }),
  );
  await page.reload();
  await expect(page.getByRole('button', { name: 'إعدادات ملفات تعريف الارتباط' })).toBeVisible();
  await expect(banner).toHaveCount(0);
  expect(requests).toEqual([]);
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
]) {
  test(`cookie controls span the viewport bottom before and after scrolling at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    const bar = page.getByRole('complementary', { name: 'Your privacy choices' });
    await expect(bar).toBeVisible();
    async function checkPosition() {
      await expect
        .poll(() =>
          bar.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return [rect.left, document.body.clientWidth - rect.right, innerHeight - rect.bottom];
          }),
        )
        .toEqual([0, 0, 0]);
      await expect(bar.getByRole('button', { name: 'Reject all' })).toBeInViewport({ ratio: 1 });
      await expect(bar.getByRole('button', { name: 'Accept all' })).toBeInViewport({ ratio: 1 });
    }
    await checkPosition();
    await page.evaluate(() =>
      window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }),
    );
    await expect(page.locator('#footer-wordmark')).toBeInViewport();
    await checkPosition();
    const footerBottom = await page
      .getByRole('contentinfo')
      .evaluate((footer) => footer.getBoundingClientRect().bottom);
    expect(footerBottom).toBeLessThanOrEqual(
      (await bar.evaluate((element) => element.getBoundingClientRect().top)) + 1,
    );
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await bar.getByRole('button', { name: 'Reject all' }).click();
    await expect(bar).toHaveCount(0);
    await settings(page).click();
    await checkPosition();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await bar.getByRole('button', { name: 'Close' }).click();
    await expect(bar).toHaveCount(0);
    await expect(settings(page)).toBeFocused();
  });
}

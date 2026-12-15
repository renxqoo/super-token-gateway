import { localizedPath } from '../src/lib/localized-path';
import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './support/browser-fixture';
import { signInForTest } from './support/login-auth-test-user';

async function control(request: APIRequestContext, data: Record<string, boolean | string | null>) {
  const response = await request.post('/__content-control', { data });
  expect(response.ok()).toBe(true);
}

test.describe.serial('published site announcements', () => {
  test.beforeEach(async ({ request }) => {
    await control(request, { reset: true, announcements: true });
  });
  test.afterEach(async ({ request }) => {
    await control(request, { reset: true });
  });

  test('the next homepage section stays below the fold on a tall desktop with and without an announcement', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 2560, height: 1240 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const band = page.getByRole('complementary', { name: 'Announcements' });
    const hero = page.getByRole('region').filter({ has: page.getByRole('heading', { level: 1 }) });
    await expect(band).toBeVisible();
    await expect(page.locator('#starter-models').getByRole('listitem').first()).toBeVisible();
    const heroBottom = () => hero.evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
    await expect.poll(heroBottom).toBe(1240);
    await band.getByRole('button', { name: 'Close announcements' }).click();
    await expect(band).toHaveCount(0);
    await expect.poll(heroBottom).toBe(1240);
    await expect(page.locator('#starter-models')).toBeInViewport({ ratio: 1 });
  });

  test('clicking the published announcement message opens the console without the banner', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const band = page.getByRole('complementary', { name: 'Announcements' });
    const keys = band.getByRole('link', { name: /Manage keys/ });
    await page.goto('/models');
    await expect(keys).toHaveAttribute('href', '/login?next=%2Fconsole%2Fkeys');
    for (const path of ['/login', '/announcement-regression-missing']) {
      await page.goto(path);
      await expect(band).toBeVisible();
    }
    await signInForTest(page);
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await expect(band).toHaveCount(0);
    await page.goto('/');
    await expect(keys).toHaveAttribute('href', '/console/keys');
    await keys.getByText('Published platform announcement', { exact: true }).click();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console\/keys$/);
    await expect(page.getByRole('heading', { name: 'API keys', level: 1 })).toBeVisible();
    await expect(band).toHaveCount(0);
  });

  test('a published announcement link is displayed without a border', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/models');
    const band = page.getByRole('complementary', { name: 'Announcements' });
    const link = band.getByRole('link', { name: /Manage keys/ });
    await expect(link).toBeVisible();
    await expect(link).toHaveCSS('border-width', '0px');
  });

  test('the close button sits near the right edge on wide LTR and narrow RTL pages', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const [width, locale, name] of [
      [2400, 'en', 'Close announcements'],
      [390, 'ar', 'إغلاق الإعلانات'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(localizedPath(locale, `/models`));
      const close = page.getByRole('button', { name });
      await expect(close).toBeVisible();
      const gap = await close.evaluate((button) => {
        const banner = button.closest('aside');
        if (!banner) throw new Error('Missing announcement landmark');
        return banner.getBoundingClientRect().right - button.getBoundingClientRect().right;
      });
      const inset = expect(gap, `Close button inset on ${locale} at ${width}px`);
      inset.toBeGreaterThanOrEqual(8);
      inset.toBeLessThanOrEqual(32);
    }
  });

  test('an already open empty page activates future content and removes it on expiry', async ({
    page,
    request,
  }) => {
    const now = Date.now();
    await control(request, {
      announcementStartsAt: new Date(now + 8000).toISOString(),
      announcementEndsAt: new Date(now + 16000).toISOString(),
    });
    await page.goto('/');
    const band = page.getByRole('complementary', { name: 'Announcements' });
    await expect(band).toHaveCount(0);
    await expect(band).toBeVisible({ timeout: 12000 });
    await control(request, { announcementsUnavailable: true });
    await expect(band).toHaveCount(0, { timeout: 18000 });
    await expect(page.locator('main')).toBeVisible();
  });
});

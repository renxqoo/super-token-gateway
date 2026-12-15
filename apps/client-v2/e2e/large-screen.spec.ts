import type { Locator, Page } from '@playwright/test';
import { expect, test } from './support/browser-fixture';
import { modelSlug } from './support/content-publication';
import { signInForTest } from './support/login-auth-test-user';

test.use({ viewport: { width: 1920, height: 1080 }, reducedMotion: 'reduce' });

async function measure(locator: Locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate((element) => {
    const { width, height, top, bottom, left } = element.getBoundingClientRect();
    const font = Number.parseFloat(getComputedStyle(element).fontSize);
    return { width, height, top, bottom, left, font };
  });
}

async function checkPageWidth(page: Page) {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth - root.clientWidth;
  });
  expect(overflow).toBe(0);
}

for (const [width, height, scale] of [
  [2560, 1440, 4 / 3],
  [3840, 2160, 2],
] as const) {
  test(`at ${width}px the homepage keeps the 1080p proportions and the menu fits the viewport`, async ({
    page,
  }) => {
    await page.goto('/');
    const header = page.getByRole('banner');
    const title = page.getByRole('heading', { level: 1 });
    const dock = page.locator('#starter-models:visible');
    await expect(header.getByRole('combobox')).toBeEnabled();
    await page.evaluate(() => document.fonts.ready);
    const originalTitle = await measure(title);
    const originalDock = await measure(dock);
    const originalHeader = await measure(header);
    expect(originalHeader.height).toBe(64);
    expect(originalTitle.font).toBe(58);
    await page.setViewportSize({ width, height });
    const bar = await measure(header);
    expect(bar.height).toBeCloseTo(originalHeader.height * scale, 0);
    const heading = await measure(title);
    expect(heading.font).toBeCloseTo(originalTitle.font * scale, 0);
    const cards = await measure(dock);
    expect(cards.width).toBeCloseTo(originalDock.width * scale, 0);
    expect(cards.bottom).toBeLessThanOrEqual(height);
    const hero = page.getByRole('region').filter({ has: title });
    await expect.poll(async () => (await measure(hero)).bottom).toBeCloseTo(height, 0);
    await checkPageWidth(page);
    await header.getByRole('link', { name: 'Models', exact: true }).hover();
    const menu = await measure(page.getByRole('dialog', { name: 'Models menu' }));
    expect(menu.top).toBeCloseTo(bar.bottom, 0);
    expect(menu.left).toBeCloseTo(bar.left, 0);
    expect(menu.width).toBeCloseTo(bar.width, 0);
    expect(menu.bottom).toBeLessThanOrEqual(height);
  });
}

test('the model directory keeps the same margins and heading size relative to a 4K screen', async ({
  page,
}) => {
  await page.goto('/models');
  const title = page.getByRole('heading', { level: 1 });
  const base = await measure(title);
  await page.setViewportSize({ width: 3840, height: 2160 });
  const large = await measure(title);
  expect(large.left).toBeCloseTo(base.left * 2, 0);
  expect(large.font).toBeCloseTo(base.font * 2, 0);
  await checkPageWidth(page);
});

test('the model detail navigation highlights the same section at the same reading position on 4K', async ({
  page,
}) => {
  const integration = page.locator('#integration');
  const link = page.locator('nav a[href="#integration"]');
  for (const scale of [1, 2]) {
    await page.setViewportSize({ width: 1920 * scale, height: 1080 * scale });
    await page.goto(`/models/${modelSlug}`);
    await expect(integration).toBeVisible();
    await expect(page.locator('nav a[href="#studio"]')).toHaveAttribute('aria-current', 'location');
    await page.evaluate(() => document.fonts.ready);
    await integration.evaluate((section) => {
      const top = section.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.12;
      window.scrollTo({ top, behavior: 'instant' });
    });
    expect(Math.abs((await measure(integration)).top - 1080 * scale * 0.12)).toBeLessThanOrEqual(1);
    await expect(link).toHaveAttribute('aria-current', 'location');
  }
});

test('the login form scales on 4K and stays within one screen', async ({ page }) => {
  await page.goto('/login');
  const username = page.locator('input[name="username"]');
  const base = await measure(username);
  await page.setViewportSize({ width: 3840, height: 2160 });
  const large = await measure(username);
  expect(large.width).toBeCloseTo(base.width * 2, 0);
  await expect(username).toHaveCSS('font-size', `${base.font * 2}px`);
  await expect(page.locator('form button[type="submit"]')).toBeInViewport({ ratio: 1 });
  await checkPageWidth(page);
});

test('the console sidebar scales on 4K and its sticky content fits the screen', async ({
  page,
}) => {
  await signInForTest(page);
  const sidebar = page.locator('#console-sidebar');
  const header = page.getByRole('banner');
  const base = await measure(sidebar);
  const bar = await measure(header);
  await page.setViewportSize({ width: 3840, height: 2160 });
  expect((await measure(sidebar)).width).toBeCloseTo(base.width * 2, 0);
  expect((await measure(header)).height).toBeCloseTo(bar.height * 2, 0);
  expect((await measure(sidebar.locator(':scope > div'))).height).toBe(2160);
  await checkPageWidth(page);
});

test('a wider window at 1080px high does not push the featured models below the fold', async ({
  page,
}) => {
  await page.setViewportSize({ width: 3440, height: 1080 });
  await page.goto('/');
  await expect(page.locator('#starter-models:visible')).toBeInViewport({ ratio: 1 });
  await checkPageWidth(page);
});

test('dashboard chart labels stay proportional to the chart at 4K', async ({ page }) => {
  await signInForTest(page);
  const chart = page.getByRole('img', { name: 'Aggregated token activity', exact: true });
  const label = chart.locator('svg text').first();
  const base = await measure(label);
  await page.setViewportSize({ width: 3840, height: 2160 });
  await expect(label).toHaveCSS('font-size', `${base.font * 2}px`);
});

test('the artwork gallery keeps its height and column proportions on 4K', async ({ page }) => {
  await page.goto('/create?model=media-image-v1&kind=image');
  const gallery = page.getByRole('region', { name: 'Image creation', exact: true });
  const artwork = gallery.getByRole('img', { name: 'Published creation artwork' }).first();
  const base = await measure(gallery);
  const tile = await measure(artwork);
  await page.setViewportSize({ width: 3840, height: 2160 });
  expect.soft((await measure(gallery)).height).toBeCloseTo(base.height * 2, 0);
  expect(Math.abs((await measure(artwork)).width - tile.width * 2)).toBeLessThan(4);
  await checkPageWidth(page);
});

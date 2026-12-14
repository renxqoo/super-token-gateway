import type { Page } from '@playwright/test';
import { expect, test } from './support/browser-fixture';
import { modelName, modelSlug } from './support/content-publication';

async function openMenu(page: Page) {
  await page.goto('/');
  const header = page.getByRole('banner');
  await expect(header.getByRole('combobox')).toBeEnabled();
  await header.getByRole('button', { name: 'Models menu' }).press('Enter');
  const menu = page.getByRole('dialog', { name: 'Models menu' });
  await expect(menu).toBeVisible();
  return menu;
}

test('a square model logo used as the preview is displayed whole instead of cropped into a banner', async ({
  page,
}) => {
  const logo = { url: '/favicon.svg', width: 320, height: 320 };
  await page.route('**/api/content-models?*', (route) =>
    route.fulfill({
      json: {
        docs: [{ id: 'example', slug: modelSlug, name: modelName, logo }],
        previews: { example: { mediaType: 'image', url: logo.url } },
        totalDocs: 1,
      },
    }),
  );
  const menu = await openMenu(page);
  const image = menu.getByRole('link', { name: modelName }).locator('img');
  await expect(image).toBeVisible();
  expect(
    await image.evaluate(async (node: HTMLImageElement) => {
      await node.decode();
      return (
        getComputedStyle(node).objectFit === 'contain' ||
        node.clientWidth * node.naturalHeight === node.clientHeight * node.naturalWidth
      );
    }),
  ).toBe(true);
});

test('switching categories before the directory arrives still fills in all counts without replacing the selection', async ({
  page,
}) => {
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  await page.route('**/api/content-models?*', async (route) => {
    if (!new URL(route.request().url()).searchParams.has('category')) {
      started.resolve();
      await pending.promise;
    }
    await route.continue();
  });
  try {
    const menu = await openMenu(page);
    await started.promise;
    await menu.getByRole('button', { name: /Image generation/ }).click();
    await expect(menu.getByRole('link', { name: 'View all models (1)' })).toBeVisible();
    pending.resolve();
    await expect(menu.getByRole('button', { name: 'All models 10' })).toBeVisible();
    await expect(menu.getByRole('button', { pressed: true })).toHaveAccessibleName(
      'Image generation 1',
    );
    await expect(menu.getByRole('link', { name: 'View all models (1)' })).toHaveAttribute(
      'href',
      '/models?category=image',
    );
  } finally {
    pending.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('category keys move selection and focus without shifting the panel or scrolling the page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  const menu = await openMenu(page);
  const selected = menu.getByRole('button', { pressed: true });
  await expect(selected).toHaveAccessibleName('All models 10');
  await page.evaluate(() => document.fonts.ready);
  const before = await menu.boundingBox();
  await selected.press('ArrowDown');
  await expect(selected).toHaveAccessibleName(/Text & LLM/);
  await expect(selected).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('link', { name: 'View all models (1)' })).toBeVisible();
  await expect(selected).toBeFocused();
  expect(await menu.boundingBox()).toEqual(before);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.keyboard.press('Home');
  await expect(selected).toHaveAccessibleName('All models 10');
  await expect(selected).toBeFocused();
});

test('a failed menu request can be retried without leaving the current page', async ({ page }) => {
  await page.route(
    '**/api/content-models?*',
    (route) => route.fulfill({ status: 503, json: { error: 'catalog_unavailable' } }),
    { times: 1 },
  );
  const menu = await openMenu(page);
  await expect(menu.getByRole('status')).toContainText('Unable to load this content');
  await menu.getByRole('button', { name: 'Try again' }).click();
  await expect(menu.getByRole('link').filter({ hasText: modelName })).toBeVisible();
  await expect(page).toHaveURL('/');
});

test('a broken preview falls back to the published logo and keeps the detail link usable', async ({
  page,
}) => {
  await page.route('**/menu-cover.png', (route) => route.fulfill({ status: 404 }));
  await page.route('**/api/content-models?*', (route) =>
    route.fulfill({
      json: {
        docs: [
          {
            slug: modelSlug,
            name: modelName,
            cover: { url: '/menu-cover.png' },
            developerLogo: { url: '/favicon.svg' },
          },
        ],
        totalDocs: 1,
      },
    }),
  );
  const menu = await openMenu(page);
  const card = menu.getByRole('link', { name: modelName });
  const thumbnail = card.locator('img');
  await expect(thumbnail).toHaveAttribute('src', '/favicon.svg');
  await thumbnail.evaluate((image: HTMLImageElement) => image.decode());
  await card.click();
  await expect(page).toHaveURL(`/models/${modelSlug}`);
  await expect(menu).toBeHidden();
});

test('the dark RTL menu fits a small desktop and the visible close button restores keyboard focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.goto('/ar');
  const header = page.getByRole('banner');
  await header.getByRole('button', { name: 'تبديل المظهر' }).click();
  const trigger = header.getByRole('button', { name: 'قائمة النماذج' });
  await trigger.press('Enter');
  const menu = page.getByRole('dialog', { name: 'قائمة النماذج' });
  const selected = menu.getByRole('button', { pressed: true });
  const card = menu.getByRole('link').filter({ hasText: modelName });
  await expect(card).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(menu).toHaveCSS('direction', 'rtl');
  await expect(menu).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  await expect(selected).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(selected).toHaveCSS('color', 'rgb(0, 0, 0)');
  expect(await menu.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  expect(await selected.evaluate((node) => node.getBoundingClientRect().left)).toBeGreaterThan(
    await card.evaluate((node) => node.getBoundingClientRect().right),
  );
  const close = menu.getByRole('button', { name: 'إغلاق قائمة التنقل' });
  await expect(close).toBeInViewport({ ratio: 1 });
  await close.press('Enter');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

import { expect, test } from './support/browser-fixture';

test.afterEach(async ({ request }) => {
  expect((await request.post('/__content-control', { data: { reset: true } })).ok()).toBe(true);
});

test.describe('when the header menu translations are unpublished', () => {
  test.beforeEach(async ({ page, request }) => {
    expect(
      (await request.post('/__content-control', { data: { headerMenuMissing: true } })).ok(),
    ).toBe(true);
    await page.goto('/models');
    await expect(page.getByRole('banner').getByRole('combobox')).toBeEnabled();
  });

  test('theme switching remains available in the header and mobile menu', async ({ page }) => {
    const header = page.getByRole('banner');
    await header.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.setViewportSize({ width: 390, height: 844 });
    await header.getByRole('button', { name: 'Open navigation' }).click();
    const mobile = page.getByRole('dialog').getByRole('button', { name: 'Toggle theme' });
    await expect(mobile).toHaveAttribute('aria-pressed', 'true');
    await mobile.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('Models still opens a browsable dropdown on the active catalog page', async ({ page }) => {
    const header = page.getByRole('banner');
    const trigger = header.getByRole('button', { name: /models/i });
    await expect(trigger).toBeVisible();
    await header.getByRole('link', { name: 'Models', exact: true }).hover();
    const menu = page.getByRole('dialog', { name: /models/i });
    await menu.getByRole('button', { name: /Image/ }).click();
    await expect(menu.locator('a[href="/models?category=image"]')).toBeVisible();
    await expect(menu.locator('a[href^="/models/"]').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(page).toHaveURL('/models');
  });
});

for (const path of ['/', '/ar']) {
  test(`long published labels keep account links and the full menu accessible on ${path}`, async ({
    page,
    request,
  }) => {
    expect(
      (await request.post('/__content-control', { data: { navigationExpanded: true } })).ok(),
    ).toBe(true);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(path);
    const header = page.getByRole('banner');
    await expect(header.getByRole('combobox')).toBeEnabled();
    const register = header.locator('a[href$="/register"]');
    const consoleEntry = header.locator('a[href*="/login?next="]');
    await expect(register).toBeVisible();
    await expect(consoleEntry).toBeVisible();
    expect(await header.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    await expect(register).toBeInViewport({ ratio: 1 });
    await expect(consoleEntry).toBeInViewport({ ratio: 1 });
    const toggle = header.locator('button[aria-controls="mobile-menu"]:visible');
    await toggle.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('a[href*="/models?menu="]')).toHaveCount(20);
    expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    await page.keyboard.press('Escape');
    await expect(toggle).toBeFocused();
  });
}

test('model detail retains its scoped creation link without adding it to the site navigation', async ({
  page,
}) => {
  await page.goto('/models/media-image-v1');
  const detail = page.getByRole('main');
  await expect(page.getByRole('banner').locator('a[href*="/create"]')).toHaveCount(0);
  const creation = detail.locator('a[href*="/create"]');
  await expect(creation).toHaveCount(1);
  await expect(creation).toHaveAttribute('href', '/create?model=media-image-v1&kind=image');
  await expect(detail.locator('a[href="#studio"]').first()).toBeVisible();
  await expect(detail.locator('a[href="#integration"]').first()).toBeVisible();
});

test('creation navigation appears in the header only when published', async ({ page, request }) => {
  const desktop = page.getByRole('navigation', { name: 'Main navigation', exact: true });
  await page.goto('/models/media-image-v1');
  await expect(desktop).toBeVisible();
  await expect(desktop.getByRole('link', { name: 'Create', exact: true })).toHaveCount(0);
  await expect(desktop.locator('a[href*="/create"]')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const toggle = page.getByRole('button', { name: 'Open navigation', exact: true });
  await toggle.click();
  const mobile = page.getByRole('navigation', { name: 'Mobile navigation', exact: true });
  await expect(mobile).toBeVisible();
  await expect(mobile.locator('a[href*="/create"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 1000 });
  expect(
    (await request.post('/__content-control', { data: { navigationCreationEnabled: true } })).ok(),
  ).toBe(true);
  await page.goto('/models');
  await expect(
    desktop.getByRole('link', { name: 'Published creation', exact: true }),
  ).toHaveAttribute('href', '/create');
  await page.setViewportSize({ width: 390, height: 844 });
  await toggle.click();
  const creation = mobile.getByRole('link', { name: 'Published creation', exact: true });
  await expect(creation).toHaveAttribute('href', '/create');
  await creation.click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/creative-hub$/);
  await expect(page.getByRole('heading', { level: 1, name: 'AI Creative Hub' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the models menu only offers the published creation shortcut', async ({ page, request }) => {
  const trigger = page.getByRole('button', { name: 'Models menu' });
  const dialog = page.getByRole('dialog', { name: 'Models menu' });
  expect(
    (await request.post('/__content-control', { data: { navigationCreationEnabled: true } })).ok(),
  ).toBe(true);
  await page.goto('/');
  await expect(
    page.getByRole('banner').getByRole('link', { name: 'Published creation' }),
  ).toBeVisible();
  await trigger.click();
  await expect(dialog.getByRole('button', { name: /All models/ })).toBeVisible();
  await expect(dialog.locator('a[href*="/create"]')).toHaveCount(0);
  expect(
    (await request.post('/__content-control', { data: { creationShortcutEnabled: true } })).ok(),
  ).toBe(true);
  await page.goto('/models');
  await trigger.click();
  await expect(dialog.getByRole('link', { name: /Published creation/ })).toHaveAttribute(
    'href',
    '/create',
  );
});

test('the last published menu entry is reachable by keyboard on desktop and mobile', async ({
  page,
  request,
}) => {
  expect(
    (await request.post('/__content-control', { data: { navigationExpanded: true } })).ok(),
  ).toBe(true);
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.goto('/models');
  const header = page.getByRole('banner');
  const destination = '/models?menu=20';
  const desktopLinks = header
    .getByRole('navigation', { name: 'Main navigation', exact: true })
    .locator('a[href^="/models?menu="]');
  await desktopLinks.first().focus();
  for (let index = 1; index < 20; index++) await page.keyboard.press('Tab');
  await expect(desktopLinks.last()).toBeFocused();
  await expect(desktopLinks.last()).toHaveAttribute('href', destination);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(destination);

  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/models');
  const toggle = header.getByRole('button', { name: 'Open navigation', exact: true });
  await toggle.click();
  const dialog = page.getByRole('dialog');
  const links = dialog.getByRole('navigation').locator('a[href^="/models?menu="]');
  await links.first().focus();
  for (let index = 1; index < 20; index++) await page.keyboard.press('Tab');
  await expect(links.last()).toBeFocused();
  await expect(links.last()).toHaveAttribute('href', destination);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(destination);
  await expect(dialog).toHaveCount(0);
  await toggle.click();
  await links.last().click();
  await expect(dialog).toHaveCount(0);
  await expect(toggle).toBeFocused();
});

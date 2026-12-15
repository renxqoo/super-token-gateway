import { expect, test } from './support/browser-fixture';
import { signInForTest } from './support/login-auth-test-user';

const black = 'rgb(0, 0, 0)';
const white = 'rgb(255, 255, 255)';

test('dark mode uses black surfaces and white actions and restores the light palette', async ({
  page,
}) => {
  await page.goto('/');
  const header = page.getByRole('banner');
  const toggle = header.getByRole('button', { name: 'Toggle theme' });
  const canvas = page.locator('body');
  const catalog = page.locator('#starter-models');
  const link = catalog.getByRole('link', { name: 'View all models' });
  await expect(link).toBeVisible();
  const lightLink = await link.evaluate((el) => getComputedStyle(el).color);
  await toggle.click();
  await expect(canvas).toHaveCSS('background-color', black);
  await expect(header).toHaveCSS('background-color', black);
  await expect(page.getByRole('heading', { level: 1 })).toHaveCSS('color', white);
  await expect(link).toHaveCSS('color', white);
  const selected = catalog.getByRole('tab', { selected: true });
  await expect(selected).toHaveCSS('background-color', white);
  await expect(selected).toHaveCSS('color', black);
  const provider = page.locator('#providers').getByRole('button', { pressed: true });
  await expect(provider).toHaveCSS('background-color', white);
  await expect(provider).toHaveCSS('color', black);
  await expect(page.getByRole('contentinfo')).toHaveCSS('background-color', black);
  await toggle.click();
  await expect(header).toHaveCSS('background-color', white);
  await expect(link).toHaveCSS('color', lightLink);
});

test('the dark homepage keeps keyboard focus visible inside the selected model tab', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Toggle theme' }).click();
  const catalog = page.locator('#starter-models');
  const video = catalog.getByRole('tab', { name: 'Video' });
  await video.press('Enter');
  await expect(video).toBeFocused();
  await expect(video).toHaveAttribute('aria-selected', 'true');
  await expect(video).toHaveCSS('background-color', white);
  await expect(video).toHaveCSS('outline-style', 'solid');
  await expect(video).toHaveCSS('outline-color', black);
});

test('bright discount badges in the dark model catalog use black text', async ({ page }) => {
  await page.goto('/models');
  await page.getByRole('button', { name: 'Toggle theme' }).click();
  await expect(page.getByRole('main')).toHaveCSS('background-color', black);
  const badge = page.getByRole('main').getByText('OFF', { exact: true }).first();
  await expect(badge).toBeVisible();
  await expect(badge).toHaveCSS('color', black);
});

test('the dark theme keeps the Studio launch action readable after navigating from login', async ({
  page,
}) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Toggle theme' }).click();
  const submit = page.locator('form button[type="submit"]');
  await expect(submit).toHaveCSS('background-color', white);
  await expect(submit).toHaveCSS('color', black);
  await page.goto('/creative-hub');
  const launch = page.getByRole('main').locator('a[href="/studio"]');
  await expect(launch).toHaveCount(2);
  for (const action of await launch.all()) {
    await expect(action).toHaveCSS('background-color', white);
    await expect(action).toHaveCSS('color', black);
  }
});

test('dark mode uses a black console sidebar and a white active navigation link', async ({
  page,
}) => {
  await signInForTest(page);
  await page.getByRole('button', { name: 'Toggle theme' }).click();
  const sidebar = page.locator('#console-sidebar');
  await expect(sidebar).toHaveCSS('background-color', black);
  await expect(sidebar.getByRole('link', { name: 'Overview', exact: true })).toHaveCSS(
    'color',
    white,
  );
});

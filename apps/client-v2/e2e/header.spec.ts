import { signInForTest } from './support/login-auth-test-user';
import { expect, test } from './support/browser-fixture';
import { modelName } from './support/content-publication';

for (const width of [1440, 320]) {
  test(`the white navigation bar covers the full width without gaps or rounded corners at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    const header = page.getByRole('banner');
    const brand = header.getByRole('link', { name: 'OneAster home', exact: true });
    const search = header.getByRole('button', { name: 'Search', exact: true });
    await expect(brand).toBeInViewport({ ratio: 1 });
    await expect(search).toBeInViewport({ ratio: 1 });
    await page.evaluate(() => document.fonts.ready);
    const gap = await header.evaluate((banner) => {
      const { top, bottom } = banner.getBoundingClientRect();
      for (const y of [top + 1, bottom - 2]) {
        for (let x = 0; x < document.documentElement.clientWidth; x += 1) {
          const covered = document
            .elementsFromPoint(x, y)
            .some(
              (layer) =>
                banner.contains(layer) &&
                getComputedStyle(layer).backgroundColor === 'rgb(255, 255, 255)',
            );
          if (!covered) return { x, y };
        }
      }
      return null;
    });
    expect(gap).toBeNull();
  });
}

test('opening the models menu keeps the homepage in place and Escape returns focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/');
  const header = page.getByRole('banner');
  await expect(header.getByRole('combobox')).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  const heading = page.locator('main h1');
  await expect(heading).toBeVisible();
  const top = () => heading.evaluate((element) => element.getBoundingClientRect().top);
  const before = await top();
  const trigger = header.getByRole('navigation').getByRole('button', { name: /models/i });
  await trigger.press('Enter');
  const allModels = page.getByRole('button', { name: /All models/ });
  await expect(allModels).toBeVisible();
  expect(await top()).toBeCloseTo(before, 0);
  const panel = page.getByRole('dialog', { name: 'Models menu' });
  await expect(panel).toBeInViewport({ ratio: 1 });
  const bar = await header.evaluate((element) => {
    const { left, bottom, width } = element.getBoundingClientRect();
    return { x: left, y: bottom, width };
  });
  expect(await panel.boundingBox()).toMatchObject(bar);
  await expect(allModels).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(allModels).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(allModels).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(allModels).toBeHidden();
  await expect(header.getByRole('button', { name: 'Open navigation' })).toBeInViewport();
});

test('hovering Models opens the directory without moving focus and keeps it usable until the pointer leaves', async ({
  page,
}) => {
  await page.goto('/');
  const header = page.getByRole('banner');
  await expect(header.getByRole('combobox')).toBeEnabled();
  const home = header.getByRole('link', { name: 'OneAster home' });
  await home.focus();
  await header.getByRole('link', { name: 'Models', exact: true }).hover();
  const panel = page.getByRole('dialog', { name: 'Models menu' });
  await expect(panel).toBeVisible();
  await expect(home).toBeFocused();
  await panel.getByRole('button', { name: /Image generation/ }).hover();
  await expect(panel.getByRole('link', { name: 'View all models (1)' })).toHaveAttribute(
    'href',
    '/models?category=image',
  );
  await header.getByRole('link', { name: 'Pricing' }).hover();
  await expect(panel).toBeHidden();
  await expect(page).toHaveURL('/');
});

test('clicking the hovered Models label opens the localized catalog and closes the menu', async ({
  page,
}) => {
  await page.goto('/zh');
  const header = page.getByRole('banner');
  await expect(header.getByRole('combobox')).toBeEnabled();
  const models = header.getByRole('link', { name: '模型', exact: true });
  await models.hover();
  const panel = page.getByRole('dialog', { name: '模型菜单' });
  await expect(panel).toBeVisible();
  await models.click();
  await expect(page).toHaveURL('/zh/models');
  await expect(page.getByRole('main').getByRole('searchbox')).toBeVisible();
  await expect(panel).toBeHidden();
});

test.describe('touch navigation', () => {
  test.use({ hasTouch: true });

  test('a single tap on Models opens the catalog without requiring a second tap', async ({
    page,
  }) => {
    await page.goto('/');
    const header = page.getByRole('banner');
    await expect(header.getByRole('combobox')).toBeEnabled();
    await header.getByRole('link', { name: 'Models', exact: true }).tap();
    await expect(page).toHaveURL('/models');
    await expect(page.getByRole('main').getByRole('searchbox')).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Models menu' })).toBeHidden();
  });
});

test('mobile search is reachable directly from the header and restores focus', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  const search = page.getByRole('banner').getByRole('button', { name: /search/i });
  await search.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(search).toBeFocused();
});

test('models without a discount are not advertised as new without a publication label', async ({
  page,
}) => {
  await page.goto('/');
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: /models/i })
    .click();
  const directory = page.getByRole('dialog');
  const model = directory.getByRole('link').filter({ hasText: modelName });
  await expect(model).toBeVisible();
  await expect(model).not.toContainText('NEW');
  await expect(directory.getByRole('link').filter({ hasText: 'Local Demo Orion' })).toContainText(
    '-50.0%',
  );
});

test('the models menu shows providers only on cards and keeps the endpoint copyable', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/zh');
  await page.getByRole('button', { name: '模型菜单' }).click();
  const panel = page.getByRole('dialog', { name: '模型菜单' });
  const card = panel.getByRole('link').filter({ hasText: modelName });
  await expect(card).toContainText('MiniMax ·');
  const extraProviders = await panel
    .getByText(/模型厂商|MiniMax/)
    .evaluateAll((items) =>
      items.filter((item) => !item.closest('a')).map((item) => item.textContent),
    );
  expect(extraProviders).toEqual([]);
  await panel.getByRole('button', { name: '接口地址 api.oneaster.ai/v1' }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('https://api.oneaster.ai/v1');
});

test('the search shortcut replaces the models menu and Escape closes both', async ({ page }) => {
  await page.goto('/zh');
  await page.getByRole('button', { name: '模型菜单' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: /全部模型/ })).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(page.getByRole('searchbox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the directory menu distinguishes the full catalog count from a filtered result', async ({
  page,
}) => {
  await page.goto('/');
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: /models/i })
    .click();
  const directory = page.getByRole('dialog');
  const selected = directory.getByRole('button', { pressed: true });
  await expect(selected).toHaveAccessibleName('All models 10');
  await directory.getByRole('button', { name: /Image generation/ }).click();
  await expect(directory.getByRole('link', { name: 'View all models (1)' })).toHaveAttribute(
    'href',
    '/models?category=image',
  );
  await expect(directory.getByRole('button', { name: 'All models 10' })).toBeVisible();
});

test('guest header links reach registration and protected console requests sign-in', async ({
  page,
}) => {
  await page.goto('/models');
  const header = page.getByRole('banner');
  const register = header.getByRole('link', { name: 'Sign up', exact: true });
  await register.click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/register$/);
  await page.goto('/models');
  await header.getByRole('link', { name: 'Console', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login\?next=%2Fconsole/);
});

test('authenticated console access survives site navigation and full page refresh', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signInForTest(page);
  const header = page.getByRole('banner');
  await expect(header.getByRole('button', { name: 'Personal account', exact: true })).toBeVisible();
  await expect(header.getByRole('link', { name: 'Sign in', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'OneAster home', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/);
  await expect(header.getByRole('link', { name: 'Sign up', exact: true })).toHaveCount(0);
  await expect(header.getByRole('link', { name: 'Console', exact: true })).toHaveAttribute(
    'href',
    '/console',
  );
  await header.getByRole('link', { name: 'Models', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/models$/);
  await header.getByRole('link', { name: 'Console', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console$/);
  await page.getByRole('link', { name: 'OneAster home', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/);
  await expect(header.getByRole('link', { name: 'Console', exact: true })).toBeVisible();
  await page.reload();
  await expect(header.getByRole('link', { name: 'Sign up', exact: true })).toHaveCount(0);
  await expect(header.getByRole('link', { name: 'Console', exact: true })).toBeVisible();
  await expect(header.getByRole('link', { name: 'Console', exact: true })).toHaveAttribute(
    'href',
    '/console',
  );
  expect(errors).toEqual([]);
});

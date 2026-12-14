import { expect, test } from './support/auth-fixture';

for (const [width, height, path] of [
  [1280, 900, '/'],
  [390, 844, '/'],
  [2560, 1440, '/ar'],
] as const) {
  test(`switching API steps keeps the menu and examples stationary at ${width}px on ${path}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(path);
    const guide = page.locator('#console');
    const steps = guide.getByRole('tab');
    await expect(steps).toHaveCount(5);
    await guide.evaluate(async (section) => {
      await document.fonts.ready;
      section.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    async function layout() {
      return {
        menu: await steps.evaluateAll((items) =>
          items.map((item) => {
            const rect = item.getBoundingClientRect();
            return [rect.x, rect.y, rect.width, rect.height];
          }),
        ),
        examples: await page.locator('#workbench').evaluate((el) => el.getBoundingClientRect().top),
        scroll: await page.evaluate(() => window.scrollY),
      };
    }
    const initial = await layout();
    for (const index of [1, 2, 3, 4, 0]) {
      const step = steps.nth(index);
      await step.click();
      await expect(step).toHaveAttribute('aria-selected', 'true');
      await expect(guide.getByRole('tabpanel')).toHaveCount(1);
      await expect(guide.getByRole('tabpanel').getByRole('link')).toBeVisible();
      expect(await layout()).toEqual(initial);
      const image = guide.getByRole('tabpanel').getByRole('img');
      await expect(image).toHaveAttribute(
        'src',
        new RegExp(
          `/v1/public/media/00000000-0000-4000-8000-00000000030${index % 2 === 0 ? 3 : 4}$`,
        ),
      );
      await expect
        .poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth))
        .toBeGreaterThan(0);
      expect(await layout()).toEqual(initial);
      expect(await guide.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
  });
}

test('enlarging the Chinese console preview and pressing Escape restores the selected step and focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/zh');
  const guide = page.locator('#console');
  const step = guide.getByRole('tab').nth(1);
  await step.click();
  const preview = guide.getByRole('tabpanel').getByRole('button');
  const source = /\/v1\/public\/media\/00000000-0000-4000-8000-000000000304$/;
  await expect(preview.getByRole('img')).toHaveAttribute('src', source);
  await preview.click();
  const dialog = page.getByRole('dialog');
  const image = dialog.getByRole('img');
  await expect(image).toHaveAttribute('src', source);
  await expect
    .poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(preview).toBeFocused();
  await expect(step).toHaveAttribute('aria-selected', 'true');
});

test('keyboard navigation exposes one action and opens the model catalog on step two', async ({
  page,
}) => {
  await page.goto('/');
  const guide = page.locator('#console');
  const steps = guide.getByRole('tab');
  const action = guide.getByRole('tabpanel').getByRole('link');
  await steps.first().focus();
  await expect(action).toHaveAccessibleName('Create an API key');
  await page.keyboard.press('ArrowDown');
  await expect(steps.nth(1)).toBeFocused();
  await expect(action).toHaveAccessibleName('Choose a model ID');
  await page.keyboard.press('ArrowDown');
  await expect(steps.nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(action).toHaveCount(1);
  await expect(action).toHaveAccessibleName('Set the base URL');
  await expect(action).toHaveAttribute('href', /^https:\/\/docs\.oneaster\.ai/);
  await page.keyboard.press('End');
  await expect(steps.last()).toBeFocused();
  await expect(action).toHaveAccessibleName('Review usage');
  await expect(action).toHaveAttribute('href', '/console/usage');
  await page.keyboard.press('ArrowUp');
  await expect(steps.nth(3)).toHaveAttribute('aria-selected', 'true');
  await expect(action).toHaveCount(1);
  await expect(action).toHaveAccessibleName('Send a request');
  await expect(action).toHaveAttribute('href', /#workbench$/);
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await expect(steps.nth(1)).toBeFocused();
  await expect(action).toHaveAttribute('href', '/models');
  await page.keyboard.press('Tab');
  await expect(guide.getByRole('tabpanel')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(guide.getByRole('tabpanel').getByRole('button')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(action).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/models$/);
  await expect(page.getByRole('searchbox').first()).toBeVisible();
});

test('signed-in users can review their usage and open the key creation form', async ({
  page,
  auth,
}) => {
  await auth.login();
  await page.goto('/');
  const guide = page.locator('#console');
  await guide.getByRole('tab').last().click();
  await guide.getByRole('link', { name: 'Review usage', exact: true }).click();
  await expect(page).toHaveURL(/\/console\/usage$/);
  await page.goto('/');
  await guide.getByRole('link', { name: 'Create an API key', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Create an API key' })).toBeVisible();
});

test('the model name does not push Audio off a narrow screen or hide the code during setup', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/#workbench');
  const panel = page.locator('#workbench');
  await panel.getByRole('button', { name: 'cURL', exact: true }).waitFor();
  await panel.evaluate((element) =>
    element.scrollIntoView({ block: 'center', behavior: 'instant' }),
  );
  await expect(panel.getByRole('button', { name: 'Audio', exact: true })).toBeInViewport({
    ratio: 1,
  });
  await panel.getByText('Setup requirements').click();
  const code = panel.locator('pre[aria-label]');
  await expect(code).toBeInViewport();
  expect(await code.evaluate((element) => element.clientHeight)).toBeGreaterThanOrEqual(96);
});

test('the independent examples link keeps cURL and SDK code copyable while switching steps', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/#workbench');
  const guide = page.locator('#console');
  const steps = guide.getByRole('tab');
  await expect(steps).toHaveText([
    /Create an API key/,
    /Choose a model ID/,
    /Set the base URL/,
    /Send a request/,
    /Review usage/,
  ]);
  await expect(steps.first()).toHaveAttribute('aria-selected', 'true');
  const panel = page.locator('#workbench');
  await expect(panel.getByRole('heading').first()).toBeInViewport();
  await expect(guide.locator('#workbench')).toHaveCount(0);
  for (const [label, source] of [
    ['cURL', 'curl: MiniMax-M3.1-Flash chat.json'],
    ['Python', 'python: MiniMax-M3.1-Flash chat.json'],
    ['JavaScript', 'javascript: MiniMax-M3.1-Flash chat.json'],
  ]) {
    const language = panel.getByRole('button', { name: label, exact: true });
    if (label !== 'cURL') await language.click();
    if (label === 'Python') {
      await panel.getByText('Setup requirements').click();
      await steps.last().click();
      await expect(steps.last()).toHaveAttribute('aria-selected', 'true');
      await expect(
        panel.getByText('Use your own API key and one retained intent identifier.'),
      ).toBeVisible();
    }
    await expect(language).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByText(source, { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Copy code', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(source);
  }
});

test('on mobile the five steps keep their explanations and published actions through pricing and Explore more', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const guide = page.locator('#console');
  await expect(guide.getByRole('link', { name: 'Read API documentation' })).toHaveAttribute(
    'href',
    'https://docs.oneaster.ai/en',
  );
  await expect(
    guide
      .getByText('Create a key in the console and keep it in an environment variable.')
      .filter({ visible: true }),
  ).toBeVisible();
  await guide.getByRole('tab').nth(1).click();
  await expect(
    guide.getByText('Copy the exact model ID from its detail page.').filter({ visible: true }),
  ).toBeVisible();
  const examples = page.locator('#workbench');
  await expect(examples.getByRole('link', { name: 'Get API key' })).toHaveAttribute(
    'href',
    '/login?next=%2Fconsole%2Fkeys',
  );
  await examples.getByRole('button', { name: 'Audio', exact: true }).click();
  await expect(examples.locator('code')).toBeVisible();
  await expect(
    page.locator('#pricing').getByRole('link', { name: 'View pricing' }),
  ).toHaveAttribute('href', '/pricing');
  const explore = page.getByRole('region', { name: 'Explore more' });
  await expect(explore.getByRole('link')).toHaveCount(4);
  await expect(explore.getByRole('link', { name: 'Read the blog' })).toHaveAttribute(
    'href',
    '/blog',
  );
  expect(await explore.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

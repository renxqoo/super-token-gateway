import { localizedPath } from '../src/lib/localized-path';
import { expect, test } from './support/browser-fixture';
import { modelName, modelSlug } from './support/content-publication';
import { expectPillShape } from './support/expect-pill-shape';

test('homepage actions and the active model tab keep four fully rounded corners after CSS processing', async ({
  page,
}) => {
  await page.goto('/');
  const hero = page.getByRole('region').filter({ has: page.getByRole('heading', { level: 1 }) });
  const controls = [
    hero.getByRole('link', { name: 'Get an API key', exact: true }),
    hero.getByRole('link', { name: 'Explore models', exact: true }),
    page.locator('#starter-models').getByRole('tab', { selected: true }),
  ];
  for (const control of controls) await expectPillShape(control);
});

test('the focused skip link keeps four fully rounded corners', async ({ page }) => {
  await page.goto('/');
  const skip = page.locator('a[href="#main"]');
  await skip.focus();
  await expect(skip).toBeFocused();
  await expectPillShape(skip);
});

test('homepage benefit illustrations have equal heights and keep their headings aligned', async ({
  page,
}) => {
  await page.goto('/');
  const cards = page
    .locator('section')
    .filter({
      has: page.getByRole('heading', { name: 'Why choose OneAster', level: 2 }),
    })
    .getByRole('article');
  await expect(cards).toHaveCount(3);
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const graphics = cards.getByRole('img');
    await expect(graphics).toHaveCount(3);
    const heights = await graphics.evaluateAll((items) =>
      items.map((item) => item.getBoundingClientRect().height),
    );
    expect(heights[0]).toBeGreaterThan(0);
    expect(heights).toEqual([heights[0], heights[0], heights[0]]);
    if (width === 1280) {
      const tops = await cards
        .getByRole('heading', { level: 3 })
        .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
      expect(tops).toEqual([tops[0], tops[0], tops[0]]);
    }
  }
});

function measureProviderPreviews(buttons: Element[]) {
  return buttons
    .map((button) => {
      const { left, right, top, height } = button.getBoundingClientRect();
      const y = top + height / 2;
      const blockedEdges = [Math.ceil(left) + 1, Math.floor(right) - 1].filter(
        (x) => !button.contains(document.elementFromPoint(x, y)),
      );
      return { left, right, blockedEdges };
    })
    .toSorted((a, b) => a.left - b.left);
}

test('the left arrow selects the next provider in right-to-left reading order', async ({
  page,
}) => {
  await page.goto('/ar');
  const stage = page.locator('#providers');
  const active = stage.getByRole('button', { pressed: true });
  await expect(active).toHaveText('OpenAI');
  const nextName = await stage.locator('button[aria-pressed="true"] + button').innerText();
  await stage.getByRole('link', { name: /OpenAI/ }).press('ArrowLeft');
  await expect(active).toHaveText(nextName);
});

for (const [width, path] of [
  [1024, '/'],
  [1440, '/'],
  [1280, '/ar'],
] as const) {
  test(`provider previews stay fully visible on both sides of the centered card at ${width}px on ${path}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(path);
    const stage = page.locator('#providers');
    const previews = stage.locator('button[aria-label]');
    await expect(previews).toHaveCount(2);
    await stage.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    const [left, right] = await previews.evaluateAll(measureProviderPreviews);
    const center = await stage
      .locator('[data-slot="active"]')
      .evaluate((card) => card.getBoundingClientRect());
    expect((center.left + center.right) / 2).toBeCloseTo(width / 2, 0);
    expect(left.right).toBeLessThanOrEqual(center.left + 1);
    expect(right.left).toBeGreaterThanOrEqual(center.right - 1);
    expect(left.blockedEdges).toEqual([]);
    expect(right.blockedEdges).toEqual([]);
  });
}

test('homepage reports the published total and preserves the directory destination across groups', async ({
  page,
}) => {
  await page.goto('/');
  const hero = page.getByRole('region').filter({ has: page.getByRole('heading', { level: 1 }) });
  const dock = page.locator('#starter-models');
  await expect(hero.getByText(/10 AI models/)).toBeVisible();
  await expect(dock.getByRole('link', { name: 'View all models' })).toHaveAttribute(
    'href',
    '/models',
  );
  await dock.getByRole('tab', { name: 'Image' }).click();
  await expect(dock.getByRole('link', { name: 'View all models' })).toHaveAttribute(
    'href',
    '/models',
  );
  await expect(dock.getByRole('heading', { name: 'Image task fixture' })).toBeVisible();
});

for (const width of [1440, 320]) {
  test(`homepage model tabs cannot scroll vertically after selecting Video at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    const tabs = page.locator('#starter-models').getByRole('tablist');
    const video = tabs.getByRole('tab', { name: 'Video' });
    await video.click();
    await expect(video).toHaveAttribute('aria-selected', 'true');
    await page.evaluate(() => document.fonts.ready);
    expect(await tabs.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  });
}

test('Chinese homepage actions and model tabs stay localized on a narrow screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/zh');
  const dock = page.locator('#starter-models');
  const hero = page.getByRole('region').filter({ has: page.getByRole('heading', { level: 1 }) });
  await expect(hero.getByRole('link', { name: '浏览模型', exact: true })).toHaveAttribute(
    'href',
    '/zh/models',
  );
  await expect(dock.getByRole('tab', { name: '图像' })).toBeInViewport({ ratio: 1 });
  await expect(dock.getByRole('tab', { name: '音频' })).toBeInViewport({ ratio: 1 });
  await expect(dock.getByRole('link', { name: '查看全部模型' })).toHaveAttribute(
    'href',
    '/zh/models',
  );
  await expect(dock.getByRole('link', { name: /探索/ }).first()).toBeVisible();
});

test('homepage recommendations open details and the catalog without JavaScript', async ({
  browser,
  baseURL,
  watchStylesheets,
}) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  watchStylesheets(context);
  try {
    const page = await context.newPage();
    await page.goto('/');
    const catalog = page.locator('#starter-models');
    const cards = catalog.getByRole('listitem');
    await expect(cards).toHaveCount(2);
    const recommendation = cards.filter({
      has: page.getByRole('heading', { name: modelName, exact: true }),
    });
    await recommendation.getByRole('link').click();
    await expect(page).toHaveURL((url) => url.pathname === `/models/${modelSlug}`);
    await page.goBack();
    await catalog.getByRole('link', { name: 'View all models', exact: true }).click();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/models$/);
    await expect(
      page.getByRole('heading', { name: 'Image task fixture', exact: true }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

const locale = 'zh';
const docsHref = 'https://docs.oneaster.ai/cn';

test('the Chinese documentation alias opens in the same tab from desktop and mobile navigation', async ({
  page,
  context,
}) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/');
    const header = page.getByRole('banner');
    if (width === 390) {
      await header.locator('button[aria-controls="mobile-menu"]').click();
      await page.getByRole('dialog').getByRole('combobox').selectOption(locale);
    } else await header.getByRole('combobox').selectOption(locale);
    await expect(page).toHaveURL((url) => url.pathname === localizedPath(locale, '/'));
    if (width === 390) {
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toBeHidden();
      await header.locator('button[aria-controls="mobile-menu"]').click();
    }
    const navigation = width === 390 ? page.getByRole('dialog') : header.locator('nav').first();
    const docs = navigation.locator(`a[href="${docsHref}"]`);
    await page.route(docsHref, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<main>Documentation destination</main>' }),
    );
    await docs.click();
    await expect(page).toHaveURL(docsHref);
    expect(context.pages()).toHaveLength(1);
  }
  await page.setViewportSize({ width: 390, height: 1000 });
  await page.goto(localizedPath(locale, `/models`));
  const header = page.getByRole('banner');
  await header.locator('button[aria-controls="mobile-menu"]').click();
  const mobile = page.getByRole('dialog');
  await expect(mobile.locator(`a[href="${localizedPath(locale, '/')}"]`)).toHaveCount(1);
  await mobile.locator(`a[href="${localizedPath(locale, '/pricing')}"]`).click();
  await expect(page).toHaveURL(new RegExp(`^https?://[^/]+/${locale}/pricing$`));
  await expect(mobile).toBeHidden();
  await expect(page.locator('#model-rates').getByRole('searchbox')).toBeVisible();
});

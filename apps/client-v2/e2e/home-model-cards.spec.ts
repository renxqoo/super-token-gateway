import { localizedPath } from '../src/lib/localized-path';
import { expect, test } from './support/browser-fixture';
import { readPublishedTestMessages } from '../src/i18n/testing/published-messages';

const publishedModels = [
  { slug: 'minimax-m3-1-flash', name: 'MiniMax M3.1 Flash', developer: 'MiniMax' },
  { slug: 'demo-orion-text-v1', name: 'Local Demo Orion', developer: 'OneAster Local Demo' },
];

const locale = 'en';

const messages = readPublishedTestMessages(locale);
test('homepage recommendations lead to the same published models as the catalog', async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(localizedPath(locale, '/'));
  const catalog = page.locator('#starter-models');
  const cards = catalog.getByRole('listitem');
  await expect(cards).toHaveCount(publishedModels.length);
  const directoryLink = catalog.locator(`a[href="${localizedPath(locale, '/models')}"]`);
  await expect(directoryLink).toHaveCount(1);
  await expect(directoryLink).toBeVisible();
  await expect(cards.getByRole('heading', { level: 3 })).toHaveText(
    publishedModels.map((model) => model.name),
  );
  for (const model of publishedModels) {
    const card = cards.filter({
      has: page.getByRole('heading', { name: model.name, exact: true }),
    });
    const link = card.getByRole('link');
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute('href', localizedPath(locale, `/models/${model.slug}`));
    await expect(link).not.toHaveAttribute('target');
    await expect(link.getByText(model.developer, { exact: true }).last()).toBeVisible();
  }
  await expect(page.locator('#starter-models')).not.toContainText(/studio\.|catalog\.|homeUi\./);
  await page.goto(localizedPath(locale, `/models`));
  for (const model of publishedModels) {
    const card = page
      .getByRole('main')
      .getByRole('listitem')
      .filter({ has: page.getByRole('heading', { name: model.name, exact: true }) });
    await expect(card).toHaveCount(1);
    const details = card.getByRole('link', {
      name: messages.catalog.viewDetails.replace('{model}', model.name),
      exact: true,
    });
    const href = await details.getAttribute('href');
    if (!href) throw new Error('Published catalog model destination is missing');
    const destination = new URL(href, page.url());
    expect(destination.pathname).toBe(localizedPath(locale, `/models/${model.slug}`));
    expect(destination.search).toBe('');
    if (model.slug === 'demo-lyra-text-v1') {
      await expect(
        card.getByRole('img', { name: 'CMS catalog cover', exact: true }),
      ).toHaveAttribute('src', /\/v1\/public\/media\/00000000-0000-4000-8000-000000000302$/);
    } else await expect(card.getByText(model.developer, { exact: true })).toBeVisible();
  }
  await page.goto(localizedPath(locale, '/'));
  await page.locator(`[data-starter-model="${publishedModels[0].slug}"]`).getByRole('link').click();
  await expect(page).toHaveURL(
    new RegExp(localizedPath(locale, `/models/${publishedModels[0].slug}$`)),
  );
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    `${publishedModels[0].name} API`,
  );
  expect(context.pages()).toHaveLength(1);
  await page.goBack();
  await expect(page).toHaveURL('/');
  await expect(catalog.getByRole('link', { name: /MiniMax M3.1 Flash/ })).toBeVisible();
});

test('starter model summaries wrap instead of truncating after one line and stop at three', async ({
  page,
}) => {
  await page.goto('/');
  const summary = page
    .locator('#starter-models')
    .getByText('Text model from the published content API.', {
      exact: true,
    });
  await expect(summary).toBeVisible();
  const sizes = await summary.evaluate((element) => {
    element.style.fontFamily = 'monospace';
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
    return [24, 18, 12].map((width) => {
      element.style.width = `${width}ch`;
      return {
        lines: Math.round(element.clientHeight / lineHeight),
        clipped:
          element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth,
      };
    });
  });
  expect(sizes).toEqual([
    { lines: 2, clipped: false },
    { lines: 3, clipped: false },
    { lines: 3, clipped: true },
  ]);
});

test('starter cards place Explore below the prices on desktop and mobile', async ({ page }) => {
  await page.goto('/');
  const cards = page.locator('#starter-models').getByRole('listitem');
  await expect(cards).toHaveCount(2);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const card of await cards.all()) {
      const prices = card.locator('dl');
      const action = card.getByText(/^Explore\b/);
      await expect(prices).toBeVisible();
      await expect(action).toBeVisible();
      const bottom = await prices.evaluate((element) => element.getBoundingClientRect().bottom);
      expect(
        await action.evaluate((element) => element.getBoundingClientRect().top),
      ).toBeGreaterThan(bottom);
    }
  }
});

test('a short starter group keeps its three-column card width on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  const section = page.locator('#starter-models');
  const list = section.getByRole('list');
  const cards = list.getByRole('listitem');
  await expect(cards).toHaveCount(2);
  const width = await list.evaluate(
    (row) => (row.clientWidth - 2 * Number.parseFloat(getComputedStyle(row).columnGap)) / 3,
  );
  const first = await cards.first().boundingBox();
  expect(first?.width).toBeCloseTo(width, 0);
  await section.getByRole('tab', { name: 'Image' }).click();
  await expect(cards).toHaveCount(1);
  expect((await cards.first().boundingBox())?.width).toEqual(first?.width);
});

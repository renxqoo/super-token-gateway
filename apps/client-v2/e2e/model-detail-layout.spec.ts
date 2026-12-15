import { localizedPath } from '../src/lib/localized-path';
import { expect, test } from './support/browser-fixture';
import { modelSlug } from './support/content-publication';

test('model sources share a row on desktop and keep dates below full titles on phones', async ({
  page,
}) => {
  await page.goto('/models/demo-lyra-text-v1');
  const sources = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Model information sources' }),
  });
  const rows = sources.getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await expect(rows.last()).toHaveText('Lyra pricing');
  const second = rows.nth(1);
  const title = second.getByText(
    'Lyra-Text-Generation-Extended-Context-Window-Compatibility-Reference',
  );
  const date = second.getByRole('time');
  await expect(date).toHaveText('Oct 21, 2026');
  await page.evaluate(() => document.fonts.ready);
  const firstRow = await rows.first().boundingBox();
  const secondRow = await second.boundingBox();
  if (!firstRow || !secondRow) throw new Error('Expected two visible sources');
  expect(secondRow.y).toBeCloseTo(firstRow.y, 0);
  expect(secondRow.x).toBeGreaterThanOrEqual(firstRow.x + firstRow.width);

  await page.setViewportSize({ width: 360, height: 780 });
  const nameBox = await title.boundingBox();
  const dateBox = await date.boundingBox();
  if (!nameBox || !dateBox) throw new Error('Expected a visible source title and date');
  expect(dateBox.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height);
  expect(dateBox.x).toBeCloseTo(nameBox.x, 0);
  expect(await second.evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true);
});

test('opening model trials does not start a billable execution', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/playground') requests.push(request.url());
  });
  for (const slug of [modelSlug, 'media-image-v1', 'media-video-v1']) {
    await page.goto(`/models/${slug}#playground`);
    await expect(page.locator('#studio')).toBeVisible();
  }
  expect(requests).toEqual([]);
});

test('integration tabs preserve exact code and support keyboard navigation', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(`/models/${modelSlug}#integration`);
  const integration = page.locator('#integration');
  const language = integration.getByRole('tab', { name: 'TypeScript', exact: true });
  await language.click();
  await expect(language).toHaveAttribute('aria-selected', 'true');
  const code = integration.locator('pre code');
  const source = await code.textContent();
  if (!source) throw new Error('CMS fixture must publish a TypeScript example');
  await integration.getByRole('button', { name: 'Copy code', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(source);
  await language.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(integration.getByRole('tab', { name: 'cURL', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('sticky detail navigation marks the current section after following its anchor', async ({
  page,
}) => {
  const resume = Promise.withResolvers<void>();
  await page.route('**/api/auth/restore', async (route) => {
    await resume.promise;
    await route.continue();
  });
  const restoring = page.waitForRequest('**/api/auth/restore');
  const navigation = page.getByRole('navigation', { name: 'Model details' });
  const api = navigation.locator('a[href="#integration"]');
  const studio = page.locator('#studio');
  let loadingHeight: number;
  try {
    await page.goto(`/models/${modelSlug}`);
    await restoring;
    await page.evaluate(() => document.fonts.ready);
    loadingHeight = await studio.evaluate((node) => node.clientHeight);
    await api.click();
    await expect(api).toHaveAttribute('aria-current', 'location');
  } finally {
    resume.resolve();
  }
  await expect(
    page.locator('#studio').getByRole('textbox', { name: 'Message', exact: true }),
  ).toBeVisible();
  expect(await studio.evaluate((node) => node.clientHeight)).toBe(loadingHeight);
  await expect(page.locator('#integration')).toBeInViewport({ ratio: 0.5 });
  await expect(api).toHaveAttribute('aria-current', 'location');
  const pricing = navigation.getByRole('link', { name: 'Pricing', exact: true });
  await expect(pricing).toHaveAttribute('href', '#pricing');
  await page
    .getByRole('navigation', { name: 'Pricing', exact: true })
    .locator('a[href="#pricing"]')
    .click();
  await expect(page).toHaveURL(/#pricing$/);
  await expect(page.locator('#pricing')).toBeInViewport();
  await expect(pricing).toHaveAttribute('aria-current', 'location');
  for (const id of ['overview', 'pricing', 'studio']) {
    const link = navigation.locator(`a[href="#${id}"]`);
    await link.click();
    await expect(link).toHaveAttribute('aria-current', 'location');
  }
});

const locale = 'en';

test('Responses and Anthropic tabs load their own published code', async ({ page }) => {
  await page.goto(localizedPath(locale, `/models/${modelSlug}#integration`));
  const integration = page.locator('#integration');
  await expect(integration.getByRole('tab', { name: 'OpenAI API', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const completions = integration.getByRole('tab', { name: 'Completions API', exact: true });
  const responses = integration.getByRole('tab', { name: 'Responses API', exact: true });
  const anthropic = integration.getByRole('tab', { name: 'Anthropic API', exact: true });
  await expect(completions).toHaveAttribute('aria-selected', 'true');
  await expect(responses).toBeEnabled();
  await expect(anthropic).toBeEnabled();
  const code = await integration.locator('pre code').textContent();
  await responses.click();
  await expect(responses).toHaveAttribute('aria-selected', 'true');
  await expect(integration.getByRole('tab', { name: 'OpenAI API', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(integration.locator('pre code')).toContainText('responses');
  await expect(integration.locator('pre code')).not.toHaveText(code ?? '');
  await anthropic.click();
  await expect(integration.getByRole('tab', { name: 'Messages API', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(integration.locator('pre code')).toContainText('messages');
  await expect(integration.locator('pre code')).not.toHaveText(code ?? '');
  await integration.getByRole('tab', { name: 'Python', exact: true }).click();
  await expect(integration.locator('pre code')).toContainText('python:');
  await integration.getByRole('tab', { name: 'OpenAI API', exact: true }).click();
  await expect(completions).toHaveAttribute('aria-selected', 'true');
  await expect(integration.locator('pre code')).toHaveText(code ?? '');
});

test('detail examples disclose more without replacing published prompts', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/models/demo-lyra-text-v1');
  await page
    .getByRole('navigation', { name: 'Model details' })
    .getByRole('link', { name: 'Use Cases', exact: true })
    .click();
  const gallery = page.locator('#model-examples');
  const tabs = gallery.locator('button[aria-pressed]:visible');
  await expect(tabs).toHaveCount(4);
  const copy = gallery.getByRole('button', { name: /Copy · Example prompt/ });
  await expect(copy).toHaveCount(1);
  await copy.click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('  Retain the leading spaces.\nSecond line.');
  await gallery.getByRole('button', { name: 'Load more', exact: true }).click();
  await expect(tabs).toHaveCount(5);
  await tabs.nth(4).click();
  await expect(gallery.getByRole('heading', { name: 'Published case 5' })).toBeVisible();
});

test('pricing and model introduction use separate full-width rows on desktop and mobile', async ({
  page,
}) => {
  await page.goto(`/models/${modelSlug}#pricing`);
  const navigation = page.getByRole('navigation', { name: 'Model details' });
  await expect(navigation.getByRole('link', { name: 'Pricing' })).toHaveAttribute(
    'aria-current',
    'location',
  );
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const price = await page.locator('#pricing').boundingBox();
    const about = await page.locator('#overview').boundingBox();
    const studio = await page.locator('#studio').boundingBox();
    if (!price || !about || !studio)
      throw new Error('Expected pricing, overview and trial sections');
    expect(price.width).toBeCloseTo(studio.width, 0);
    expect(about.width).toBeCloseTo(studio.width, 0);
    expect(about.y + about.height).toBeLessThan(price.y);
    for (const id of ['overview', 'pricing']) {
      const link = navigation.locator(`a[href="#${id}"]`);
      await link.click();
      await expect(link).toHaveAttribute('aria-current', 'location');
      await expect(page.locator(`#${id} h2`).first()).toBeInViewport();
      await expect
        .poll(async () => {
          const bar = await navigation.boundingBox();
          const target = await page.locator(`#${id}`).boundingBox();
          if (!bar || !target) throw new Error('Section navigation and target must be visible');
          return target.y - (bar.y + bar.height);
        })
        .toBeGreaterThanOrEqual(0);
    }
  }
});

test('the full Credits estimate stays visible on a narrow model page', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto(`/models/${modelSlug}`);
  const estimate = page.getByText(/^[\d,.]+ Credits$/);
  await expect(estimate).toBeVisible();
  await page.getByRole('button', { name: /Long doc/ }).click();
  await estimate.scrollIntoViewIfNeeded();
  await expect(estimate).toBeInViewport({ ratio: 1 });
  expect(await estimate.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('a narrow rate table fits without horizontal scrolling when every comparison is empty', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/models/${modelSlug}#pricing`);
  const table = page.locator('#pricing').getByRole('table');
  await expect(table.getByRole('columnheader')).toHaveText(['Specifications', 'Price']);
  await expect(table.getByRole('row', { name: /Input.*100 credits/ })).toBeVisible();
  expect(
    await table.evaluate(
      (el) => el.parentElement && el.parentElement.scrollWidth <= el.parentElement.clientWidth,
    ),
  ).toBe(true);
});

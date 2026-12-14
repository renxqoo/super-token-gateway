import { expect, test } from './support/browser-fixture';

import { modelId, modelName, modelSlug } from './support/content-publication';

test('every published model has a direct detail route and unknown slugs return a real 404', async ({
  page,
}) => {
  for (const [slug, name] of [
    [modelSlug, modelName],
    ['demo-orion-text-v1', 'Local Demo Orion'],
    ['demo-lyra-text-v1', 'Local Demo Lyra'],
  ]) {
    const response = await page.goto(`/models/${slug}`);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${name} API`);
    const priceCard = page.getByRole('navigation', { name: 'Pricing', exact: true });
    await expect(priceCard.getByRole('link')).toHaveCount(1);
    const integration = page.locator('#integration');
    await expect(
      integration.getByRole('heading', { name: `How to Integrate the ${name} API` }),
    ).toBeVisible();
    const key = integration.getByRole('link', { name: /Manage API keys/ });
    const docs = integration.getByRole('link', { name: /Read the documentation/ });
    await expect(key).toBeVisible();
    await expect(docs).toHaveCSS(
      'font-size',
      await key.evaluate((el) => getComputedStyle(el).fontSize),
    );
    await page
      .getByRole('navigation', { name: 'Pricing', exact: true })
      .locator('a[href="#pricing"]')
      .click();
    if (slug === 'demo-lyra-text-v1') {
      await expect(page.locator('#pricing')).toContainText('No public quote');
      await expect(page.locator('#pricing').getByRole('table')).toHaveCount(0);
      await expect(
        page.locator('#overview dl').getByText('Context window', { exact: true }),
      ).toBeVisible();
    } else {
      await expect(
        page.locator('#pricing').getByRole('table', { name: 'Pricing', exact: true }),
      ).toBeVisible();
    }
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(
      /Local simulation|Interactive demo|Sample usage and pricing/,
    );
  }
  const missing = await page.goto('/models/not-a-model');
  expect(missing?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'This page could not be found' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Browse models', exact: true })).toHaveAttribute(
    'href',
    '/models',
  );
});

test('model ID copy, integration and catalog return preserve the published identity', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(`/models/${modelSlug}`);
  await expect(page.getByRole('button', { name: /^(Save |Unsave )/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Copy model ID', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(modelId);
  await page
    .locator('.model-detail-page nav')
    .getByRole('link', { name: 'API access', exact: true })
    .click();
  await expect(page.locator('#integration pre').first()).toContainText(modelId);
  await expect(page.locator('#integration pre').first()).toHaveAttribute('dir', 'ltr');
  await page.goto(new URL('#studio', page.url()).href);
  await expect(page.locator('#studio').getByLabel('Message', { exact: true })).toBeEnabled();
  await page.getByRole('link', { name: 'Back to model catalog', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Saved/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: modelName, exact: true })).toBeVisible();
});

test('catalog titles open safe tabs and detail catalog navigation retains the complete filter context', async ({
  page,
}) => {
  await page.goto('/models?search=MiniMax&task=chat&sort=name');
  const opened = page.waitForEvent('popup');
  await page.getByRole('link', { name: `View ${modelName} details`, exact: true }).click();
  const detail = await opened;
  try {
    await expect(detail).toHaveURL(
      (url) =>
        url.pathname === `/models/${modelSlug}` &&
        url.searchParams.get('catalog') === '/models?search=MiniMax&task=chat&sort=name',
    );
    expect(await detail.evaluate(() => window.opener === null)).toBe(true);
    await detail.getByRole('link', { name: 'Back to model catalog', exact: true }).click();
    await expect(detail).toHaveURL(
      (url) =>
        url.pathname === '/models' &&
        url.searchParams.get('search') === 'MiniMax' &&
        url.searchParams.get('task') === 'chat' &&
        url.searchParams.get('sort') === 'name',
    );
    await expect(detail.getByRole('searchbox')).toHaveValue('MiniMax');
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/models\?search=MiniMax&task=chat&sort=name$/);
  } finally {
    await detail.close();
  }
});

test('published model detail and catalog navigation remain useful without JavaScript', async ({
  browser,
  baseURL,
  watchStylesheets,
}) => {
  if (!baseURL) throw new Error('Test base URL is required');
  const context = await browser.newContext({ javaScriptEnabled: false, ignoreHTTPSErrors: false });
  watchStylesheets(context);
  try {
    const page = await context.newPage();
    await page.goto(`${baseURL}/zh/models?search=MiniMax`);
    const opened = page.waitForEvent('popup');
    await page.getByRole('link', { name: `查看 ${modelName} 详情`, exact: true }).click();
    const detail = await opened;
    await expect(detail.getByRole('heading', { level: 1 })).toHaveText(`${modelName} API`);
    await expect(detail.locator('#pricing').getByRole('table')).toBeVisible();
    for (const id of ['pricing', 'overview']) {
      await detail.locator(`[data-model-workspace] a[href="#${id}"]`).click();
      await expect(detail.locator(`#${id}`)).toBeInViewport();
    }
    await expect(detail.getByRole('link', { name: '返回模型广场', exact: true })).toHaveAttribute(
      'href',
      '/zh/models?search=MiniMax',
    );
    await expect(page).toHaveURL(/\/zh\/models\?search=MiniMax$/);
  } finally {
    await context.close();
  }
});

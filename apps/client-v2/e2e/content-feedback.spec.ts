import { expect, test } from './support/browser-fixture';

test.afterEach(async ({ request }) => {
  expect((await request.post('/__content-control', { data: { reset: true } })).ok()).toBe(true);
});

test('regression: localized interface timeout keeps the model page and original address', async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  expect(
    (await request.post('/__content-control', { data: { localizedInterfaceStalled: true } })).ok(),
  ).toBe(true);
  const response = await page.goto('/zh/models/demo-orion-text-v1?catalog=%2Fmodels');
  expect(response?.status()).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page.getByRole('banner')).toHaveCount(1);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Local Demo Orion API', exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/zh\/models\/demo-orion-text-v1\?catalog=%2Fmodels$/);
  expect(errors).toEqual([]);
  expect((await request.post('/__content-control', { data: { reset: true } })).ok()).toBe(true);
  await page.reload();
  await expect(page.getByRole('banner').locator('a[href="/zh/pricing"]')).toBeVisible();
});

test('regression: localized interface timeout during client navigation keeps the requested page', async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(/\/zh\/pricing\?/, async (route) => {
    if (route.request().headers()['next-router-prefetch']) await route.abort();
    else await route.continue();
  });
  await page.goto('/zh/models');
  const pricing = page.getByRole('banner').locator('a[href="/zh/pricing"]');
  await expect(pricing).toBeVisible();
  expect(
    (await request.post('/__content-control', { data: { localizedInterfaceStalled: true } })).ok(),
  ).toBe(true);
  const flight = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/pricing') &&
      response.request().headers()['rsc'] === '1' &&
      !response.request().headers()['next-router-prefetch'],
  );
  await pricing.click();
  expect((await flight).status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: '暂时无法加载内容' })).toBeVisible();
  await expect(page).toHaveURL(/\/zh\/pricing$/);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: '网站建设中', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
  expect((await request.post('/__content-control', { data: { reset: true } })).ok()).toBe(true);
  await page.getByRole('main').getByRole('button', { name: '重新加载' }).click();
  await expect(page.locator('#pricing-page-title')).toBeVisible();
  await expect(page.getByRole('banner').locator('a[href="/zh/pricing"]')).toBeVisible();
});

test('retry restores published models after a catalog service failure', async ({
  page,
  request,
}) => {
  expect((await request.post('/__content-control', { data: { unavailable: true } })).ok()).toBe(
    true,
  );
  await page.goto('/models');
  const models = page.getByRole('main').getByRole('listitem');
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  await expect(retry).toBeEnabled();
  await expect(models).toHaveCount(0);

  expect((await request.post('/__content-control', { data: { reset: true } })).ok()).toBe(true);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(models).toHaveCount(10);
  await expect(
    models.getByRole('heading', { name: 'MiniMax M3.1 Flash', exact: true }),
  ).toBeVisible();
});

test('regression: a CMS outage preserves the page shell and reload restores published results', async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  expect(
    (await request.post('/__content-control', { data: { publicationUnavailable: true } })).ok(),
  ).toBe(true);
  const response = await page.goto('/models');
  expect(response?.status()).toBe(200);
  expect(response?.headers()['cache-control']).toContain('no-store');
  await expect(page.getByRole('banner')).toHaveCount(1);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(
    page.getByRole('heading', { name: 'Website under construction', exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Local Demo Orion', exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/models$/);
  expect(errors).toEqual([]);
  expect((await request.post('/__content-control', { data: { reset: true } })).ok()).toBe(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Local Demo Orion', exact: true })).toBeVisible();
});

test('regression: client navigation during a CMS outage keeps the requested page', async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(/\/pricing\?/, async (route) => {
    if (route.request().headers()['next-router-prefetch']) await route.abort();
    else await route.continue();
  });
  await page.goto('/models');
  const pricing = page.getByRole('banner').locator('a[href="/pricing"]');
  await expect(pricing).toBeVisible();
  expect(
    (await request.post('/__content-control', { data: { publicationUnavailable: true } })).ok(),
  ).toBe(true);
  const flight = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/pricing') &&
      response.request().headers()['rsc'] === '1' &&
      !response.request().headers()['next-router-prefetch'],
  );
  await pricing.click();
  expect(await (await flight).finished()).toBeNull();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Unable to load this content' }),
  ).toBeVisible();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/pricing$/);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(
    page.getByRole('heading', { name: 'Website under construction', exact: true }),
  ).toHaveCount(0);
  expect((await request.post('/__content-control', { data: { reset: true } })).ok()).toBe(true);
  await page.getByRole('main').getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('#pricing-page-title')).toBeVisible();
  expect(errors).toEqual([]);
});

test('regression: a missing CMS navigation field keeps the real homepage visible', async ({
  page,
  request,
}) => {
  expect(
    (await request.post('/__content-control', { data: { navigationMissing: true } })).ok(),
  ).toBe(true);
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole('heading', { level: 1, name: 'One AI API for image, video and LLM models' }),
  ).toBeVisible();
  await expect(page.getByRole('banner').locator('nav a')).toHaveCount(0);
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/);
});

for (const path of ['/', '/login', '/register', '/pricing']) {
  test(`regression: a CMS outage keeps ${path} renderable without runtime errors`, async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    expect(
      (await request.post('/__content-control', { data: { publicationUnavailable: true } })).ok(),
    ).toBe(true);
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    expect(await response?.finished()).toBeNull();
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(
      page.getByRole('heading', { name: 'Website under construction', exact: true }),
    ).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

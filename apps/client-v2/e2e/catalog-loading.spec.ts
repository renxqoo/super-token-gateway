import { expect, test } from './support/browser-fixture';

test('manual load enables near-bottom append, preserves existing cards and reports the end', async ({
  page,
}) => {
  const catalog = page.getByRole('main');
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pages: number[] = [];
  await page.route('**/api/content-models?*', async (route) => {
    const number = Number(new URL(route.request().url()).searchParams.get('page'));
    pages.push(number);
    if (number === 2) await held;
    await route.continue();
  });
  try {
    await page.goto('/models?limit=2');
    await expect(catalog.getByRole('listitem')).toHaveCount(2);
    await page.getByRole('button', { name: 'Load more', exact: true }).scrollIntoViewIfNeeded();
    expect(pages).toEqual([]);
    await page.getByRole('button', { name: 'Load more', exact: true }).click();
    await expect(catalog.getByRole('listitem')).toHaveCount(2);
    await expect.poll(() => pages).toEqual([2]);
    release();
    for (let count = 4; count <= 8; count += 2) {
      await expect.poll(() => catalog.getByRole('listitem').count()).toBeGreaterThanOrEqual(count);
      await page.keyboard.press('End');
    }
    await expect(catalog.getByRole('listitem')).toHaveCount(10);
    await expect(catalog.getByRole('button', { name: 'Load more' })).toHaveCount(0);
    expect(pages).toEqual([2, 3, 4, 5]);
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/models\?limit=2$/);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('append failure preserves cards and requires manual retry', async ({ page }) => {
  const catalog = page.getByRole('main');
  let requests = 0;
  await page.route('**/api/content-models?*', async (route) => {
    requests++;
    if (requests === 1)
      await route.fulfill({ status: 503, json: { error: 'catalog_unavailable' } });
    else await route.continue();
  });
  await page.goto('/models?limit=5');
  await page.getByRole('button', { name: 'Load more', exact: true }).click();
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible();
  await expect(catalog.getByRole('listitem')).toHaveCount(5);
  expect(requests).toBe(1);
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(catalog.getByRole('listitem')).toHaveCount(10);
});

test('pagination code loading times out without a late request and remains retryable', async ({
  page,
}) => {
  const catalog = page.getByRole('main');
  await page.goto('/models?limit=5');
  await expect(catalog.getByRole('listitem')).toHaveCount(5);
  await page.clock.install();
  const held = Promise.withResolvers<void>();
  let modules = 0;
  let requests = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/content-models') requests++;
  });
  await page.route(/\/_next\/.*\.js(?:\?.*)?$/, async (route) => {
    modules++;
    await held.promise;
    await route.continue();
  });
  try {
    await catalog.getByRole('button', { name: 'Load more', exact: true }).click();
    await expect.poll(() => modules).toBeGreaterThan(0);
    await page.clock.fastForward(15001);
    await expect(catalog.getByRole('alert')).toBeVisible();
    await expect(catalog.getByRole('button', { name: 'Try again', exact: true })).toBeEnabled();
    await expect(catalog.getByRole('listitem')).toHaveCount(5);
    expect(requests).toBe(0);
    held.resolve();
    await page.unrouteAll({ behavior: 'wait' });
    await catalog.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(catalog.getByRole('listitem')).toHaveCount(10);
    expect(requests).toBe(1);
  } finally {
    held.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('catalog pagination remains usable without Promise.withResolvers', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(Promise, 'withResolvers');
  });
  await page.goto('/models?limit=5');
  const catalog = page.getByRole('main');
  await expect(catalog.getByRole('listitem')).toHaveCount(5);
  await catalog.getByRole('button', { name: 'Load more', exact: true }).click();
  await expect(catalog.getByRole('listitem')).toHaveCount(10);
});

test('pagination recovers from a script download failure when the user retries', async ({
  page,
}) => {
  await page.goto('/models?limit=5');
  const catalog = page.getByRole('main');
  let failScripts = true;
  let requests = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/content-models') requests++;
  });
  await page.route(/\/_next\/.*\.js(?:\?.*)?$/, async (route) => {
    if (failScripts) await route.fulfill({ status: 503, body: 'Unavailable' });
    else await route.continue();
  });
  await catalog.getByRole('button', { name: 'Load more', exact: true }).click();
  await expect(catalog.getByRole('alert')).toBeVisible();
  await expect(catalog.getByRole('listitem')).toHaveCount(5);
  expect(requests).toBe(0);
  failScripts = false;
  await catalog.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(catalog.getByRole('listitem')).toHaveCount(10);
  expect(requests).toBe(1);
});

import type { Page } from '@playwright/test';
import { expect, test } from './support/browser-fixture';
import { assertPageScrollable } from './assert-page-scrollable';
import { modelId, modelName, modelSlug } from './support/content-publication';

test('the selected Audio filter is fully visible when opening the catalog on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/models?category=audio');
  const group = page.getByRole('group', { name: 'Category' });
  const audio = group.getByRole('button', { name: 'Audio', pressed: true });
  await expect(audio).toBeEnabled();
  await expect(audio).toBeInViewport({ ratio: 1 });
  await expect(group.getByRole('button', { name: 'All', exact: true })).toBeInViewport({
    ratio: 1,
  });
});

test('a logo published as a catalog cover fits the card without cropping or enlargement', async ({
  page,
}) => {
  await page.goto('/models?search=Lyra');
  const logo = page.getByRole('link', { name: 'View Local Demo Lyra details' }).locator('img');
  await expect(logo).toBeVisible();
  await expect(logo).toHaveCSS('object-fit', 'contain');
  expect(await logo.evaluate((el: HTMLImageElement) => el.clientWidth)).toBeLessThanOrEqual(128);
});

for (const view of ['List', 'Table'] as const) {
  test(`regression: ${view} view does not prefetch model details before a click`, async ({
    page,
  }) => {
    const prefetched: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith('/models/') && request.headers()['next-router-prefetch'])
        prefetched.push(url.pathname);
    });

    await page.goto('/models?search=MiniMax');
    await page.getByRole('button', { name: view, exact: true }).click();
    if (view === 'Table')
      await page
        .getByRole('table', { name: 'Models', exact: true })
        .getByRole('link', {
          name: modelName,
          exact: true,
        })
        .hover();
    const details = page.getByRole('link', { name: `View ${modelName} details`, exact: true });
    await details.hover();
    await page.waitForTimeout(750);
    expect(prefetched).toEqual([]);

    const opened = page.waitForEvent('popup');
    await details.click();
    const detail = await opened;
    try {
      await expect(detail.getByRole('heading', { level: 1 })).toHaveText(`${modelName} API`);
      await expect(detail).toHaveURL(
        (url) =>
          url.pathname === `/models/${modelSlug}` &&
          url.searchParams.get('catalog') === '/models?search=MiniMax',
      );
    } finally {
      await detail.close();
    }
  });
}

test('catalog sorting survives category and search changes and applies to the full server result', async ({
  page,
}) => {
  await page.goto('/models?limit=2&availableOnly=true');
  await page.getByRole('combobox', { name: 'Sort by' }).click();
  await page.getByRole('option', { name: 'Name: A–Z', exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('sort') === 'name');
  await page
    .getByRole('group', { name: 'Category' })
    .getByRole('button', { name: 'Text', exact: true })
    .click();
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get('category') === 'text' &&
      url.searchParams.get('sort') === 'name' &&
      url.searchParams.get('availableOnly') === 'true',
  );
  await page.getByRole('searchbox').fill('MiniMax');
  await page.getByRole('searchbox').press('Enter');
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get('search') === 'MiniMax' && url.searchParams.get('sort') === 'name',
  );
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1);
  const card = page.getByRole('link', { name: `View ${modelName} details`, exact: true });
  await expect(card.getByRole('heading', { name: modelName, exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('searchbox')).toHaveValue('');
});

test('catalog search, model details and integration preserve the submitted API query in one journey', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/models');
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(10);
  await page.keyboard.press('/');
  await expect(page.getByRole('searchbox')).toBeFocused();
  await page.getByRole('searchbox').fill('MiniMax');
  await page.getByRole('searchbox').press('Enter');
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1);
  await expect(page).toHaveURL((url) => url.searchParams.get('search') === 'MiniMax');
  const query = new URL(page.url()).search.slice(1);
  const opened = page.waitForEvent('popup');
  await page.getByRole('link', { name: `View ${modelName} details`, exact: true }).click();
  const detail = await opened;
  detail.on('pageerror', (error) => errors.push(error.message));
  try {
    await expect(detail).toHaveURL(
      (url) =>
        url.pathname === `/models/${modelSlug}` &&
        url.searchParams.get('catalog') === `/models?${query}`,
    );
    await expect(detail.getByRole('heading', { level: 1 })).toHaveText(`${modelName} API`);
    await expect(detail.getByRole('dialog')).toHaveCount(0);
    expect(await detail.evaluate(() => window.opener === null)).toBe(true);
    await detail
      .getByRole('navigation', { name: 'Pricing', exact: true })
      .locator('a[href="#pricing"]')
      .click();
    await expect(detail.locator('#pricing').getByRole('table', { name: 'Pricing' })).toBeVisible();
    await expect(detail.locator('#overview dl').getByText('Maximum output')).toBeVisible();
    await expect(detail.getByLabel('Input tokens', { exact: true })).toHaveCount(0);
    await detail
      .getByRole('navigation', { name: 'Model details', exact: true })
      .getByRole('link', { name: 'API access', exact: true })
      .click();
    await expect(detail.locator('#integration pre').first()).toContainText(modelId);
    await detail.getByRole('link', { name: 'Back to model catalog', exact: true }).click();
    await expect(detail).toHaveURL(
      (url) => url.pathname === '/models' && url.search.slice(1) === query,
    );
    await expect(detail.getByRole('searchbox')).toHaveValue('MiniMax');
    await expect(detail.getByRole('main').getByRole('listitem')).toHaveCount(1);
    await expect(detail.getByRole('dialog')).toHaveCount(0);
  } finally {
    await detail.close();
  }
  await expect(page.getByRole('searchbox')).toHaveValue('MiniMax');
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1);
  await assertPageScrollable(page);
  expect(errors).toEqual([]);
});

test('untrusted query text remains literal data and cannot create prototype filters or execute markup', async ({
  page,
}) => {
  await page.goto('/models?search=%3Cscript%3Ewindow.injected%3Dtrue%3C%2Fscript%3E');
  await expect(page.getByRole('heading', { name: 'No models match these filters.' })).toBeVisible();
  await expect(page.getByRole('searchbox')).toHaveValue('<script>window.injected=true</script>');
  expect(await page.evaluate(() => Reflect.get(window, 'injected'))).toBeUndefined();
  const response = await page.goto(
    '/models?developer=__proto__&capability=constructor&sort=toString',
  );
  expect(response?.status()).toBe(404);
  const directives = await page
    .locator('meta[name=robots]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('content')));
  expect(directives.length).toBeGreaterThan(0);
  for (const directive of directives) expect(directive).toMatch(/noindex/);
  expect(await page.evaluate(() => Reflect.get(window, 'injected'))).toBeUndefined();
});

test('B-CAT-2 returning from docs restores the latest submitted search instead of cached SSR state', async ({
  page,
}) => {
  await page.route('https://docs.oneaster.ai/en', async (route) => {
    await route.fulfill({ contentType: 'text/html', body: '<title>Documentation</title>' });
  });
  await page.goto('/models?search=MiniMax');
  await expect(page.getByRole('searchbox')).toHaveValue('MiniMax');
  await page.getByRole('searchbox').fill('Orion');
  await page.getByRole('searchbox').press('Enter');
  await expect(page).toHaveURL((url) => url.searchParams.get('search') === 'Orion');
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'Docs', exact: true })
    .click();
  await expect(page).toHaveURL('https://docs.oneaster.ai/en');
  await page.goBack();
  await expect(page).toHaveURL((url) => url.searchParams.get('search') === 'Orion');
  await expect(page.getByRole('searchbox')).toHaveValue('Orion');
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Local Demo Orion', exact: true })).toBeVisible();
});

async function holdCatalogScripts(page: Page) {
  let release!: () => void;
  let requested!: () => void;
  const scripts = new Promise<void>((resolve) => {
    release = resolve;
  });
  const request = new Promise<void>((resolve) => {
    requested = resolve;
  });
  await page.route('**/_next/**/*.js', async (route) => {
    requested();
    await scripts;
    await route.continue();
  });
  return { release, request };
}

test('catalog cannot lose the first type change before hydration while native detail links stay usable', async ({
  page,
}) => {
  const scripts = await holdCatalogScripts(page);
  try {
    await page.goto('/models?limit=2&page=2', { waitUntil: 'commit' });
    await scripts.request;
    await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(2);
    const filters = page.getByRole('group', { name: 'Category' }).getByRole('button');
    await expect(filters).toHaveCount(5);
    for (const filter of await filters.all()) await expect(filter).toBeDisabled();
    await expect(page.getByRole('searchbox')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Load more', exact: true })).toBeDisabled();
    const details = page.getByRole('link', { name: /^View .* details$/ }).first();
    const opened = page.waitForEvent('popup');
    await details.click();
    const detail = await opened;
    try {
      await expect(detail.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(detail).toHaveURL((url) => /^\/models\/[^/]+$/.test(url.pathname));
    } finally {
      await detail.close();
    }
    scripts.release();
    await page.getByRole('button', { name: 'Image', exact: true }).click();
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('category') === 'image' &&
        url.searchParams.get('page') === '1' &&
        url.searchParams.get('limit') === '2',
    );
    await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1);
    await expect(
      page.getByRole('heading', { name: 'Image task fixture', exact: true }),
    ).toBeVisible();
  } finally {
    scripts.release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('empty catalog recovers by clearing search after hydration without a clear-filters button', async ({
  page,
}) => {
  const scripts = await holdCatalogScripts(page);
  try {
    await page.goto('/models?search=no-published-model-match', { waitUntil: 'commit' });
    await scripts.request;
    await expect(
      page.getByRole('heading', { name: 'No models match these filters.', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Clear all filters', exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByRole('searchbox')).toBeDisabled();
    scripts.release();
    await page.getByRole('searchbox').fill('');
    await page.getByRole('searchbox').press('Enter');
    await expect(page).toHaveURL(
      (url) => url.pathname === '/models' && !url.searchParams.has('search'),
    );
    await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(10);
  } finally {
    scripts.release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

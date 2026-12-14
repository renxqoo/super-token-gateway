import { localizedPath } from '../src/lib/localized-path';
import { expect, test } from './support/browser-fixture';
import { isRecord } from '../src/lib/validation';
import { testMessages } from '../src/i18n/testing/messages';

const locale = 'en';

test('after pagination, the table crosses out official rates below the discount and cards show sale prices', async ({
  page,
}) => {
  const copy = testMessages[locale];
  await page.goto(localizedPath(locale, `/models?category=text&limit=2`));
  await page.getByRole('button', { name: copy.catalog.loadMore, exact: true }).click();
  const card = page
    .getByRole('main')
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: 'GPT-6 Sol', exact: true }) });
  await expect(card.getByText('90', { exact: true })).toBeVisible();
  await expect(card.getByText('450', { exact: true })).toBeVisible();
  await expect(card.getByText('675', { exact: true })).toHaveCount(0);
  await expect(card.getByText(/Reference price|Official price/)).toHaveCount(0);
  await expect(card.getByText('200', { exact: true })).toHaveCount(0);
  await expect(card.getByText('1,000', { exact: true })).toHaveCount(0);
  await expect(card.getByText(copy.catalog.directory.perMillion, { exact: true })).toHaveCount(1);
  const href = await card.getByRole('link').first().getAttribute('href');
  if (!href) throw new Error('Missing detail link');
  await page.getByRole('button', { name: copy.catalog.views.table, exact: true }).click();
  const tableRow = page
    .getByRole('table')
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: 'GPT-6 Sol', exact: true }) });
  const priceCell = tableRow.getByRole('cell').nth(0);
  const discountCell = tableRow.getByRole('cell').nth(1);
  await expect(priceCell).toContainText('Input 90 / Output 450');
  await expect(priceCell).not.toContainText('1,000');
  await expect(discountCell.getByText('Input 200 / Output 1,000', { exact: true })).toHaveCSS(
    'text-decoration-line',
    'line-through',
  );
  await expect(discountCell).toHaveText(/55% OFF\s*Input 200 \/ Output 1,000/);
  await expect(
    discountCell.getByText(copy.catalog.directory.perMillion, { exact: true }),
  ).toBeVisible();
  await page.goto(href);
  const pricing = page.locator('#pricing');
  for (const [direction, bound, amount, reference] of [
    [copy.catalog.input, '≤ 272,000', '90', '200'],
    [copy.catalog.output, '≤ 272,000', '450', '1,000'],
    [copy.catalog.input, '> 272,000', '180', '400'],
    [copy.catalog.output, '> 272,000', '675', '1,500'],
  ] as const) {
    const row = pricing.getByRole('row').filter({ hasText: direction }).filter({ hasText: bound });
    await expect(row).toHaveCount(1);
    await expect(row.getByText(amount, { exact: true })).toBeVisible();
    const benchmark = row.getByRole('cell').nth(1);
    await expect(benchmark.locator('del').getByText(reference, { exact: true })).toHaveCSS(
      'text-decoration-line',
      'line-through',
    );
    const savings = row.getByRole('cell').nth(2);
    await expect(savings).toContainText('55%');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(pricing.getByRole('table')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  const firstSpec = pricing.getByRole('rowheader').first();
  await page
    .getByRole('navigation', { name: 'Model details' })
    .getByRole('link', { name: 'Pricing' })
    .click();
  await expect(firstSpec).toBeInViewport({ ratio: 1 });
  const initialX = await firstSpec.evaluate((element) => element.getBoundingClientRect().x);
  expect(
    await pricing.getByRole('table').evaluate((table) => {
      const container = table.parentElement;
      if (!container) return false;
      container.scrollLeft =
        document.documentElement.dir === 'rtl' ? -container.scrollWidth : container.scrollWidth;
      return Math.abs(container.scrollLeft) > 0;
    }),
  ).toBe(true);
  expect(await firstSpec.evaluate((element) => element.getBoundingClientRect().x)).toBeCloseTo(
    initialX,
    0,
  );
  await expect(firstSpec).toBeInViewport({ ratio: 1 });
  await expect(pricing.getByRole('columnheader', { name: 'Discount' })).toBeInViewport({
    ratio: 1,
  });
});

test('minimum card prices keep their matching standard price after pagination', async ({
  page,
}) => {
  let name = '';
  await page.route('**/api/content-models?*', async (route) => {
    const response = await route.fetch();
    const data: unknown = await response.json();
    if (!isRecord(data) || !Array.isArray(data.docs)) throw new Error('Missing catalog fixture');
    const model: unknown = data.docs.find(
      (entry: unknown) => isRecord(entry) && typeof entry.modelId === 'string',
    );
    if (!isRecord(model) || typeof model.name !== 'string' || typeof model.modelId !== 'string')
      throw new Error('Missing available pagination fixture');
    const { name: modelName, modelId } = model;
    name = modelName;
    data.pricing = {
      status: 'available',
      models: [
        {
          pricingStatus: 'available',
          summaries: [
            {
              discounted: true,
              category: 'image',
              unit: 'image',
              minimum: '35000',
              maximum: '70000',
              resolution: '1K',
              standardPriceMicro: '70000',
              discount: 0.5,
            },
          ],
          directoryPrice: {
            kind: 'single',
            rate: {
              discounted: true,
              priceMicro: '35000',
              unit: 'image',
              resolution: '1K',
              standardPriceMicro: '70000',
            },
            discount: 0.5,
          },
          modelId,
          modelName: modelId,
          available: true,
          priceVersion: 1,
          rows: [
            {
              discounted: true,
              category: 'image',
              discount: 0.65,
              durationPrices: [],
              durations: [],
              generateAudio: null,
              code: 'image-high',
              unit: 'image',
              priceMicro: '70000',
              standardPriceMicro: '200000',
              resolution: '2K',
            },
            {
              discounted: true,
              category: 'image',
              discount: 0.5,
              durationPrices: [],
              durations: [],
              generateAudio: null,
              code: 'image-low',
              unit: 'image',
              priceMicro: '35000',
              standardPriceMicro: '70000',
              resolution: '1K',
            },
          ],
        },
      ],
    };
    await route.fulfill({ response, json: data });
  });
  await page.goto('/models?limit=5');
  const main = page.getByRole('main');
  await expect(main.getByRole('listitem')).toHaveCount(5);
  await main.getByRole('button', { name: 'Load more', exact: true }).click();
  await expect(main.getByRole('listitem')).toHaveCount(10);
  const card = main
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
  await expect(card.getByText('3.5', { exact: true })).toBeVisible();
  await expect(card.locator('del')).toContainText('7');
  await expect(card.getByText('OFF').locator('..')).toContainText('50% OFF');
  await expect(card.getByText('20', { exact: true })).toHaveCount(0);
  await main.getByRole('button', { name: 'Table', exact: true }).click();
  const row = main
    .getByRole('table')
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name, exact: true }) });
  await expect(row).toContainText('3.5');
  await expect(
    row.getByRole('cell', { name: '50% OFF Official price 7', exact: true }),
  ).toBeVisible();
  await expect(row.locator('del')).toHaveText('7');
  await main.getByRole('button', { name: 'List', exact: true }).click();
  await expect(card.getByText('OFF').locator('..')).toContainText('50% OFF');
});

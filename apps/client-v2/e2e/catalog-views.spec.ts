import { localizedPath } from '../src/lib/localized-path';
import { expect, test } from './support/browser-fixture';
import { readPublishedTestMessages } from '../src/i18n/testing/published-messages';

const locale = 'en';

test('catalog restores the selected audio category on back navigation', async ({ page }) => {
  const messages = readPublishedTestMessages(locale);
  await page.goto(localizedPath(locale, `/models?category=audio`));
  const categories = page.getByRole('group', {
    name: messages.catalog.publishedFilters.category,
  });
  const selected = categories.getByRole('button', {
    name: messages.catalog.publishedCategories.audio,
    exact: true,
  });
  for (const returning of [false, true]) {
    if (returning) {
      await categories
        .getByRole('button', { name: messages.catalog.publishedFilters.all, exact: true })
        .click();
      await expect(page).not.toHaveURL(/category=/);
      await page.goBack();
    }
    await expect(selected).toBeEnabled();
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
  }
});

test('catalog switches cards and pricing table while retaining filters', async ({ page }) => {
  const messages = readPublishedTestMessages(locale);
  await page.goto(localizedPath(locale, `/models`));
  const main = page.getByRole('main');
  const listButton = main.getByRole('button', { name: messages.catalog.views.list, exact: true });
  const tableButton = main.getByRole('button', {
    name: messages.catalog.views.table,
    exact: true,
  });
  const names = await main
    .getByRole('listitem')
    .getByRole('heading')
    .evaluateAll((headings) => headings.map((heading) => heading.textContent?.trim() ?? ''));
  expect(names.length).toBeGreaterThan(0);
  await expect(listButton).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByRole('table')).toHaveCount(0);
  await tableButton.click();
  const table = main.getByRole('table');
  await expect(tableButton).toHaveAttribute('aria-pressed', 'true');
  await expect(table).toBeVisible();
  await expect(table.getByRole('rowheader')).toHaveCount(names.length);
  await expect(table.getByRole('link', { name: names[0], exact: true })).toBeVisible();
  await expect(main.getByRole('listitem')).toHaveCount(0);
  await listButton.focus();
  await page.keyboard.press('Enter');
  await expect(main.getByRole('listitem')).toHaveCount(names.length);
  await expect(listButton).toBeFocused();
  await tableButton.click();
  const categories = main.getByRole('group', {
    name: messages.catalog.publishedFilters.category,
  });
  await categories
    .getByRole('button', { name: messages.catalog.publishedCategories.text, exact: true })
    .click();
  await expect(page).toHaveURL(/category=text/);
  await expect(tableButton).toHaveAttribute('aria-pressed', 'true');
  await expect(table).toBeVisible();
  const search = main.getByRole('searchbox');
  await search.fill('no-matching-model-987654321');
  await search.press('Enter');
  await expect(table).toHaveCount(0);
  await expect(tableButton).toHaveAttribute('aria-pressed', 'true');
});

test('table waits for the first click, then appends near the bottom and preserves known prices', async ({
  page,
}) => {
  const requested: number[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/content-models')
      requested.push(Number(url.searchParams.get('page')));
  });
  await page.goto('/models?limit=2');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Table', exact: true }).click();
  const table = main.getByRole('table');
  await expect(table.getByRole('rowheader')).toHaveCount(2);
  await expect(table.getByRole('cell').nth(0).getByText('100', { exact: true })).toBeVisible();
  await main.getByRole('button', { name: 'List', exact: true }).click();
  await expect(main.getByRole('listitem')).toHaveCount(2);
  await main.getByRole('button', { name: 'Table', exact: true }).click();
  const load = main.getByRole('button', { name: 'Load more', exact: true });
  await load.scrollIntoViewIfNeeded();
  expect(requested).toEqual([]);
  await load.click();
  const rows = table.getByRole('rowheader');
  for (let count = 4; count <= 8; count += 2) {
    await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(count);
    await page.keyboard.press('End');
  }
  await expect(rows).toHaveCount(10);
  await expect(load).toHaveCount(0);
  await expect(table.getByRole('cell').nth(0).getByText('100', { exact: true })).toBeVisible();
  await expect(table.getByRole('cell').nth(0).getByText('200', { exact: true })).toBeVisible();
  expect(requested).toEqual([2, 3, 4, 5]);
  await main.getByRole('button', { name: 'List', exact: true }).click();
  await expect(main.getByRole('listitem')).toHaveCount(10);
  await main.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(rows).toHaveCount(10);
});

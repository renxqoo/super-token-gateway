import { signInForTest } from './support/login-auth-test-user';
import { expect, test } from './support/browser-fixture';

test.beforeEach(async ({ page }) => {
  await signInForTest(page);
});

test('console pages omit redundant introductions in Chinese', async ({ page }) => {
  const pages = [
    {
      path: '?workspace=personal',
      heading: '最近请求',
      removed: ['在一个工作空间，掌握模型调用与支出。', '工作空间中的最新调用活动'],
    },
    {
      path: '/usage',
      heading: '使用量与活动',
      removed: ['了解调用与消费，让下一个想法从容开始。'],
    },
    {
      path: '/keys',
      heading: 'API 密钥',
      removed: ['创建并管理项目密钥，轻松掌控访问权限。'],
    },
    { path: '/billing', heading: '钱包', removed: ['充值金额将进入个人钱包。'] },
    { path: '/support', heading: '工单', removed: ['提交问题并与 OneAster 团队沟通。'] },
    { path: '/support/new', heading: '提交工单', removed: ['提交问题并与 OneAster 团队沟通。'] },
  ];

  for (const { path, heading, removed } of pages) {
    await page.goto(`/zh/console${path}`);
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    for (const copy of removed) {
      await expect(main.getByText(copy, { exact: true })).toHaveCount(0);
    }
  }
});

test('dashboard displays the Core wallet, aggregate tokens and request identifiers', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/console');
  const wallet = page.getByRole('region', { name: 'Wallet', exact: true });
  await expect(wallet.getByText('Balance', { exact: true }).locator('..')).toContainText(
    '123.4567 Credits',
  );
  await expect(wallet.getByRole('link', { name: 'Add credits', exact: true })).toHaveAttribute(
    'href',
    '/console/billing',
  );
  await expect(wallet.getByRole('link', { name: 'Payment history', exact: true })).toHaveAttribute(
    'href',
    '/console/billing?tab=orders',
  );
  await expect(wallet.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
  const dashboard = page.getByRole('region', { name: 'Dashboard', exact: true });
  const metrics = dashboard.locator('dl');
  await expect(metrics.locator('dd').nth(0)).toHaveText('121');
  await expect(metrics.locator('dd').nth(1)).toHaveText('14,520');
  await expect(metrics.locator('dd').nth(2)).toContainText('0.0121 Credits');
  const table = page.getByRole('table', { name: 'Consumption records', exact: true });
  await expect(table.locator('tbody tr')).toHaveCount(8);
  await expect(table.getByRole('columnheader')).toHaveCount(9);
  await expect(table.locator('tbody tr').first().locator('td').nth(7)).toContainText(
    'test-request-1',
  );
  expect(errors).toEqual([]);
});

test('rapid date changes retain the latest range without inventing unavailable native token splits', async ({
  page,
}) => {
  await page.goto('/console');
  for (const label of ['30D', '7D', '30D']) {
    const rangeButton = page.getByRole('button', { name: label, exact: true });
    await rangeButton.click();
    await expect(rangeButton).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(page.getByRole('region', { name: 'Dashboard', exact: true })).toHaveAttribute(
    'aria-busy',
    'false',
  );
  const range = await page
    .locator('p')
    .filter({ has: page.locator('time') })
    .first()
    .locator('time')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('datetime')));
  expect(range).toHaveLength(2);
  const aggregateDuration = Date.parse(range[1] ?? '') - Date.parse(range[0] ?? '');
  expect(aggregateDuration).toBeGreaterThanOrEqual(30 * 86400000 - 3600000);
  expect(aggregateDuration).toBeLessThanOrEqual(30 * 86400000);
  expect(Date.parse(range[0] ?? '') % 3600000).toBe(0);
  expect(Date.parse(range[1] ?? '') % 3600000).toBe(0);
  const trend = page.getByRole('img', { name: 'Aggregated token activity', exact: true });
  await expect(trend).toBeVisible();
  await expect(page.locator('dl').locator('dd').first()).toHaveText('121');
});

test('short viewports keep the sidebar links separate and the filters inside the page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 560 });
  await page.goto('/console/usage');
  await expect(page.getByRole('table', { name: 'Consumption records' })).toBeVisible();
  const sidebar = page.locator('#console-sidebar');
  const nav = sidebar.getByRole('navigation');
  const cli = sidebar.getByRole('link', { name: 'CLI & MCP' });
  await expect(cli).toBeVisible();
  const bounds = await nav.boundingBox();
  const link = await cli.boundingBox();
  if (!bounds || !link) throw new Error('Missing workspace navigation');
  expect(link.y).toBeGreaterThanOrEqual(bounds.y + bounds.height - 1);
  for (const width of [1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test('dashboard integration uses the configured public origin for each SDK', async ({ page }) => {
  await page.goto('/console?workspace=personal');
  await expect(page.getByRole('textbox', { name: 'OpenAI API' })).toHaveValue(
    'https://api.oneaster.test/v1',
  );
  await expect(page.getByRole('textbox', { name: 'Anthropic (Claude) API' })).toHaveValue(
    'https://api.oneaster.test',
  );
});

test('request details return keyboard focus and changing page size resets the record range', async ({
  page,
}) => {
  await page.goto('/console/usage');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  const first = page
    .getByRole('table', { name: 'Consumption records' })
    .locator('tbody tr')
    .first();
  await expect(first).toContainText('test-request-21');
  const detail = first.getByRole('button', { name: 'Details', exact: true });
  await detail.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toContainText('test-request-21');
  await page.keyboard.press('Escape');
  await expect(detail).toBeFocused();
  await page.getByRole('combobox', { name: 'Rows per page' }).click();
  await page.getByRole('option', { name: '50', exact: true }).click();
  await expect(
    page.getByRole('table', { name: 'Consumption records' }).locator('tbody tr'),
  ).toHaveCount(50);
  await expect(first).toContainText('test-request-1');
});

test('the former alerts link opens top up with four wallet tabs at phone width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/console/billing?tab=alerts');
  const topup = page.getByRole('tab', { name: 'Add credits', exact: true });
  await expect(topup).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab')).toHaveCount(4);
  await expect(page.getByRole('tab', { name: 'Spending alerts' })).toHaveCount(0);
  const amount = page.getByRole('textbox', { name: 'Amount (USD)' });
  await expect(amount).toHaveValue('');
  await amount.fill('15.25');
  await page.getByRole('tab', { name: 'Account ledger' }).click();
  await expect(page).toHaveURL(/tab=ledger/);
  await expect(page.getByRole('cell', { name: 'No ledger entries', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
  await topup.click();
  await expect(page).toHaveURL(/\/console\/billing$/);
  await expect(amount).toHaveValue('15.25');
  await page.reload();
  await expect(amount).toHaveValue('');
  await page.getByRole('tab', { name: 'Invoices' }).click();
  await page.getByRole('textbox', { name: /Company name/ }).fill('Acme');
  await page.getByRole('textbox', { name: /Order ID/ }).fill('A-42');
  await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Order ID · A-42');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('request diagnostics can be searched and inspected with the keyboard', async ({ page }) => {
  await page.goto('/console/usage');
  await page.getByRole('tab', { name: 'Request diagnostics' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Request diagnostics' });
  const views = panel.getByRole('group', { name: 'Request diagnostics' });
  await expect(views.getByRole('button')).toHaveText(['Request history', 'Model']);
  await panel.getByRole('searchbox').fill('test-request-12');
  await views.getByRole('button', { name: 'Model' }).click();
  await panel.getByRole('button', { name: 'View records' }).click();
  await expect(views.getByRole('button', { name: 'Request history' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const detail = panel.getByRole('button', { name: 'Details', exact: true });
  await detail.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('test-request-12');
  await expect(
    dialog.getByText('Error code', { exact: true }).locator('..').locator('dd'),
  ).toHaveText('-');
  await page.keyboard.press('Escape');
  await expect(detail).toBeFocused();
});

test('phone scrolling keeps an opaque Details heading aligned with its action', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/console/usage');
  const table = page.getByRole('table', { name: 'Consumption records' });
  const first = table.getByRole('button', { name: 'Details', exact: true }).first();
  await expect(first).toBeVisible();
  const heading = table.getByRole('columnheader', { name: 'Details', exact: true });
  const coverage = await heading.evaluate((cell) => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Missing canvas context');
    ctx.fillStyle = getComputedStyle(cell).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[3];
  });
  expect(coverage).toBe(255);
  const bounds = await heading.boundingBox();
  if (!bounds) throw new Error('Missing Details column');
  await table.evaluate((el) => el.parentElement?.scrollTo({ left: 200 }));
  const after = await heading.boundingBox();
  const action = await first.boundingBox();
  if (!action || !after) throw new Error('Missing Details action');
  expect(after.x).toBeCloseTo(bounds.x, 0);
  expect(action.x).toBeGreaterThanOrEqual(after.x);
  expect(action.x + action.width).toBeLessThanOrEqual(after.x + after.width);
  expect(after.x + after.width).toBeLessThanOrEqual(390);
  await first.click();
  await expect(page.getByRole('dialog')).toContainText('test-request-1');
});
